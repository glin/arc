// Measure two builds on one frozen fixture, in series, and fail past a margin.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { arcHome } from '../../src/store.ts';
import { warmCapRefusal } from './measure';
import {
  CAUSE_COUNTER_PREFIXES,
  COMPRESSED_FACTS_BYTES,
  COMPRESSED_LOAD_MEASURES,
  COMPRESSED_PROOF_PREFIX,
  DERIVED_CACHE_WRITE_MEASURES,
  DISCOVERY_CAUSE_MEASURES,
  FIGURES_PASS_COUNTERS,
  PROCESS_START_COUNTER_PREFIXES,
  PROJECT_SPEND_COUNTERS,
  REQUIRED_DISCOVERY_MEASURES,
  SNAPSHOT_WORK_PREFIXES,
  SPEND_LEDGER_MEASURES,
  STARTUP_HEAP_PREFIX,
  STORE_READ_PREFIXES,
  WORKER_COUNT_PREFIXES,
} from './soak';

// A candidate regresses when its value exceeds the baseline by this ratio and by the floor of its kind.
export const MARGINS = { time: 1.5, count: 1.5, bytes: 1.5, memory: 1.25 } as const;
// Differences below these floors are noise on a shared machine, whatever their ratio.
export const FLOORS = { time: 1000, count: 5, bytes: 1024 * 1024, memory: 64 * 1024 * 1024 } as const;
type Kind = keyof typeof MARGINS;

export interface Measure {
  name: string;
  kind: Kind;
  baseline: number | null;
  candidate: number | null;
  ratio: number | null;
  margin: number;
  // A bounded row compares the candidate with its bound, and a report-only row never regresses.
  bound: Bound | null;
  reportOnly: boolean;
  regressed: boolean;
}

// The candidate must stay at or under a limit, and at or over a floor, in every repetition.
export interface Bound {
  limit?: number;
  floor?: number;
}

export type Bounds = Record<string, Bound>;

// A measure's own ratio from `--margin`. It replaces the class margin for that row and applies no floor.
export type Margins = Record<string, number>;

interface RunResult {
  source?: string;
  complete?: boolean;
  note?: string | null;
  startupRecord?: {
    outcome?: unknown;
    stages?: Record<string, number>;
    counters?: {
      discovery?: { discoveryRequests?: number; passMs?: number } | null;
      work?: Record<string, number>;
      gauges?: Record<string, number>;
    } | null;
  } | null;
  memory?: { peakWorkingSetBytes?: number | null; sampledMaximumWorkingSetBytes?: number | null };
  soak?: { end?: Record<string, number> | null };
  discoveryCompleteMs?: number | null;
  refusedParentStartup?: Record<string, number>;
  // Startup times and the snapshot that the runner takes after a `--warm-until` hold ends.
  warmUp?: {
    hold?: { snapshot?: Record<string, number> | null } | null;
    completeRenderMs?: number | null;
    discoveryCompleteMs?: number | null;
  } | null;
  // The measures the runner computes from files after the editor exits.
  runner?: Record<string, number> | null;
  // The start time of the measured launch, as an ISO time.
  launchedAt?: string | null;
}

const COUNTS = new Set([
  'publications',
  'partialPublications',
  'continuations',
  'dispatchSpendVisits',
  'dispatchSpendRootRestarts',
  'receiptChecks',
  'receiptLaunchesRead',
  'receiptLaunchesRejectedAtRequester',
  'receiptLaunchesProved',
  'receiptProofsRestored',
  'receiptScanTurns',
  'receiptPassEnds',
  'receiptLaunchesSkippedByScope',
  'receiptKeysIndexed',
  'receiptKeyIndexings',
  'catalogWalks',
  'compressedRows',
  'compressedMerge',
  'compressedDecodes',
  'compressedPending',
  'compressedTempEntries',
  'compressedFactsEntries',
  'compressedLoadPosts',
  'compressedLoadWorkerHeapMB',
  'heldPresses',
  'heldPressesFailed',
  'heldPressesNotShown',
  'spendLedgerSaveFailures',
  ...FIGURES_PASS_COUNTERS,
  ...DISCOVERY_CAUSE_MEASURES.filter((name) => !name.endsWith('Bytes')),
]);
const BYTES = new Set([
  'dispatchSpendBytes',
  'readBytes',
  'compressedStoreWriteBytes',
  'compressedStoreBytes',
  ...COMPRESSED_FACTS_BYTES,
  'compressedLoadPostedBytes',
  'spendLedgerSaveBytes',
  ...DERIVED_CACHE_WRITE_MEASURES,
  ...DISCOVERY_CAUSE_MEASURES.filter((name) => name.endsWith('Bytes')),
]);
// Measures that the report shows and the comparison gates only through a bound. Every row whose name starts with a
// prefix of `REPORT_ONLY_PREFIXES` is report-only too.
export const REPORT_ONLY = new Set([
  'loopDelayMaxMs',
  'loopDelayP99Ms',
  'compressedLoadMs',
  'backfillMs',
  'compressedStoreWriteBytes',
  'compressedStoreBytes',
  'refreshCount:compressed-facts',
  'receiptChecks',
  'receiptLaunchesRead',
  'receiptLaunchesRejectedAtRequester',
  'receiptLaunchesProved',
  'receiptProofsRestored',
  'receiptScanTurns',
  'receiptPassEnds',
  'receiptLaunchesSkippedByScope',
  'receiptKeysIndexed',
  'receiptKeyIndexings',
  'warmUpCompleteRenderMs',
  'warmUpDiscoveryCompleteMs',
  'discoveryCompleteMs',
  'heldPresses',
  'heldPressesFailed',
  'heldPressesNotShown',
  ...COMPRESSED_FACTS_BYTES,
  'compressedFactsEntries',
  ...COMPRESSED_LOAD_MEASURES,
  'compressedLoadWorkerHeapMB',
  'compressedLoadApplyMaxMs',
  ...SPEND_LEDGER_MEASURES,
  'spendLedgerSaveSliceMaxMs',
  'costLoadMs',
  'costLoadTurnMaxMs',
  'lifetimeFiguresSessionMaxMs',
  ...FIGURES_PASS_COUNTERS,
  ...DERIVED_CACHE_WRITE_MEASURES,
  ...DISCOVERY_CAUSE_MEASURES,
]);
// The gauges of the largest posted size of a worker message, by kind.
const WORKER_MESSAGE_BYTES_PREFIX = 'workerMessageBytesMax:';
// The gauges of the entry counts of the host maps, by map.
const HOST_MAP_ENTRIES_PREFIX = 'hostMapEntries:';
const MAJOR_GC_HEAP_PREFIX = 'heapAfterMajorGcMiB:';
export const REPORT_ONLY_PREFIXES = [
  'refreshMs:',
  'refreshMaxMs:',
  'refreshCount:catalog-enumeration:',
  'refreshCount:refresh-stage:',
  'openingsRead:',
  ...CAUSE_COUNTER_PREFIXES,
  'compressedMerge',
  COMPRESSED_PROOF_PREFIX,
  ...PROCESS_START_COUNTER_PREFIXES,
  'processStartMaxMs:',
  STARTUP_HEAP_PREFIX,
  'workerMessageWaitMaxMs:',
  WORKER_MESSAGE_BYTES_PREFIX,
  ...STORE_READ_PREFIXES,
  HOST_MAP_ENTRIES_PREFIX,
  ...WORKER_COUNT_PREFIXES,
  ...SNAPSHOT_WORK_PREFIXES,
  MAJOR_GC_HEAP_PREFIX,
  'warmUp:',
] as const;

export function isReportOnly(name: string): boolean {
  return REPORT_ONLY.has(name) || REPORT_ONLY_PREFIXES.some((prefix) => name.startsWith(prefix));
}

const REFUSAL_MEASURES: Record<string, Kind> = {
  'cachedLinks:refused:parent': 'count',
  'cachedLinks:published': 'count',
  'walkedFirst:published': 'count',
  firstDiscoveryWaitMs: 'time',
  firstDiscoveryHostMs: 'time',
  catalogReady: 'time',
  metadataPrepared: 'time',
  firstRenderPosted: 'time',
  'paintAckDelayMs:usableRow': 'time',
  knownRowPaintMs: 'time',
  firstSelectedTextMs: 'time',
  firstCostPostedMs: 'time',
  firstListPlaceholders: 'count',
  firstListWithoutNewestTurnTime: 'count',
  firstListUnknownRunClassifications: 'count',
  staleNames: 'count',
  changedActivityTimes: 'count',
  changedStatuses: 'count',
  movedTimeGroupRows: 'count',
  placeholdersGainingNames: 'count',
  'discoveryRequests:completeRender': 'count',
  'discoveryPassMs:completeRender': 'time',
  firstDiscoveryPassMs: 'time',
};
const REFUSAL_COUNTERS = ['cachedLinks:refused:parent', 'cachedLinks:published', 'walkedFirst:published'] as const;

function refusalValues(result: RunResult): Record<string, number | undefined> {
  const stages = result.startupRecord?.stages;
  return {
    ...result.refusedParentStartup,
    catalogReady: stages?.catalogReady,
    metadataPrepared: stages?.metadataPrepared,
    firstRenderPosted: stages?.firstRenderPosted,
    'paintAckDelayMs:usableRow': result.startupRecord?.counters?.gauges?.['paintAckDelayMs:usableRow'],
    firstSelectedTextMs: stages?.firstCard,
    ...Object.fromEntries(REFUSAL_COUNTERS.map((name) => [name, result.startupRecord?.counters?.work?.[name] ?? 0])),
  };
}

function kindOf(name: string): Kind {
  const snapshotName = name.replace(/^warmUp:/, '');
  if (
    snapshotName.startsWith(MAJOR_GC_HEAP_PREFIX) ||
    SNAPSHOT_WORK_PREFIXES.some((prefix) => snapshotName.startsWith(prefix))
  )
    return snapshotName.endsWith('Ms') ? 'time' : 'count';
  if (name.startsWith(COMPRESSED_PROOF_PREFIX))
    return name.endsWith('Ms') ? 'time' : name.endsWith('Bytes') ? 'bytes' : 'count';
  return COUNTS.has(name) ||
    name.startsWith('refreshCount:') ||
    name.startsWith('openingsRead:') ||
    name.startsWith('repositoryScope:') ||
    name.startsWith('processStart:') ||
    name.startsWith(STARTUP_HEAP_PREFIX) ||
    name.startsWith('storeReadRecords:') ||
    name.startsWith(HOST_MAP_ENTRIES_PREFIX) ||
    WORKER_COUNT_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    CAUSE_COUNTER_PREFIXES.some((prefix) => name.startsWith(prefix))
    ? 'count'
    : BYTES.has(name) || name.startsWith(WORKER_MESSAGE_BYTES_PREFIX) || name.startsWith('storeReadBytes:')
      ? 'bytes'
      : 'time';
}

// The refresh rows, opening read rows, catalog build counts and merge rows that the comparison reads from the hold snapshot
// when the run holds, and from the end snapshot of the measured launch otherwise.
export function readFromHold(name: string): boolean {
  return (
    name.startsWith('refreshMs:') ||
    name.startsWith('refreshMaxMs:') ||
    name.startsWith('openingsRead:') ||
    name.startsWith('catalogBuild:') ||
    name.startsWith('compressedMerge') ||
    name === 'refreshCount:compressed-facts'
  );
}

const WARM_UP_MEASURES = new Set([
  'receiptScanOpens',
  'receiptScanOpensNewWorker',
  'receiptScanTurns',
  'receiptPassEnds',
  'receiptChecks',
  'receiptLaunchesRead',
  'receiptLaunchesRejectedAtRequester',
  'receiptLaunchesProved',
  'receiptProofsRestored',
  'receiptScanReuses',
  'continuations',
  'passMs',
  ...PROJECT_SPEND_COUNTERS,
  'majorGcObserved',
  'majorGcHeapSkipped',
  `${MAJOR_GC_HEAP_PREFIX}min`,
  `${MAJOR_GC_HEAP_PREFIX}max`,
]);

// Read the comparison's measures from one runner result.
export function measuresOf(
  result: RunResult,
  refuseSavedParent = false,
): Map<string, { kind: Kind; value: number | null }> {
  const out = new Map<string, { kind: Kind; value: number | null }>();
  // Both startup times come from the measured host's startup record, so every value shares the host's clock origin.
  out.set('firstUsableRowMs', { kind: 'time', value: result.startupRecord?.stages?.firstUsableRow ?? null });
  out.set('firstPassMs', { kind: 'time', value: result.startupRecord?.stages?.completeRender ?? null });
  // The complete render of the warm-up launch, the first start of the run's Arc home.
  out.set('warmUpCompleteRenderMs', { kind: 'time', value: result.warmUp?.completeRenderMs ?? null });
  out.set('warmUpDiscoveryCompleteMs', { kind: 'time', value: result.warmUp?.discoveryCompleteMs ?? null });
  out.set('discoveryCompleteMs', { kind: 'time', value: result.discoveryCompleteMs ?? null });
  const hold = result.warmUp?.hold?.snapshot ?? null;
  for (const [name, value] of Object.entries(result.soak?.end ?? {}))
    if (!hold || !readFromHold(name)) out.set(name, { kind: kindOf(name), value });
  for (const [name, value] of Object.entries(hold ?? {})) {
    if (readFromHold(name)) out.set(name, { kind: kindOf(name), value });
    if (WARM_UP_MEASURES.has(name) || WORKER_COUNT_PREFIXES.some((prefix) => name.startsWith(prefix)))
      out.set(`warmUp:${name}`, { kind: kindOf(name), value });
  }
  for (const [name, value] of Object.entries(result.runner ?? {})) {
    if (out.has(name)) throw new Error(`The runner measure ${name} has the name of a snapshot measure.`);
    out.set(name, { kind: kindOf(name), value });
  }
  out.set('peakHostMemoryBytes', {
    kind: 'memory',
    value: result.memory?.peakWorkingSetBytes ?? result.memory?.sampledMaximumWorkingSetBytes ?? null,
  });
  if (refuseSavedParent) {
    const values = refusalValues(result);
    for (const [name, kind] of Object.entries(REFUSAL_MEASURES)) {
      const value = values[name];
      if (value !== undefined && Number.isFinite(value)) out.set(name, { kind, value });
    }
  }
  return out;
}

// The measures each side must report. A missing one makes the comparison incomplete instead of within its margin.
// A refresh reason may be absent on one side, because a build can run no refresh for that reason.
export const REQUIRED_MEASURES = [
  'firstUsableRowMs',
  'firstPassMs',
  'peakHostMemoryBytes',
  ...REQUIRED_DISCOVERY_MEASURES,
];

// Every repetition must report each required measure, each bounded measure and each measure with its own margin. A
// non-finite value counts as missing.
export function missingMeasures(
  result: RunResult | RunResult[],
  bounds: Bounds = {},
  margins: Margins = {},
  refuseSavedParent = false,
): string[] {
  const runs = Array.isArray(result) ? result : [result];
  const required = [...new Set([...REQUIRED_MEASURES, ...Object.keys(bounds), ...Object.keys(margins)])];
  return required.filter((name) =>
    runs.some((run) => !Number.isFinite(measuresOf(run, refuseSavedParent).get(name)?.value ?? NaN)),
  );
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function past(value: number, bound: Bound): number {
  if (bound.limit !== undefined && value > bound.limit) return value - bound.limit;
  if (bound.floor !== undefined && value < bound.floor) return bound.floor - value;
  return 0;
}

// Compare the medians of each side's repetitions. A bounded row compares every candidate repetition with its bound,
// and reports the repetition farthest past it, or the median when every repetition holds.
export function compareResults(
  baseline: RunResult | RunResult[],
  candidate: RunResult | RunResult[],
  bounds: Bounds = {},
  margins: Margins = {},
  refuseSavedParent = false,
): Measure[] {
  const values = (runs: RunResult | RunResult[]) => {
    const out = new Map<string, { kind: Kind; values: number[] }>();
    for (const run of Array.isArray(runs) ? runs : [runs])
      for (const [name, { kind, value }] of measuresOf(run, refuseSavedParent)) {
        const entry = out.get(name) ?? { kind, values: [] };
        if (value !== null && Number.isFinite(value)) entry.values.push(value);
        out.set(name, entry);
      }
    return out;
  };
  const before = values(baseline);
  const after = values(candidate);
  const candidates = Array.isArray(candidate) ? candidate.length : 1;
  const names = [...new Set([...before.keys(), ...after.keys(), ...Object.keys(bounds)])];
  return names.map((name) => {
    const kind = (before.get(name) ?? after.get(name))?.kind ?? kindOf(name);
    const a = median(before.get(name)?.values ?? []);
    const runs = after.get(name)?.values ?? [];
    const bound = bounds[name] ?? null;
    const worst = bound
      ? runs.reduce((held, value) => (past(value, bound) > past(held, bound) ? value : held), runs[0])
      : 0;
    const outside = bound !== null && runs.length > 0 && past(worst, bound) > 0;
    const b = outside ? worst : median(runs);
    const ratio = a !== null && b !== null ? (a === 0 ? (b === 0 ? 1 : Infinity) : b / a) : null;
    const own = margins[name];
    const margin = own ?? MARGINS[kind];
    const floor = own === undefined ? FLOORS[kind] : 0;
    const diagnostic =
      refuseSavedParent && (name === 'discoveryCompleteMs' || name === 'firstRenderPosted')
        ? false
        : isReportOnly(name) || (refuseSavedParent && Object.hasOwn(REFUSAL_MEASURES, name));
    const reportOnly = !bound && own === undefined && diagnostic;
    // A measure only the candidate reports compares with zero, so a new refresh reason still counts.
    const regressed = bound
      ? outside || runs.length < candidates
      : !reportOnly && b !== null && b - (a ?? 0) > floor && (a === null || a === 0 || b / a > margin);
    return { name, kind, baseline: a, candidate: b, ratio, margin, bound, reportOnly, regressed };
  });
}

// Read each `--margin` value, as `<measure>=<ratio>`. The flag repeats.
export function marginsOf(args: string[]): Margins {
  const margins: Margins = {};
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== '--margin') continue;
    const match = /^([^=]+)=(.+)$/.exec(args[index + 1] ?? '');
    const ratio = match ? Number(match[2]) : NaN;
    if (!match || !Number.isFinite(ratio) || ratio <= 0) throw new Error('--margin takes <measure>=<ratio>.');
    margins[match[1]] = ratio;
  }
  return margins;
}

// Read each `--limit` and `--floor` value, as `<measure>=<value>`. Either flag repeats.
export function boundsOf(args: string[]): Bounds {
  const bounds: Bounds = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag !== '--limit' && flag !== '--floor') continue;
    const match = /^([^=]+)=(.+)$/.exec(args[index + 1] ?? '');
    const value = match ? Number(match[2]) : NaN;
    if (!match || !Number.isFinite(value)) throw new Error(`${flag} takes <measure>=<number>.`);
    bounds[match[1]] = { ...bounds[match[1]], [flag === '--limit' ? 'limit' : 'floor']: value };
  }
  return bounds;
}

export interface Repetition {
  file: string | null;
  scratch: string | null;
  result: RunResult;
}

export type Side = 'baseline' | 'candidate';

export function sidesOf(index: number, candidateFirst = false): readonly Side[] {
  const candidateStarts = index % 2 === 0 ? candidateFirst : !candidateFirst;
  return candidateStarts ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
}

// Run the sides in turn, `repeat` times each, in the order of `sidesOf`. Each side passes one build directory to every
// repetition, so the runner builds it once. Every repetition runs in its own scratch directory with its own Arc home,
// profile and store. Before each repetition, the runner deletes the scratch of the one before, unless `keep` is set.
export async function runRepetitions(options: {
  repeat: number;
  candidateFirst?: boolean;
  buildDirectory: (side: Side) => string;
  run: (side: Side, index: number, buildDirectory: string) => Promise<Repetition>;
  keep?: boolean;
  discard?: (scratch: string) => void;
}): Promise<Record<Side, Repetition[]>> {
  const out: Record<Side, Repetition[]> = { baseline: [], candidate: [] };
  let previous: string | null = null;
  for (let index = 0; index < options.repeat; index++)
    for (const side of sidesOf(index, options.candidateFirst)) {
      if (previous && !options.keep) (options.discard ?? discardScratch)(previous);
      const repetition = await options.run(side, index, options.buildDirectory(side));
      out[side].push(repetition);
      previous = repetition.scratch;
    }
  return out;
}

// The runner removes its build worktree before it exits, so a finished scratch directory holds no link. A scratch
// directory that still holds a build stays.
function discardScratch(scratch: string): void {
  if (!path.basename(scratch).startsWith('arc-startup-measure-') || fs.existsSync(path.join(scratch, 'build'))) return;
  fs.rmSync(scratch, { recursive: true, force: true });
}

// Time rows that the report shows in milliseconds, because their values stay far below one second.
const MILLISECOND_ROWS = new Set(['compressedLoadApplyMaxMs', 'spendLedgerSaveSliceMaxMs']);

function figure(value: number | null, kind: Kind, name: string): string {
  if (value === null) return 'not reported';
  if (name.startsWith(MAJOR_GC_HEAP_PREFIX) || name.startsWith(`warmUp:${MAJOR_GC_HEAP_PREFIX}`))
    return `${value.toFixed(1)} MiB`;
  if (kind === 'time' && MILLISECOND_ROWS.has(name)) return `${Math.round(value)} ms`;
  if (kind === 'time') return `${(value / 1000).toFixed(1)} s`;
  if (kind === 'bytes' || kind === 'memory') return `${(value / 1024 / 1024).toFixed(1)} MiB`;
  return String(value);
}

function boundText(bound: Bound): string {
  return [
    bound.limit !== undefined ? `at most ${bound.limit}` : '',
    bound.floor !== undefined ? `at least ${bound.floor}` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export function markdownTable(measures: Measure[], baseline: string, candidate: string): string {
  const rows = measures.map(
    (m) =>
      `| ${m.name} | ${figure(m.baseline, m.kind, m.name)} | ${figure(m.candidate, m.kind, m.name)} | ${
        m.ratio === null ? 'n/a' : Number.isFinite(m.ratio) ? m.ratio.toFixed(2) : 'new'
      } | ${m.bound ? boundText(m.bound) : m.reportOnly ? 'report only' : m.margin} | ${
        m.regressed ? 'regressed' : m.reportOnly ? 'reported' : 'within'
      } |`,
  );
  return [
    `| Measure | ${baseline} | ${candidate} | Ratio | Margin | Result |`,
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

// The commit of the installed build, from the owner's newest startup history record.
export function installedCommit(
  startup = path.join(arcHome(), 'startup'),
): { commit: string; dirty: boolean; at: string } | null {
  let newest: { commit: string; dirty: boolean; at: string } | null = null;
  try {
    for (const name of fs.readdirSync(startup).filter((entry) => entry.endsWith('.jsonl'))) {
      for (const text of fs.readFileSync(path.join(startup, name), 'utf8').split('\n')) {
        if (!text.trim()) continue;
        const record = JSON.parse(text) as { at?: string; artifact?: { sourceCommit?: string; dirty?: boolean } };
        const commit = record.artifact?.sourceCommit;
        if (commit && record.at && (!newest || record.at > newest.at))
          newest = { commit, dirty: record.artifact?.dirty === true, at: record.at };
      }
    }
  } catch {
    return null;
  }
  return newest;
}

// Run the runner and read its result. A runner that exits nonzero or writes no result yields an incomplete result.
function runMeasure(args: string[], log: string): Promise<Repetition> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(__dirname, '../../node_modules/tsx/dist/cli.mjs'), path.join(__dirname, 'measure.ts'), ...args],
      {
        cwd: path.resolve(__dirname, '../..'),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const output = fs.createWriteStream(log);
    let text = '';
    child.stdout.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
      output.write(chunk);
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output.write(chunk);
      process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', (code: number | null, signal: string | null) => {
      output.end();
      const scratch = /^Owned paths and artifacts: (.+)$/m.exec(text)?.[1]?.trim();
      const file = scratch ? path.join(scratch, 'result.json') : null;
      let result: RunResult = {};
      try {
        if (file) result = JSON.parse(fs.readFileSync(file, 'utf8')) as RunResult;
      } catch {
        result = {};
      }
      if (code === 0 && file && result.complete === true) resolve({ file, scratch: scratch ?? null, result });
      else
        resolve({
          file: file && fs.existsSync(file) ? file : null,
          scratch: scratch ?? null,
          result: {
            ...result,
            complete: false,
            note: `The runner exited with ${signal ?? String(code)}. ${result.note ?? ''} Read ${log}.`,
          },
        });
    });
  });
}

function write(output: string, report: Record<string, unknown>, table: string): void {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'compare.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(output, 'compare.md'), table + '\n');
}

// One finished run of one side, as `status.md` and the result line of `compare.md` name it.
export interface RunState {
  side: Side;
  commit: string;
  run: number;
  complete: boolean;
  note: string | null;
}

function measuredLaunchTable(finished: RunState[], runs: Record<Side, RunResult[]>, replay: boolean): string {
  const milliseconds = (value: number | undefined) =>
    typeof value === 'number' && Number.isFinite(value) ? String(Math.round(value)) : 'not reported';
  const rows = finished.map(({ side, run }) => {
    const { startupRecord, soak } = runs[side][run - 1];
    const stages = startupRecord?.stages;
    const outcome = startupRecord?.outcome;
    const discovery = startupRecord?.counters?.discovery;
    const requests = discovery?.discoveryRequests;
    const cells = [
      milliseconds(stages?.activation),
      milliseconds(stages?.firstUsableRow),
      milliseconds(stages?.completeRender),
      typeof outcome === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(outcome) ? outcome : 'not reported',
      Number.isFinite(requests) ? String(requests) : 'not reported',
      milliseconds(discovery?.passMs),
      milliseconds(soak?.end?.passMs),
    ];
    return `| ${side} ${run} | ${cells.join(' | ')} |`;
  });
  return [
    '### Measured launches',
    '',
    [
      replay ? 'Rows follow the `--results` input order.' : 'Rows follow live launch order.',
      'The report rounds times to whole milliseconds. Stage times use the extension host’s time origin.',
      'The last startup record supplies its outcome, cumulative discovery requests and cumulative worker pass time.',
      'That record can follow the first pass. Its cutoff can differ between runs.',
      'The last column gives cumulative worker pass time through the soak.',
    ].join(' '),
    '',
    '| Run | Activation | First usable row | First pass | Last startup outcome | Discovery requests through record | Worker pass through record | Worker pass through soak |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

function runName({ side, commit, run }: Pick<RunState, 'side' | 'commit' | 'run'>, repeat: number): string {
  return `${side} ${commit}, run ${run} of ${repeat}`;
}

// `status.md` names the current run or report, followed by the finished runs and any comparison misses.
// A job that its time limit stops leaves this file, so it names the run that the limit stopped.
export function statusText(
  current: { side: Side; commit: string; run: number; startedAt: string } | 'reported',
  finished: RunState[],
  repeat: number,
  comparisonMisses: readonly string[] = [],
): string {
  const head =
    current === 'reported'
      ? 'The comparison wrote its report to compare.md and compare.json.'
      : `Running ${runName(current, repeat)}, started ${current.startedAt}.`;
  const states = finished.map(
    (state) =>
      `- ${runName(state, repeat)}: ${state.complete ? 'complete.' : `incomplete. ${state.note ?? 'The run left no note.'}`}`,
  );
  return [head, ...(states.length ? ['', 'Finished runs:', ...states] : []), ...comparisonMisses].join('\n') + '\n';
}

// What a comparison calls outside itself. A test replaces them.
export interface ComparisonDependencies {
  measure?: (args: string[], log: string) => Promise<Repetition>;
  installed?: () => ReturnType<typeof installedCommit>;
  discard?: (scratch: string) => void;
}

// A generated fixture with launches of other repositories bounds these measures. The measured launch skips the
// foreign launches using the key index. The hosted launches of a fixture have no working folder, so no build has to skip
// them. Reading foreign launches instead rejects them at their requesters and indexes their keys, so both of those
// counts must stay at 0.
export const SKIPPED_BY_SCOPE = 'receiptLaunchesSkippedByScope';
export const REJECTED_AT_REQUESTER = 'receiptLaunchesRejectedAtRequester';
export const KEYS_INDEXED = 'receiptKeysIndexed';

// Add the bounds that a fixture manifest names to `bounds`. A measure that the command line bounds keeps its own bound.
export function manifestBounds(manifest: { generated?: { expected?: { foreignLaunches?: unknown } } }, bounds: Bounds) {
  const { foreignLaunches } = manifest.generated?.expected ?? {};
  if (typeof foreignLaunches !== 'number' || foreignLaunches <= 0) return;
  const named: Bounds = {
    [SKIPPED_BY_SCOPE]: { floor: foreignLaunches },
    [REJECTED_AT_REQUESTER]: { limit: 0 },
    [KEYS_INDEXED]: { limit: 0 },
  };
  for (const [name, bound] of Object.entries(named)) bounds[name] ??= bound;
}

// The share of each count of the manifest that every run of both sides must read with `--prove-scale`.
export const SCALE_SHARE_PERCENT = 95;

interface ExpectedCounts {
  claudeParents?: unknown;
  claudeChildren?: unknown;
  codexWorkspace?: unknown;
  codexToday?: unknown;
  codexRunning?: unknown;
  collisions?: unknown;
  compressedWorkspace?: unknown;
  compressedOther?: unknown;
  foreignLaunches?: unknown;
}

// The floors of `--prove-scale`, from the expected counts of a generated fixture. The facts measure counts the records
// that the measured launch reads, in sum over its loads. One rollout can then count more than once. The floor of that
// measure counts the compressed workspace and other-folder rollouts. The ledger holds one record for each Claude
// parent, Claude child and plain workspace Codex rollout. The panel lists a row for each compressed workspace rollout.
// A fixture with compressed rollouts also needs a compressed load time of at least 1 millisecond. A build that never
// counts that time reports 0.
export function scaleFloors(manifest: { generated?: { expected?: ExpectedCounts } }): Record<string, number> {
  const expected = manifest.generated?.expected ?? {};
  const sum = (...names: (keyof ExpectedCounts)[]) =>
    names.reduce((total, name) => {
      const value = expected[name];
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
        throw new Error(`--prove-scale reads generated.expected.${name} of the manifest, which holds no count.`);
      return total + value;
    }, 0);
  const floor = (count: number) => Math.ceil((count * SCALE_SHARE_PERCENT) / 100);
  const compressed = sum('compressedWorkspace', 'compressedOther');
  return {
    'storeReadRecords:compressedFacts': floor(compressed),
    'storeReadRecords:spendLedger': floor(
      sum('claudeParents', 'claudeChildren', 'codexWorkspace', 'codexToday', 'codexRunning', 'collisions'),
    ),
    compressedRows: floor(sum('compressedWorkspace')),
    ...(compressed > 0 ? { compressedLoadMs: 1 } : {}),
  };
}

export interface ScaleShortfall {
  side: Side;
  run: number;
  measure: string;
  value: number | null;
  floor: number;
}

// Each floor of `scaleFloors` that one run misses, with the value that the run reads, or null without the measure.
function belowFloors(floors: Record<string, number>, result: RunResult): Omit<ScaleShortfall, 'side' | 'run'>[] {
  const measures = measuresOf(result);
  return Object.entries(floors).flatMap(([measure, floor]) => {
    const value = measures.get(measure)?.value ?? null;
    const read = value !== null && Number.isFinite(value) ? value : null;
    return read === null || read < floor ? [{ measure, value: read, floor }] : [];
  });
}

// Each run of each side below a floor of `scaleFloors`, or without its measure.
export function scaleShortfalls(floors: Record<string, number>, runs: Record<Side, RunResult[]>): ScaleShortfall[] {
  return (['baseline', 'candidate'] as const).flatMap((side) =>
    runs[side].flatMap((result, index) =>
      belowFloors(floors, result).map((shortfall) => ({ side, run: index + 1, ...shortfall })),
    ),
  );
}

// True when `note` holds `reason` as a whole: from the start of the note or after white space, to the end of the note or
// before white space. A saved run joins its reasons with a space.
function holdsReason(note: string, reason: string): boolean {
  for (let at = note.indexOf(reason); at >= 0; at = note.indexOf(reason, at + 1)) {
    const end = at + reason.length;
    if ((at === 0 || /\s/.test(note[at - 1])) && (end === note.length || /\s/.test(note[end]))) return true;
  }
  return false;
}

interface RefusalRequirements {
  minimumFirstWaitMs?: number;
}

function refusalReasons(result: RunResult, side: Side, requirements: RefusalRequirements): string[] {
  const values = refusalValues(result);
  const reasons: string[] = [];
  const check = (name: string, value: number | null | undefined, meets: boolean, requirement: string) => {
    if (!meets)
      reasons.push(`${name} reads ${Number.isFinite(value) ? value : 'not reported'}. It must ${requirement}.`);
  };
  for (const [name, expected] of [
    [REFUSAL_COUNTERS[0], 1],
    [REFUSAL_COUNTERS[1], 0],
    [REFUSAL_COUNTERS[2], side === 'baseline' ? 0 : 1],
  ] as const)
    check(name, values[name], values[name] === expected, `equal ${expected}`);
  for (const [name, value] of [
    ['discoveryCompleteMs', result.discoveryCompleteMs],
    ['firstPassMs', result.startupRecord?.stages?.completeRender],
    ['firstRenderPosted', values.firstRenderPosted],
  ] as const)
    check(name, value, Number.isFinite(value), 'be present');
  if (side === 'candidate')
    check('firstListPostAccepted', values.firstListPostAccepted, values.firstListPostAccepted === 1, 'equal 1');
  const order = side === 'candidate' ? -1 : 1;
  check(
    'firstListPostOrder',
    values.firstListPostOrder,
    values.firstListPostOrder === order,
    `place the first list post ${side === 'candidate' ? 'before' : 'after'} the first discovery request`,
  );
  if (side === 'baseline') {
    const floor = requirements.minimumFirstWaitMs ?? 0;
    const wait = values.firstDiscoveryWaitMs;
    check(
      'firstDiscoveryWaitMs',
      wait,
      wait !== undefined && Number.isFinite(wait) && wait > 0 && wait >= floor,
      floor > 0 ? `reach ${floor} ms` : 'be above 0 ms',
    );
  }
  return reasons;
}

// The state of one run as the comparison counts it. A run is incomplete when its runner left it incomplete. It is also
// incomplete when it reads below a floor of `--prove-scale`, or when it lacks a measure that its side must report.
// The note names each reason. A runner note of only white space counts as no note. A reason that the saved note of
// an incomplete run already holds as a whole, as a replay of a saved run computes it again, stays out of the note.
function runState(
  run: Pick<RunState, 'side' | 'commit' | 'run'>,
  result: RunResult,
  floors: Record<string, number> | null,
  bounds: Bounds,
  margins: Margins,
  refusal: RefusalRequirements | null,
): RunState {
  const saved = result.complete !== true && result.note?.trim() ? result.note : null;
  const reasons: string[] = [];
  if (result.complete !== true) reasons.push(saved ?? 'The run left no note.');
  const add = (reason: string) => {
    if (!saved || !holdsReason(saved, reason)) reasons.push(reason);
  };
  for (const { measure, value, floor } of floors ? belowFloors(floors, result) : [])
    add(
      value === null
        ? `It reports no ${measure}, whose scale floor is ${floor}.`
        : `${measure} reads ${value}, below its scale floor of ${floor}.`,
    );
  // Only the candidate takes the bounds.
  const missing = missingMeasures(result, run.side === 'candidate' ? bounds : {}, margins, refusal !== null).filter(
    (name) => !refusal || !['firstPassMs', 'discoveryCompleteMs', 'firstRenderPosted'].includes(name),
  );
  if (missing.length) add(`It reports no ${missing.join(', ')}.`);
  if (refusal) for (const reason of refusalReasons(result, run.side, refusal)) add(reason);
  return { ...run, complete: !reasons.length, note: reasons.length ? reasons.join(' ') : null };
}

// The line of `compare.md` that gives each floor of `--prove-scale` and the smallest value of each side.
export function scaleLine(floors: Record<string, number>, runs: Record<Side, RunResult[]>): string {
  const smallest = (side: Side, measure: string) => {
    const values = runs[side].map((result) => measuresOf(result).get(measure)?.value ?? null);
    if (!values.length || values.some((value) => value === null || !Number.isFinite(value))) return 'not reported';
    return String(Math.min(...(values as number[])));
  };
  const parts = Object.entries(floors).map(
    ([measure, floor]) =>
      `${measure} at least ${floor}, smallest ${smallest('baseline', measure)} and ${smallest('candidate', measure)}`,
  );
  return `Scale: ${parts.join('. ')}. Each smallest value names the baseline, then the candidate.`;
}

// Read a fixture manifest, and answer its record in `compare.json` and its parsed text.
function readManifest(manifest: string) {
  const text = fs.readFileSync(manifest);
  const parsed = JSON.parse(text.toString('utf8')) as {
    frozen?: unknown;
    generated?: { expected?: ExpectedCounts };
  };
  return {
    parsed,
    fixture: {
      manifest: path.resolve(manifest),
      sha256: createHash('sha256').update(text).digest('hex'),
      frozen: parsed.frozen ?? null,
    },
  };
}

// The UTC date at the start of the measured launch of one run of one side. A run without that start has no date.
export interface RunDate {
  side: Side;
  run: number;
  date: string | null;
}

function runDate(side: Side, run: number, result: RunResult): RunDate {
  const launchedAt = Date.parse(result.launchedAt ?? '');
  return { side, run, date: Number.isFinite(launchedAt) ? new Date(launchedAt).toISOString().slice(0, 10) : null };
}

// The line that names the first repetition whose two measured launches start on different UTC dates, or null when the
// two sides start each repetition on one date.
export function midnightNote(dates: RunDate[]): string | null {
  const dateOf = (side: Side, run: number) => dates.find((entry) => entry.side === side && entry.run === run)?.date;
  for (const { run } of dates.filter((entry) => entry.side === 'baseline')) {
    const baseline = dateOf('baseline', run);
    const candidate = dateOf('candidate', run);
    if (baseline && candidate && baseline !== candidate)
      return `The measured launches of repetition ${run} start on the UTC date ${baseline} for the baseline and ${candidate} for the candidate. The two sides then read different clock days.`;
  }
  return null;
}

// Write the error of a comparison to `status.md`. The line says only that the comparison failed, because a report can
// remain after a failed removal. A failed write leaves the error as it is.
function failedStatus(output: string, error: unknown): void {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
  try {
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'status.md'), `The comparison failed: ${message}\n`);
  } catch {
    // The caller reports the error itself.
  }
}

// Run one comparison from its command line arguments, and answer the exit status. It first removes `compare.md` and
// `compare.json` from the output directory, and a failed removal fails the comparison. After an error, it tries to
// remove the two reports again, also those that this comparison wrote, and then tries to write the error to
// `status.md`. A failed attempt leaves the error as it is, and an older report can then remain.
export async function runComparison(args: string[], dependencies: ComparisonDependencies = {}): Promise<number> {
  const index = args.indexOf('--output');
  const output = path.resolve(
    (index >= 0 ? args[index + 1] : undefined) ?? path.join(os.tmpdir(), `arc-compare-${Date.now()}`),
  );
  try {
    for (const name of ['compare.md', 'compare.json']) fs.rmSync(path.join(output, name), { force: true });
    return await compareBuilds(args, output, dependencies);
  } catch (error) {
    for (const name of ['compare.md', 'compare.json'])
      try {
        fs.rmSync(path.join(output, name), { force: true });
      } catch {
        // The error of the comparison stays the one that the caller reports.
      }
    failedStatus(output, error);
    throw error;
  }
}

async function compareBuilds(args: string[], output: string, dependencies: ComparisonDependencies): Promise<number> {
  const value = (flag: string) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const installed = (dependencies.installed ?? installedCommit)();
  const bounds = boundsOf(args);
  const margins = marginsOf(args);
  const refusal: RefusalRequirements | null = args.includes('--refuse-saved-parent') ? {} : null;
  if (args.includes('--minimum-first-wait')) {
    if (!refusal) throw new Error('--minimum-first-wait needs --refuse-saved-parent.');
    const input = value('--minimum-first-wait');
    const minimum = Number(input);
    if (!input?.trim() || !Number.isFinite(minimum) || minimum < 0)
      throw new Error('--minimum-first-wait takes a nonnegative number of milliseconds.');
    refusal.minimumFirstWaitMs = minimum;
  }
  const repeat = Number(value('--repeat') ?? '1');
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat takes a whole number of repetitions.');
  let baselineResults: RunResult[];
  let candidateResults: RunResult[];
  let baselineLabel: string;
  let candidateLabel: string;
  let fixture: Record<string, unknown> | null = null;
  let floors: Record<string, number> | null = null;
  const proveScale = args.includes('--prove-scale');
  const utcDates: RunDate[] = [];
  const runOrder: string[] = [];
  const finished: RunState[] = [];
  const results = value('--results');
  if (results) {
    // Compare two saved runner results without launching an editor. A named manifest adds its bounds, as it does to a
    // live comparison.
    const manifest = value('--fixture');
    if (proveScale && !manifest)
      throw new Error('--prove-scale reads its floors from the manifest that --fixture names.');
    if (manifest) {
      const read = readManifest(manifest);
      fixture = read.fixture;
      manifestBounds(read.parsed, bounds);
      if (proveScale) floors = scaleFloors(read.parsed);
    }
    const [a, b] = [results, args[args.indexOf('--results') + 2]];
    baselineResults = [JSON.parse(fs.readFileSync(a, 'utf8')) as RunResult];
    candidateResults = [JSON.parse(fs.readFileSync(b, 'utf8')) as RunResult];
    utcDates.push(runDate('baseline', 1, baselineResults[0]), runDate('candidate', 1, candidateResults[0]));
    baselineLabel = baselineResults[0].source?.slice(0, 9) ?? 'baseline';
    candidateLabel = candidateResults[0].source?.slice(0, 9) ?? 'candidate';
    for (const [side, label, result] of [
      ['baseline', baselineLabel, baselineResults[0]],
      ['candidate', candidateLabel, candidateResults[0]],
    ] as const)
      finished.push(runState({ side, commit: label, run: 1 }, result, floors, bounds, margins, refusal));
  } else {
    const manifest = value('--fixture');
    const candidate = value('--candidate');
    const baseline = value('--baseline') ?? installed?.commit;
    if (!manifest || !candidate || !baseline)
      throw new Error('Name --fixture and --candidate. Name --baseline when no installed build is recorded.');
    const soak = value('--soak') ?? '10';
    const timeout = value('--timeout') ?? '900';
    // Both sides launch under the same free memory floor.
    const minimumFree = value('--min-free-gb');
    const warmCap = value('--warm-cap-minutes');
    // A limit that the runner refuses stops the comparison before either build starts.
    const capRefusal = args.includes('--warm-cap-minutes') ? warmCapRefusal(Number(warmCap)) : null;
    if (capRefusal) throw new Error(capRefusal);
    // The candidate holds its warm-up until each named measure reads its value. With `--hold-both`, the baseline holds
    // too.
    const warmUntil = args.flatMap((arg, index) =>
      arg === '--warm-until' && args[index + 1] !== undefined ? ['--warm-until', args[index + 1]] : [],
    );
    const holdBoth = args.includes('--hold-both');
    fs.mkdirSync(output, { recursive: true });
    const read = readManifest(manifest);
    fixture = read.fixture;
    manifestBounds(read.parsed, bounds);
    if (proveScale) floors = scaleFloors(read.parsed);
    const refs: Record<Side, string> = { baseline, candidate };
    // Each repetition runs its warm-up launch and its measured launch back to back. The builds never overlap.
    const run = async (side: Side, index: number, buildDirectory: string) => {
      runOrder.push(`${side} ${index + 1}`);
      const status = { side, commit: refs[side], run: index + 1, startedAt: new Date().toISOString() };
      fs.writeFileSync(path.join(output, 'status.md'), statusText(status, finished, repeat));
      const suffix = repeat > 1 ? `-${index + 1}` : '';
      const repetition = await (dependencies.measure ?? runMeasure)(
        [
          '--fixture',
          manifest,
          '--commit',
          refs[side],
          '--warm-up',
          ...(refusal ? ['--refuse-saved-parent'] : []),
          '--soak',
          soak,
          '--timeout',
          timeout,
          '--build-cache',
          buildDirectory,
          ...(side === 'candidate' || holdBoth ? warmUntil : []),
          ...(side === 'candidate' ? ['--require-key-index'] : []),
          ...(minimumFree != null ? ['--min-free-gb', minimumFree] : []),
          ...(warmCap != null ? ['--warm-cap-minutes', warmCap] : []),
          ...(args.includes('--keep') ? ['--keep'] : []),
        ],
        path.join(output, `${side}${suffix}.log`),
      );
      // The floors, the bounds and the margins are known before the first run, so the state of a run is known here.
      const state = runState(
        { side, commit: refs[side], run: index + 1 },
        repetition.result,
        floors,
        bounds,
        margins,
        refusal,
      );
      // The saved result is the one that the comparison reads. A run that the comparison counts as incomplete saves
      // its result with `complete: false` and the note of its state. The runner's own file can say that the run is
      // complete. Only a complete run saves a copy of that file.
      const saved = path.join(output, `${side}-result${suffix}.json`);
      if (!state.complete)
        fs.writeFileSync(saved, JSON.stringify({ ...repetition.result, complete: false, note: state.note }, null, 2));
      else if (repetition.file) fs.copyFileSync(repetition.file, saved);
      // A warm-up can move the measured launch past midnight, so the date comes from the measured launch.
      utcDates.push(runDate(side, index + 1, repetition.result));
      finished.push(state);
      return repetition;
    };
    const repetitions = await runRepetitions({
      repeat,
      candidateFirst: args.includes('--candidate-first'),
      buildDirectory: (side) => path.join(output, `${side}-build`),
      run,
      keep: args.includes('--keep'),
      discard: dependencies.discard,
    });
    baselineResults = repetitions.baseline.map((repetition) => repetition.result);
    candidateResults = repetitions.candidate.map((repetition) => repetition.result);
    baselineLabel = baseline.slice(0, 9);
    candidateLabel = candidate.slice(0, 9);
  }
  const measures = compareResults(baselineResults, candidateResults, bounds, margins, refusal !== null);
  const missing = {
    baseline: missingMeasures(baselineResults, {}, margins, refusal !== null),
    candidate: missingMeasures(candidateResults, bounds, margins, refusal !== null),
  };
  const runs = { baseline: baselineResults, candidate: candidateResults };
  const shortfalls = floors ? scaleShortfalls(floors, runs) : [];
  const runCount = results ? 1 : repeat;
  const postingMedian = (results: RunResult[]) => {
    const values = results.map((run) => run.startupRecord?.stages?.firstRenderPosted ?? NaN);
    return values.every(Number.isFinite) ? median(values) : null;
  };
  const baselinePosting = refusal ? postingMedian(baselineResults) : null;
  const candidatePosting = refusal ? postingMedian(candidateResults) : null;
  const firstRenderPostedGainMs =
    baselinePosting === null || candidatePosting === null ? null : baselinePosting - candidatePosting;
  const postingMiss =
    refusal?.minimumFirstWaitMs !== undefined && firstRenderPostedGainMs !== null && firstRenderPostedGainMs <= 0
      ? `Candidate ${runCount === 1 ? 'run 1' : `runs 1 to ${runCount}`} median firstRenderPosted reads ${candidatePosting} ms. It must be below the baseline median of ${baselinePosting} ms.`
      : null;
  const timing = (value: number) => (Number.isFinite(value) ? `${value} ms` : 'not reported');
  const pairMisses = refusal
    ? baselineResults.flatMap((baselineResult, index) => {
        const baseline = baselineResult.startupRecord?.stages;
        const candidate = candidateResults[index].startupRecord?.stages;
        const timings = [
          ['firstRenderPosted', 'firstRenderPosted'],
          ['firstUsableRowMs', 'firstUsableRow'],
        ] as const;
        return timings.flatMap(([name, stage]) => {
          const base = baseline?.[stage] ?? NaN;
          const next = candidate?.[stage] ?? NaN;
          if (Number.isFinite(base) && Number.isFinite(next) && next < base) return [];
          const run = index + 1;
          return [
            `Candidate run ${run} ${name} reads ${timing(next)}. It must be below baseline run ${run}, which reads ${timing(base)}.`,
          ];
        });
      })
    : [];
  const comparisonMisses = [...pairMisses, ...(postingMiss ? [postingMiss] : [])];
  const discovery = refusal
    ? finished.map(({ side, run }) => {
        const requests = runs[side][run - 1]?.refusedParentStartup?.['discoveryRequests:completeDiscovery'];
        const count = Number.isSafeInteger(requests) && requests! > 0 ? requests! : null;
        return { side, run, requests: count };
      })
    : [];
  const unavailable = refusal
    ? Object.keys(REFUSAL_MEASURES).filter(
        (name) =>
          !measures.some(
            (measure) => measure.name === name && (measure.baseline !== null || measure.candidate !== null),
          ),
      )
    : [];
  // A repetition that fails or times out, or a run below a floor of `--prove-scale`, leaves the comparison incomplete.
  const complete =
    [...baselineResults, ...candidateResults].every((result) => result.complete === true) &&
    !missing.baseline.length &&
    !missing.candidate.length &&
    !shortfalls.length &&
    (!refusal || (finished.every((state) => state.complete) && !comparisonMisses.length));
  const regressions = measures.filter((m) => m.regressed).map((m) => m.name);
  // The result line opens the report, and a line for each incomplete run follows it. Its note names what the runner
  // reported, each floor of `--prove-scale` that the run misses and each measure that it lacks. The run order and UTC
  // date note follow the comparison measures table.
  const midnight = midnightNote(utcDates);
  const result = !complete
    ? [
        'Result: incomplete. Treat both tables as diagnostics only.',
        ...finished
          .filter((state) => !state.complete)
          .map((state) => `Incomplete run: ${runName(state, runCount)}. ${state.note ?? 'The run left no note.'}`),
        ...comparisonMisses,
      ].join('\n\n')
    : regressions.length
      ? `Result: regressed: ${regressions.join(', ')}.`
      : 'Result: within margins.';
  const table = [
    result,
    ...(floors ? [scaleLine(floors, runs)] : []),
    measuredLaunchTable(finished, runs, Boolean(results)),
    '### Comparison measures',
    markdownTable(measures, baselineLabel, candidateLabel),
    ...(refusal
      ? [
          `Posting gain (baseline median minus candidate median): ${firstRenderPostedGainMs === null ? 'not reported' : `${firstRenderPostedGainMs} ms`}.`,
          ...discovery.map(
            ({ side, run, requests }) =>
              `${side} run ${run} discovery: ${requests === null ? 'not reported' : requests === 1 ? 'one request' : `several requests (${requests})`}.`,
          ),
          'Discovery requests and cumulative worker pass time use the first accepted complete render as their cutoff.',
          'The posted list carries no activity source. Missing newest-turn time is a count of rows without that timestamp.',
          'Group changes use time groups from the posted rows. Known-row paint uses the newest generated running Codex rollout. The fixture activity and clock set its expected group.',
          ...(unavailable.length ? [`No run reports ${unavailable.join(', ')}.`] : []),
        ]
      : []),
    ...(runOrder.length ? [`Run order: ${runOrder.join(', ')}.`] : []),
    ...(midnight ? [midnight] : []),
  ].join('\n\n');
  // Each side reports its first incomplete run. The candidate also reports missed timing comparisons.
  const sideReport = (side: Side, label: string, runs: RunResult[]) => {
    const states = finished.filter((state) => state.side === side);
    const misses = side === 'candidate' ? comparisonMisses : [];
    const notes = [states.find((state) => !state.complete)?.note, ...misses].filter(Boolean);
    return {
      label,
      source: runs[0]?.source ?? null,
      complete: states.every((state) => state.complete) && !misses.length,
      note: notes.join(' ') || null,
      repetitions: runs.length,
    };
  };
  write(
    output,
    {
      baseline: sideReport('baseline', baselineLabel, baselineResults),
      candidate: sideReport('candidate', candidateLabel, candidateResults),
      installed,
      fixture,
      repeat,
      margins: MARGINS,
      floors: FLOORS,
      bounds,
      runOrder,
      crossedUtcMidnight: midnight !== null,
      utcDates,
      measureMargins: margins,
      measures,
      missing,
      regressions,
      ...(floors ? { scale: { floors, shortfalls } } : {}),
      ...(refusal
        ? {
            refusedSavedParent: {
              minimumFirstWaitMs: refusal.minimumFirstWaitMs ?? null,
              firstRenderPostedGainMs,
              discovery,
            },
          }
        : {}),
      complete,
    },
    table,
  );
  fs.writeFileSync(path.join(output, 'status.md'), statusText('reported', finished, runCount, comparisonMisses));
  process.stdout.write(`\n${table}\n\nComparison: ${output}\n`);
  if (!complete) {
    process.stderr.write('A run remained incomplete or missed a required measure, so the comparison proves nothing.\n');
    return 2;
  }
  if (regressions.length) {
    process.stderr.write(`The candidate regressed past its margin: ${regressions.join(', ')}.\n`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename)
  void runComparison(process.argv.slice(2)).then(
    (status) => {
      process.exitCode = status;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(3);
    },
  );
