// Keep a measured editor open after startup, give it dispatched work to chase, and read its counters.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projectSlug } from '../../src/transcript.ts';

// Each appended child turn grows the rollout by this many bytes of reasoning text, so a spend read has bytes to chase.
const CHILD_TURN_PADDING = 256 * 1024;

// Save performance diagnostics when the runner leaves a request file. The overlay sits at module scope, so it needs no
// activation boundary and applies to any baseline.
export const SOAK_OVERLAY = `
if (process.env.ARC_MEASURE_BLOCK_AGENTS === '1' && process.env.ARC_MEASURE_SOAK) {
  const soakFs = require('node:fs');
  const soakPath = require('node:path');
  const soakDirectory = process.env.ARC_MEASURE_SOAK;
  let soakBusy = false;
  const soakTimer = setInterval(() => {
    if (soakBusy) return;
    let names: string[] = [];
    try { names = soakFs.readdirSync(soakDirectory); } catch { return; }
    const next = names.filter((name: string) => name.endsWith('.request')).map((name: string) => name.slice(0, -'.request'.length))
      .find((name: string) => !names.includes(name + '.json') && !names.includes(name + '.failed'));
    if (!next) return;
    soakBusy = true;
    Promise.resolve(vscode.commands.executeCommand('arc.savePerformanceDiagnostics', soakPath.join(soakDirectory, next + '.json')))
      .then((written: unknown) => { if (!written) soakFs.writeFileSync(soakPath.join(soakDirectory, next + '.failed'), 'null'); },
        (error: unknown) => soakFs.writeFileSync(soakPath.join(soakDirectory, next + '.failed'), JSON.stringify(String(error))))
      .finally(() => { soakBusy = false; });
  }, 1000);
  soakTimer.unref?.();
}
`;

export function instrumentSoak(tree: string): void {
  const file = path.join(tree, 'extension', 'src', 'extension.ts');
  const text = fs.readFileSync(file, 'utf8');
  if (!/^import \* as vscode from 'vscode';$/m.test(text))
    throw new Error('The baseline lacks its editor import: extension.ts');
  fs.writeFileSync(file, text + SOAK_OVERLAY);
}

// Hard-link every file of a frozen tree into a run's own tree. New files then never reach the fixture, and linked files
// keep their identity, so a store a warm-up launch filled stays valid. A file the run appends to must be new. When the
// run directory sits on another filesystem, the tree is copied instead, and the warm-up fills the store from the copy.
export function linkTree(source: string, target: string): number {
  let linked = 0;
  const walk = (from: string, to: string) => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, entry.name);
      const b = path.join(to, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Frozen input contains a link: ${a}`);
      if (entry.isDirectory()) walk(a, b);
      else {
        try {
          fs.linkSync(a, b);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
          fs.copyFileSync(a, b);
        }
        fs.utimesSync(b, fs.statSync(a).atime, fs.statSync(a).mtime);
        linked++;
      }
    }
  };
  walk(source, target);
  return linked;
}

export interface DispatchSimulation {
  parent: string;
  child: string;
  childId: string;
  appends: number;
  bytes: number;
}

function line(record: unknown): string {
  return JSON.stringify(record) + '\n';
}

// Start one dispatched Codex session: a new Claude parent whose shell call launched `codex exec --json`, and the child
// rollout that call named. Both files are new, so no frozen file changes.
export function startDispatch(
  projects: string,
  codex: string,
  workspace: string,
  now = Date.now(),
): DispatchSimulation {
  const parentId = randomUUID();
  const childId = randomUUID();
  const at = (offset: number) => new Date(now + offset).toISOString();
  const parent = path.join(projects, projectSlug(workspace), `${parentId}.jsonl`);
  const toolUseId = `toolu_soak${parentId.replace(/-/g, '').slice(0, 16)}`;
  const command = 'codex exec --json "Measure a dispatched session"';
  const stdout = line({ type: 'thread.started', thread_id: childId });
  fs.mkdirSync(path.dirname(parent), { recursive: true });
  fs.writeFileSync(
    parent,
    [
      {
        type: 'user',
        sessionId: parentId,
        cwd: workspace,
        uuid: 'soak-u1',
        timestamp: at(0),
        message: { role: 'user', content: 'Dispatch a measured child.' },
      },
      {
        type: 'assistant',
        sessionId: parentId,
        cwd: workspace,
        uuid: 'soak-a1',
        parentUuid: 'soak-u1',
        timestamp: at(1),
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command } }],
        },
      },
      {
        type: 'user',
        sessionId: parentId,
        cwd: workspace,
        uuid: 'soak-u2',
        parentUuid: 'soak-a1',
        timestamp: at(2),
        toolUseResult: { stdout, stderr: '', interrupted: false },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: stdout }] },
      },
      {
        type: 'assistant',
        sessionId: parentId,
        cwd: workspace,
        uuid: 'soak-a2',
        parentUuid: 'soak-u2',
        timestamp: at(3),
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'The child is running.' }],
          stop_reason: 'end_turn',
        },
      },
    ]
      .map(line)
      .join(''),
  );
  const date = new Date(now);
  const day = [
    String(date.getUTCFullYear()),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ];
  const stamp = date.toISOString().slice(0, 19).replace(/:/g, '-');
  const child = path.join(codex, ...day, `rollout-${stamp}-${childId}.jsonl`);
  fs.mkdirSync(path.dirname(child), { recursive: true });
  const opening = line({
    timestamp: at(2),
    type: 'session_meta',
    payload: {
      id: childId,
      session_id: childId,
      timestamp: at(2),
      cwd: workspace,
      originator: 'codex_exec',
      source: 'exec',
      cli_version: '0.164.0',
      model_provider: 'openai',
    },
  });
  fs.writeFileSync(child, opening);
  return { parent, child, childId, appends: 0, bytes: Buffer.byteLength(opening) };
}

// Append one completed child turn with growing token totals.
export function appendDispatchTurn(simulation: DispatchSimulation, workspace: string, now = Date.now()): void {
  const turn = simulation.appends + 1;
  const turnId = randomUUID();
  const at = (offset: number) => new Date(now + offset).toISOString();
  const usage = (scale: number) => ({
    input_tokens: 20_000 * scale,
    cached_input_tokens: 8_000 * scale,
    cache_write_input_tokens: 0,
    output_tokens: 400 * scale,
    reasoning_output_tokens: 100 * scale,
    total_tokens: 20_400 * scale,
  });
  const text = `Measured child turn ${turn}.`;
  const bytes = [
    {
      timestamp: at(0),
      type: 'event_msg',
      payload: { type: 'task_started', turn_id: turnId, model_context_window: 475000 },
    },
    {
      timestamp: at(1),
      type: 'turn_context',
      payload: { turn_id: turnId, cwd: workspace, model: 'gpt-6.1-sol', effort: 'high' },
    },
    { timestamp: at(2), type: 'event_msg', payload: { type: 'user_message', message: `Continue turn ${turn}.` } },
    {
      timestamp: at(3),
      type: 'response_item',
      payload: {
        type: 'reasoning',
        summary: [],
        content: [{ type: 'reasoning_text', text: 'x'.repeat(CHILD_TURN_PADDING) }],
      },
    },
    {
      timestamp: at(4),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { total_token_usage: usage(turn), last_token_usage: usage(1), model_context_window: 475000 },
      },
    },
    { timestamp: at(5), type: 'event_msg', payload: { type: 'agent_message', phase: 'final_answer', message: text } },
    {
      timestamp: at(6),
      type: 'event_msg',
      payload: { type: 'task_complete', turn_id: turnId, last_agent_message: text },
    },
  ]
    .map(line)
    .join('');
  fs.appendFileSync(simulation.child, bytes);
  simulation.appends = turn;
  simulation.bytes += Buffer.byteLength(bytes);
}

export interface HostMemory {
  pid: number;
  workingSetBytes: number;
  peakWorkingSetBytes: number | null;
  privateBytes: number | null;
}

// Read the measured extension host's memory by its process ID. Windows reports the process's own peak working set.
// Linux reports its peak resident size. macOS reports current resident size only, so the caller keeps the sampled maximum.
export function hostMemory(pid: number): HostMemory | null {
  if (process.platform === 'win32') {
    const query = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object ProcessId,WorkingSetSize,PeakWorkingSetSize,PrivatePageCount | ConvertTo-Json -Compress`;
    const result = spawnSync('powershell', ['-NoProfile', '-Command', query], { encoding: 'utf8' });
    if (result.status !== 0 || !result.stdout.trim()) return null;
    const row = JSON.parse(result.stdout) as Record<string, number>;
    // Win32_Process reports PeakWorkingSetSize in kibibytes and the other sizes in bytes.
    return {
      pid,
      workingSetBytes: row.WorkingSetSize,
      peakWorkingSetBytes: row.PeakWorkingSetSize * 1024,
      privateBytes: row.PrivatePageCount,
    };
  }
  if (process.platform === 'linux') {
    let status: string;
    try {
      status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    } catch {
      return null;
    }
    const kib = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)\\s+kB`, 'm').exec(status)?.[1] ?? NaN) * 1024;
    const rss = kib('VmRSS');
    const peak = kib('VmHWM');
    return Number.isFinite(rss)
      ? { pid, workingSetBytes: rss, peakWorkingSetBytes: Number.isFinite(peak) ? peak : null, privateBytes: null }
      : null;
  }
  const rss = Number(spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());
  return rss > 0 ? { pid, workingSetBytes: rss * 1024, peakWorkingSetBytes: null, privateBytes: null } : null;
}

// The discovery counters that each side of a comparison must report. A soak whose end snapshot lacks one is
// incomplete, so a missing counter never passes as within its margin.
export const REQUIRED_DISCOVERY_MEASURES = [
  'publications',
  'continuations',
  'passMs',
  'readBytes',
  'dispatchSpendVisits',
  'dispatchSpendBytes',
] as const;

export function missingSoakMeasures(measures: Record<string, number>): string[] {
  return REQUIRED_DISCOVERY_MEASURES.filter((name) => !Number.isFinite(measures[name]));
}

// The work counters of the passes that compute the lifetime figures in slices. A value of 0 shows that a start ran no
// pass.
export const FIGURES_PASS_COUNTERS = [
  'lifetimeFiguresPasses',
  'lifetimeFiguresRounds',
  'lifetimeFiguresSlices',
] as const;

// The host counters the measure table names, by measure name. A refresh count reads the refreshes of its reason. Every
// other counter reads the `work` counter that `WORK_COUNTERS` names, or the `work` counter of its own name. A snapshot
// with no `compressedMerge` count holds no merge rows. Any other counter that a build never counted reports 0.
export const NAMED_COUNTERS = [
  'catalogWalks',
  'compressedDecodes',
  'compressedStoreWriteBytes',
  'compressedLoadMs',
  'backfillMs',
  'refreshCount:compressed-facts',
  'compressedMerge',
  'compressedMergeMs',
  'compressedMergeMaxMs',
  ...FIGURES_PASS_COUNTERS,
] as const;
const WORK_COUNTERS: Readonly<Record<string, string>> = { catalogWalks: 'catalogWalk' };

// The opening reads of each source. A finished catalog enumeration records all four, with 0 for a source with no reads.
// A snapshot that holds none of them comes from a build that does not count them, or from a launch before its first
// finished enumeration. Such a snapshot reports no row, so the comparison shows "not reported".
export const OPENING_READ_COUNTERS = [
  'openingsRead:parents',
  'openingsRead:codex',
  'openingsRead:collisions',
  'openingsRead:children',
] as const;

// These work counters describe walks, inline walks, follow-up walks, discovery passes, polls, selection scopes and catalog build sizes.
// Each one appears only when the snapshot holds it.
export const CAUSE_COUNTER_PREFIXES = [
  'walk:',
  'catalogWalk:inline',
  'catalogWalk:followUp:pass',
  'discoveryRequest:',
  'acceptedUnsettled',
  'compressedNames:',
  'poll:quiet',
  'selectionScope:',
  'catalogBuild:',
] as const;

// The work counters of the repository scope reads and of the process starts on the host thread. `repositoryScope:` and
// `processStart:` names are counts, and `processStartMs:` names are times. Each one appears only when the snapshot holds
// it. The gauges `processStartMaxMs:` pass through to the soak measures.
export const PROCESS_START_COUNTER_PREFIXES = ['repositoryScope:', 'processStart:', 'processStartMs:'] as const;

export const WORKER_COUNT_PREFIXES = ['workerEnd:', 'workerKept:'] as const;
export const SNAPSHOT_WORK_PREFIXES = ['projectSpend', 'majorGc', 'discoveryRun'] as const;

export const PROJECT_SPEND_COUNTERS = [
  'projectSpendViewRequests',
  'projectSpendViewDeferred',
  'projectSpendViewBuilds',
  'projectSpendViewRestarts',
  'projectSpendViewCompleted',
  'projectSpendViewSlices',
  'projectSpendViewWallMs',
  'projectSpendIndexSlices',
  'projectSpendIndexFiles',
  'projectSpendIndexChanged',
] as const;

// The work counters of the launch proofs of compressed children. Each one appears only when the snapshot holds it. The
// gauges with this prefix pass through to the soak measures.
export const COMPRESSED_PROOF_PREFIX = 'compressedProof';

// The bytes of the compressed facts as the worker holds them and as it posts them. Each one appears only when the snapshot
// holds it. The gauge `compressedFactsEntries` passes through to the soak measures.
export const COMPRESSED_FACTS_BYTES = ['compressedFactsFullBytes', 'compressedFactsPostedBytes'] as const;

// The work counters of the ledger saves: the summed slice time on the host thread, the bytes that the saves wrote and the
// failed saves. Each one appears only when the snapshot holds it. The gauge `spendLedgerSaveSliceMaxMs` passes through
// to the soak measures.
export const SPEND_LEDGER_MEASURES = [
  'spendLedgerSaveHostMs',
  'spendLedgerSaveBytes',
  'spendLedgerSaveFailures',
] as const;

// The work counters of the store reads. `storeReadBytes:<store>` adds the bytes that the host or the worker read from a
// store. `storeReadRecords:<store>` adds the records of those reads. Each one appears only when the snapshot holds it.
export const STORE_READ_PREFIXES = ['storeReadBytes:', 'storeReadRecords:'] as const;

// The bytes of each derived cache write. It appears only when the snapshot holds it.
export const DERIVED_CACHE_WRITE_MEASURES = ['derivedCacheWriteBytes'] as const;

// The posts of the store load and follow that carry an entry, and their posted bytes. Each one appears only when the
// snapshot holds it. The gauges `compressedLoadWorkerHeapMB` and `compressedLoadApplyMaxMs` pass through with every other
// gauge.
export const COMPRESSED_LOAD_MEASURES = ['compressedLoadPosts', 'compressedLoadPostedBytes'] as const;

// The used heap of the host thread in MiB at each startup stage and heap point of the startup block, as
// `startupHeapMiB:<stage>`.
export const STARTUP_HEAP_PREFIX = 'startupHeapMiB:';

// The discovery counters that name how each receipt scan opened, why relationship reads ran, and how many requests carried
// the reference entries. A snapshot from a build that does not count one of them holds no value, so the comparison shows
// "not reported".
export const DISCOVERY_CAUSE_MEASURES = [
  'receiptScanOpens',
  'receiptScanOpensNewWorker',
  'receiptScanOpensAfterEpoch',
  'receiptScanOpensAfterStore',
  'receiptScanOpensAfterRefusal',
  'receiptScanOpensAfterCompletion',
  'receiptScanOpensAfterCompletionStore',
  'receiptScanOpensAfterCompletionAge',
  'receiptScanOpensAfterCompletionUnproved',
  'receiptScanOpensAfterCompletionRevision',
  'receiptScanReuses',
  'receiptScanReuseLaunches',
  'receiptScanReuseLaunchesUnlinked',
  'receiptScanReuseUnlinkedSession',
  'receiptScanReuseUnlinkedFile',
  'receiptScanReuseUnlinkedPath',
  'receiptScanReuseUnlinkedOpening',
  'receiptScanFollows',
  'receiptScanFollowsYoung',
  'receiptScanFollowsUnproved',
  'receiptScanFollowsRoot',
  'receiptScanFollowsCache',
  'receiptScanFollowNames',
  'receiptScanFollowNamesChanged',
  'receiptScanFollowLaunches',
  'receiptScanOwedLaunches',
  'discoveryRequestReferenceSeeds',
  ...['claude', 'codex'].flatMap((agent) =>
    ['NoEntry', 'Rejected', 'Resumed', 'Growth', 'Validation', 'Boundary'].flatMap((cause) => [
      `${agent}Relationship${cause}Bytes`,
      `${agent}Relationship${cause}Sources`,
    ]),
  ),
];

// The soak snapshot supplies measures in the units the comparison reads. Paint acknowledgement delays stay in diagnostics.
export function soakMeasures(snapshot: {
  counters?: {
    discovery?: Record<string, number>;
    refreshes?: Record<string, { count: number; totalDurationMs: number; maximumDurationMs?: number }>;
    work?: Record<string, number>;
    gauges?: Record<string, number>;
    loopDelay?: { maxMs: number; p99Ms: number } | null;
    startup?: { heapMiB?: Record<string, number> };
  };
}): Record<string, number> {
  const discovery = snapshot.counters?.discovery ?? {};
  const out: Record<string, number> = {};
  for (const name of [
    'publications',
    'partialPublications',
    'continuations',
    'passMs',
    'readBytes',
    'dispatchSpendVisits',
    'dispatchSpendBytes',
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
    ...DISCOVERY_CAUSE_MEASURES,
  ])
    if (typeof discovery[name] === 'number') out[name] = discovery[name];
  for (const [reason, counts] of Object.entries(snapshot.counters?.refreshes ?? {})) {
    out[`refreshMs:${reason}`] = counts.totalDurationMs;
    out[`refreshCount:${reason}`] = counts.count;
    if (typeof counts.maximumDurationMs === 'number') out[`refreshMaxMs:${reason}`] = counts.maximumDurationMs;
  }
  const work = snapshot.counters?.work ?? {};
  for (const measure of NAMED_COUNTERS) {
    if (typeof out[measure] === 'number') continue;
    // A snapshot with no merge reports no merge row, so the comparison shows "not reported".
    if (measure.startsWith('compressedMerge') && typeof work.compressedMerge !== 'number') continue;
    const value = measure.startsWith('refreshCount:') ? undefined : work[WORK_COUNTERS[measure] ?? measure];
    out[measure] = typeof value === 'number' ? value : 0;
  }
  // A snapshot during the first enumeration holds only the sources that read so far, and the other sources report 0.
  if (OPENING_READ_COUNTERS.some((name) => typeof work[name] === 'number'))
    for (const name of OPENING_READ_COUNTERS) out[name] = work[name] ?? 0;
  for (const [name, value] of Object.entries(work))
    if (
      typeof value === 'number' &&
      [
        ...CAUSE_COUNTER_PREFIXES,
        ...PROCESS_START_COUNTER_PREFIXES,
        ...STORE_READ_PREFIXES,
        ...WORKER_COUNT_PREFIXES,
        ...SNAPSHOT_WORK_PREFIXES,
        COMPRESSED_PROOF_PREFIX,
      ].some((prefix) => name.startsWith(prefix))
    )
      out[name] = value;
  if (PROJECT_SPEND_COUNTERS.some((name) => typeof out[name] === 'number'))
    for (const name of PROJECT_SPEND_COUNTERS) out[name] ??= 0;
  if (typeof out.majorGcObserved === 'number') out.majorGcHeapSkipped ??= 0;
  for (const name of [
    ...COMPRESSED_FACTS_BYTES,
    ...COMPRESSED_LOAD_MEASURES,
    ...SPEND_LEDGER_MEASURES,
    ...DERIVED_CACHE_WRITE_MEASURES,
  ])
    if (typeof work[name] === 'number') out[name] = work[name];
  for (const [name, value] of Object.entries(snapshot.counters?.gauges ?? {}))
    if (typeof value === 'number' && !name.startsWith('paintAckDelayMs:')) out[name] = value;
  for (const [stage, value] of Object.entries(snapshot.counters?.startup?.heapMiB ?? {}))
    if (typeof value === 'number') out[`${STARTUP_HEAP_PREFIX}${stage}`] = value;
  const loopDelay = snapshot.counters?.loopDelay;
  if (loopDelay) {
    out.loopDelayMaxMs = loopDelay.maxMs;
    out.loopDelayP99Ms = loopDelay.p99Ms;
  }
  return out;
}
