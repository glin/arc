import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { SourceMap } from 'node:module';
import { setFlagsFromString } from 'node:v8';
import crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { buildSync } from 'esbuild';
import { afterAll, vi } from 'vitest';
import { tempDir } from '../src/temproot.ts';
import type { BudgetWorkspace } from '../src/budgetworkspace';

vi.stubGlobal('PANEL_CSS', '');
vi.stubGlobal('PANEL_JS', '');
vi.stubGlobal('PANEL_DEV_SERVER_URL', null);

// The budget table. A row limits one counter in one step of the script below.
const BUDGET_FILE = path.join(__dirname, '..', '..', 'scripts', 'test-budget.json');
const HOST_WORK_FILE = path.join(path.dirname(BUDGET_FILE), 'test-budget-host-work.json');
const budgetEnvironment = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8')).hostWorkEnvironment;
const coverageEnabled = (
  globalThis as typeof globalThis & {
    __vitest_worker__: { config: { coverage: { enabled: boolean } } };
  }
).__vitest_worker__.config.coverage.enabled;
const hostWorkSkip = coverageEnabled
  ? 'Host work counts require exclusive V8 coverage. Vitest coverage is enabled.'
  : process.platform !== budgetEnvironment.platform ||
      Number(process.versions.node.split('.')[0]) !== budgetEnvironment.nodeMajor
    ? `Host work rows require ${budgetEnvironment.platform} with Node ${budgetEnvironment.nodeMajor}. This run uses ${process.platform} with Node ${process.versions.node.split('.')[0]}.`
    : undefined;
const COUNTER_PREFIXES = [
  'openingsRead:',
  'discoveryRequest:',
  'walk:requested:',
  'renderPost:',
  'railPostRows:',
  'humanPromptStat:',
  'cachedLinks:',
  'watcher:grownMemberMiss:',
  'selection:',
];
// Bytes depend on the platform's path separators, so these counters can fall below budget without a change in the work.
const ONE_SIDED = new Set(['readBytes', 'dispatchSpendBytes']);
// Counts of host work with one exact name each.
const WORK_NAMES = new Set(['catalogWalk', 'watcher:grownMembers', 'pollDirectoryStats', 'childVersionStat']);

// Byte rows count paths and working directories in JSON, so a root of one serialized length keeps those bytes the same
// under any temporary directory.
const ROOT_BYTES = 160;
// Longer than the host's checkpoint interval, so the timer the host armed fires inside this wait.
const CHECKPOINT_WAIT_MS = 10 * 60 * 1000;

function serializedBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text)) - 2;
}

// Each padding character adds one byte, so the padding removes what a separator or a non-ASCII character adds.
function paddedRootPath(real: string, paths: Pick<path.PlatformPath, 'join'>): string {
  const start = paths.join(real, 'p');
  assert.ok(
    serializedBytes(start) <= ROOT_BYTES,
    `The temporary directory ${real} leaves no room to pad. Use a shorter TEMP.`,
  );
  return start + 'p'.repeat(ROOT_BYTES - serializedBytes(start));
}

function paddedRoot(base: string): string {
  const root = paddedRootPath(fs.realpathSync.native(base), path);
  fs.mkdirSync(root);
  return root;
}

// The worker's receipt walk stops at the temporary directory, and the fixture root is a real path. The worker takes the
// real spelling of that directory, so the walk stops at one level on every platform.
function workerTemporaryEnvironment(directory: string, real: (file: string) => string): Record<string, string> {
  const boundary = real(directory);
  return { TMPDIR: boundary, TMP: boundary, TEMP: boundary };
}

// The discovery charges of each step: reads, scans, and spend reads inside one root.
const DISCOVERY_NAMES = [
  'readBytes',
  'receiptScanOpensAfterCompletion',
  'receiptScanOpens',
  'receiptEntries',
  'receiptChecks',
  'parentChecks',
  'unsettledParentChanges',
  'dispatchSpendVisits',
  'dispatchSpendBytes',
  'dispatchSpendFiles',
  'dispatchSpendRereads',
  'dispatchSpendRootRestarts',
];

type Counts = Record<string, number>;
interface BudgetRow {
  reason: string;
  budget: number;
  margin: number;
}
let modules: {
  PanelProvider: any;
  ProgressiveWorker: any;
  CommitRepositories: any;
  RepositoryCommits: any;
  normalizeFsPath: (file: string) => string;
  POLL_BACKSTOP_WALK_MS: number;
  BUDGET_CLOCK: number;
  rootNormalizer: (root: string, platform?: NodeJS.Platform) => (text: string) => string;
};
let workspace: BudgetWorkspace;
let workerSource: (home: string, clock?: string) => string;
const coverageSession = new Session();
let coverageStarted = false;

export async function initializeBudgetHost(coverage = false) {
  if (coverage && !hostWorkSkip) {
    // Interpreter execution keeps precise block counts independent of compiler tiers and feedback allocation.
    setFlagsFromString('--no-opt --no-maglev --no-sparkplug --no-lazy-feedback-allocation');
    // Coverage starts before product bytecode compiles, including when another case runs first.
    coverageStarted = true;
    coverageSession.connect();
    await coverageSession.post('Debugger.enable');
    await coverageSession.post('Profiler.enable');
    await coverageSession.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  }
  const root = paddedRoot(tempDir('count-budget-'));
  vi.stubEnv('ARC_HOME', path.join(root, 'arc'));
  vi.stubEnv('ARC_PROJECTS_ROOT', path.join(root, 'projects'));
  vi.stubEnv('ARC_CODEX_ROOT', path.join(root, 'sessions'));
  const [{ budgetWorkspace, BUDGET_CLOCK }, host, worker, commits, repository, transcript, scheduler, generate] =
    await Promise.all([
      import('../src/budgetworkspace.ts'),
      import('../src/panelhost.ts'),
      import('../src/progressiveworker.ts'),
      import('../src/commitrepositories.ts'),
      import('../src/gitcommits.ts'),
      import('../src/transcript.ts'),
      import('../src/scheduler.ts'),
      import('../scripts/panel-startup-measure/generate.ts'),
    ]);
  modules = {
    PanelProvider: host.PanelProvider,
    ProgressiveWorker: worker.ProgressiveWorker,
    CommitRepositories: commits.CommitRepositories,
    RepositoryCommits: repository.RepositoryCommits,
    normalizeFsPath: transcript.normalizeFsPath,
    POLL_BACKSTOP_WALK_MS: scheduler.POLL_BACKSTOP_WALK_MS,
    BUDGET_CLOCK,
    rootNormalizer: generate.rootNormalizer,
  };
  workspace = budgetWorkspace(root);
  const bundle = buildSync({
    entryPoints: [path.join(__dirname, '..', 'src', 'progressiveworker-entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    write: false,
  }).outputFiles[0].text;
  // A frozen worker clock keeps every pass inside its deadlines, so one pass reads the same files on every run. It holds the
  // start of the script, so the open spend band of a recently changed file applies as it does in a real host. A `clock` file
  // adds the milliseconds that it holds, so a test moves the worker clock only when it writes the file.
  const temporary = workerTemporaryEnvironment(os.tmpdir(), fs.realpathSync.native);
  workerSource = (home, clock) =>
    `performance.now=()=>0;Date.now=()=>${clock ? `${BUDGET_CLOCK}+Number(require('node:fs').readFileSync(${JSON.stringify(clock)},'utf8'))` : BUDGET_CLOCK};process.env.ARC_HOME=${JSON.stringify(home)};Object.assign(process.env,${JSON.stringify(temporary)});${bundle}`;
}

afterAll(async () => {
  if (coverageStarted) {
    await coverageSession.post('Profiler.stopPreciseCoverage');
    coverageSession.disconnect();
  }
});

function counts(counters: { snapshot(): any }, posts: Counts): Counts {
  const snapshot = counters.snapshot();
  const row: Counts = { ...posts };
  for (const [name, count] of Object.entries<number>(snapshot.work))
    if (WORK_NAMES.has(name) || COUNTER_PREFIXES.some((prefix) => name.startsWith(prefix))) row[name] = count;
  for (const [name, entry] of Object.entries<{ count: number }>(snapshot.refreshes))
    if (name === 'catalog-enumeration') row[`refreshCount:${name}`] = entry.count;
  for (const name of DISCOVERY_NAMES) if (snapshot.discovery[name] !== undefined) row[name] = snapshot.discovery[name];
  return row;
}

function difference(after: Counts, before: Counts): Counts {
  const row: Counts = {};
  for (const name of new Set([...Object.keys(after), ...Object.keys(before)]))
    row[name] = (after[name] ?? 0) - (before[name] ?? 0);
  return row;
}

// Names each counter that differs from its row, each nonzero counter with no row, and each row that no step measures. A
// counter with no record in one step reads 0, so a row of 0 needs that counter reported by some other step.
function outsideBudget(measured: Record<string, Counts>, rows: Record<string, BudgetRow>): string[] {
  const failures: string[] = [];
  const reported = new Set(Object.values(measured).flatMap((row) => Object.keys(row)));
  for (const [key, budget] of Object.entries(rows)) {
    const [step, counter] = key.split(' | ');
    if (measured[step]?.[counter] !== undefined || (budget.budget === 0 && reported.has(counter))) continue;
    failures.push(
      `Step "${step}", counter ${counter}: not measured, recorded budget ${budget.budget}. The step or the counter was renamed or removed. If the change is intended, rename or delete the row in scripts/test-budget.json. If the change is not intended, find the cause.`,
    );
  }
  for (const [step, row] of Object.entries(measured)) {
    for (const [counter, count] of Object.entries(row)) {
      const budget = rows[`${step} | ${counter}`];
      if (!budget) {
        if (count !== 0)
          failures.push(
            `Step "${step}", counter ${counter}: measured ${count}, with no budget row. If the work is intended, add a row to scripts/test-budget.json with a reason. If the work is not intended, find the cause.`,
          );
        continue;
      }
      const high = count > budget.budget + budget.margin;
      const low = !ONE_SIDED.has(counter) && count < budget.budget - budget.margin;
      if (high || low)
        failures.push(
          `Step "${step}", counter ${counter}: measured ${count}, recorded budget ${budget.budget} with margin ${budget.margin}. The count ${high ? 'rose' : 'fell'}. The row says: ${budget.reason} If the change is intended, ${high ? 'raise' : 'lower'} the row in scripts/test-budget.json with a reason. If the change is not intended, find the cause.`,
        );
    }
  }
  return failures;
}

// Counts the panel messages that carry rows, so a post that sends more rows than the panel needs moves a row.
function countPost(posts: Counts, message: any): void {
  if (!['render', 'rail', 'selection'].includes(message?.type)) return;
  const add = (name: string, count: number) => (posts[name] = (posts[name] ?? 0) + count);
  add(`posted:${message.type}`, 1);
  if (message.rows) add(`posted:${message.type}:${message.rows.base === null ? 'snapshot' : 'delta'}`, 1);
  add(`posted:${message.type}:rows`, (message.sessions?.length ?? 0) + (message.rail?.length ?? 0));
}

// One activation of the panel host. The host, its worker and its counters are real. The test owns the clock, the panel and
// the watcher events.
function activate(options: { stubReadPasses: boolean; coverage?: boolean; workerClock?: string }) {
  const { PanelProvider, ProgressiveWorker, CommitRepositories, RepositoryCommits } = modules;
  vi.spyOn(PanelProvider.prototype, 'wireEditorListeners').mockImplementation(() => {});
  vi.spyOn(PanelProvider.prototype, 'createRepositoryScope').mockImplementation(() => ({
    snapshot: (folders: string[]) => ({ ready: true, revision: 1, roots: folders }),
    checkoutSnapshot: () => [],
    dispose() {},
  }));
  const provider = new PanelProvider(
    workspace.home,
    { fsPath: workspace.root },
    undefined,
    undefined,
    workspace.derivedCacheFile,
    workspace.codexOpeningsFile,
    undefined,
    { appendLine() {}, dispose() {} },
  ) as Record<string, any>;
  const worker = new ProgressiveWorker(
    workerSource(workspace.home, options.workerClock),
    () => false,
    (file: string) => provider.repeatedCoverage(file, 'worker'),
    undefined,
    (sample: unknown) => provider.performanceCounters.recordDiscoveryTransport?.(sample),
  );
  if (options.coverage) {
    // Worker publications use one order, independent of filesystem receipt enumeration.
    const applyFacts = provider.applyDispatchFacts.bind(provider);
    provider.applyDispatchFacts = (facts: Array<{ sessionId: string }>) =>
      applyFacts([...facts].sort((a, b) => a.sessionId.localeCompare(b.sessionId)));
  }
  const posts: Counts = {};
  // Counts each request at the host's send, so a file the host asks the worker to read again moves a row.
  const send = worker.run.bind(worker);
  worker.run = (request: { kind: string }, ...rest: unknown[]) => {
    const name = `workerRequest:${request.kind}`;
    posts[name] = (posts[name] ?? 0) + 1;
    return send(request, ...rest);
  };
  const noGit = { run: async () => null };
  Object.assign(provider, {
    progressiveWorker: worker,
    commitRepositories: new CommitRepositories(noGit, () => {}),
    repositoryCommits: new RepositoryCommits(noGit, () => {}),
    folders: () => workspace.folders,
    notePanelStart() {},
    allowThemeFiles() {},
    shell: () => '',
    releaseQueuedEditOffer() {},
    closeBrowserStagingForHost() {},
    watchDirectories() {},
  });
  // A cold start reads every file once. Its metadata and enrichment passes are a fixed cost that the later steps guard.
  if (options.stubReadPasses)
    Object.assign(provider, {
      prepareMetadata: async () => true,
      prepareRailEnrichment: async () => ({ changed: false, progress: false, stale: [] }),
    });
  const started: Promise<unknown>[] = [];
  for (const method of [
    'refresh',
    'continueDiscovery',
    'pollCatalog',
    'refineDispatchedSpend',
    ...(options.coverage ? ['prepareMetadata', 'prepareRailEnrichment'] : []),
  ]) {
    const original = provider[method];
    provider[method] = (...args: unknown[]) => {
      const run = original.apply(provider, args);
      started.push(run);
      return run;
    };
  }
  let receive: (message: unknown) => unknown = () => assert.fail('the panel never attached');
  // The panel messages since a test called `recordPosts`, until it calls the function that call returned.
  let recorded: unknown[] | null = null;
  const recordPosts = () => {
    const messages: unknown[] = [];
    recorded = messages;
    return () => {
      recorded = null;
      return messages;
    };
  };
  const disposable = { dispose() {} };
  provider.attach({
    active: () => true,
    visible: () => true,
    webview: {
      html: '',
      cspSource: '',
      options: {},
      asWebviewUri: (uri: unknown) => uri,
      postMessage: (message: unknown) => {
        countPost(posts, message);
        recorded?.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (listener: typeof receive) => {
        receive = listener;
        return disposable;
      },
    },
    onDidChangeVisibility: () => disposable,
    onDidDispose: () => disposable,
  });
  // True when no worker request, refresh, Codex priming or poll runs.
  const idle = () => {
    const state = options.coverage ? { pendingCount: worker.pending.size, active: [] } : worker.snapshot();
    if (state.pendingCount || state.active.length || provider.refreshController || provider.pendingRefresh)
      return false;
    return !provider.codexPriming && !provider.pollInFlight;
  };
  // Throws once real time passes `deadline`, a `process.hrtime.bigint()` reading that fake timers leave alone. `check`
  // names the check: `waiting` while the settle awaits started calls, `return` right before the settle returns, and
  // `turn` at the top of each turn of the settle. The error names the work that still runs, or says that none runs. The
  // `return` check then also says that the settle was about to return.
  const checkDeadline = (deadline: bigint | undefined, check: 'turn' | 'waiting' | 'return' = 'turn') => {
    if (deadline === undefined || process.hrtime.bigint() <= deadline) return;
    const none = 'no started call, worker request, refresh, Codex priming or poll runs.';
    if (check !== 'waiting' && !started.length && idle())
      throw new Error(
        check === 'return'
          ? `The host passed its deadline right before the settle returned, with no work running: ${none}`
          : `The host passed its deadline with no work running: ${none}`,
      );
    const state = worker.snapshot();
    throw new Error(
      `The host did not settle before its deadline: worker requests ${JSON.stringify(state.active.map((request: { kind: string }) => request.kind))} of ${state.pendingCount} pending, refreshController ${Boolean(provider.refreshController)}, pendingRefresh ${Boolean(provider.pendingRefresh)}, codexPriming ${Boolean(provider.codexPriming)}, pollInFlight ${Boolean(provider.pollInFlight)}.`,
    );
  };
  // Awaits `work`, and rejects once real time passes `deadline` while it still runs.
  const within = (work: Promise<unknown>, deadline: bigint | undefined) =>
    deadline === undefined
      ? work
      : new Promise((resolve, reject) => {
          let ended = false;
          work.then(
            (value) => {
              ended = true;
              resolve(value);
            },
            (error) => {
              ended = true;
              reject(error);
            },
          );
          const check = () => {
            if (ended) return;
            try {
              checkDeadline(deadline, 'waiting');
              setImmediate(check);
            } catch (error) {
              reject(error);
            }
          };
          setImmediate(check);
        });
  // Waits for the host to go idle, then moves the clock a fixed distance, so every timer fires at one point of the script.
  // With a `deadline`, it throws once real time passes it, also right before it returns. Its error names what still runs,
  // or says that none runs. It then also waits until the work that the last move started ends, with no further move.
  const settle = async (deadline?: bigint) => {
    const stepMs = 200;
    for (let advanced = 0; ;) {
      checkDeadline(deadline);
      await new Promise((resolve) => setImmediate(resolve));
      if (started.length) {
        await within(Promise.all(started.splice(0)), deadline);
        continue;
      }
      if (!idle()) continue;
      if (advanced === 10) {
        checkDeadline(deadline, 'return');
        return;
      }
      vi.advanceTimersByTime(stepMs);
      // Discovery can take many passes, and each pass waits on one zero-length timer. Only quiet time counts.
      if (!provider.dispatchDiscoveryPending && !provider.dispatchSpendPending) advanced++;
      if (advanced === 10 && deadline === undefined) return;
    }
  };
  return {
    provider,
    worker,
    posts,
    settle,
    idle,
    started,
    recordPosts,
    receive: (message: unknown) => receive(message),
  };
}

// Replaces the workspace that `activate` serves and returns the one it replaced.
function replaceWorkspace(next: BudgetWorkspace): BudgetWorkspace {
  const previous = workspace;
  workspace = next;
  return previous;
}

interface HostSample {
  // JSON bytes by field name.
  bytes: Record<string, number>;
  // The distinct objects that all fields reach together.
  objects: number;
  failures: string[];
}

// The JSON bytes of each own data field of the provider, with each spelling of `root` as one token. `Reflect.ownKeys`
// lists the fields, so a field that is not enumerable counts, and a symbol key counts under its description. An
// accessor field counts nothing, and its getter never runs. Nested values follow `JSON.stringify`, with these changes.
// Map and Set contents count as arrays and a BigInt as a string. Every finite number writes as 0, so a clock value, a
// duration or a heap reading moves no byte, while a collection that grows adds bytes. A value with a `toJSON` method,
// other than a Date, writes its own enumerable properties, so a custom serializer hides nothing. A Date writes as its
// text. Each run of backslashes in a string value becomes one `/`, and then the root spellings in that string become
// tokens. The nesting depth of an encoded path and the separators of the root then move no byte. The whole text takes
// the root replacement again, which covers object keys. A root match continues through path parts of letters, digits,
// `_`, `.` and `-`. On macOS and Linux a backslash also counts as such a character. A space or any other character ends
// the match. On Windows, each separator inside the match becomes `/`. Outside a match, an object key keeps its
// backslashes. A repeated object of one field writes as "[seen]". A field that throws joins `failures`.
// `objects` counts the distinct objects that all fields reach together. The count walks the fields in name order with
// one set, so a field that holds copies of the objects of another field adds objects. Map and Set contents count as
// they serialize, and the provider itself counts nothing.
function hostFieldBytes(provider: object, root: string, platform: NodeJS.Platform = process.platform): HostSample {
  const normalize = modules.rootNormalizer(root, platform);
  const bytes: Record<string, number> = Object.create(null);
  const failures: string[] = [];
  const reached = new WeakSet();
  // The entry pairs that the Map conversion builds. They are not objects of the provider.
  const built = new WeakSet();
  let objects = 0;
  const fields = Reflect.ownKeys(provider)
    .flatMap((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(provider, key)!;
      if (!('value' in descriptor)) return [];
      return [{ name: typeof key === 'symbol' ? (key.description ?? '') : key, value: descriptor.value as unknown }];
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const { name, value } of fields) {
    if (Object.hasOwn(bytes, name)) {
      failures.push(`${name}: two provider fields take this name`);
      continue;
    }
    const seen = new WeakSet();
    try {
      const text = JSON.stringify(value, function (this: object, key: string, serialized: unknown) {
        // JSON.stringify calls `toJSON` before the replacer, so the original value comes from its holder.
        const held = Object.getOwnPropertyDescriptor(this, key);
        const original: unknown = held && 'value' in held ? held.value : serialized;
        if (original === provider) return undefined;
        if (original && typeof original === 'object') {
          if (seen.has(original)) return '[seen]';
          seen.add(original);
          if (!built.has(original) && !reached.has(original)) {
            reached.add(original);
            objects++;
          }
          if (original instanceof Map) {
            const pairs = [...original];
            for (const pair of pairs) built.add(pair);
            return pairs;
          }
          if (original instanceof Set) return [...original];
          if (!(original instanceof Date) && typeof (original as { toJSON?: unknown }).toJSON === 'function')
            return { ...original };
        }
        if (typeof serialized === 'bigint') return serialized.toString();
        if (typeof serialized === 'number') return Number.isFinite(serialized) ? 0 : serialized;
        if (typeof serialized === 'string') {
          const forward = serialized.replace(/\\+/g, '/');
          return forward.includes('/') ? normalize(forward) : forward;
        }
        return serialized;
      });
      bytes[name] = text === undefined ? 0 : Buffer.byteLength(normalize(text));
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { bytes, objects, failures };
}

interface HostBytesRow {
  reason: string;
  budget?: number;
  margin?: number;
  // What the row counts, when it counts no bytes.
  unit?: string;
  excluded?: true;
}

// A field above this many bytes for each added session needs a row.
const HOST_BYTES_FLOOR = 64;
const HOST_BYTES_TOTAL = 'all fields';
const HOST_OBJECTS = 'distinct objects';
// The object count holds to within half an object between runs, so one more object for each session fails.
const HOST_OBJECTS_MARGIN = 0.5;

// Only an own `excluded` of `true` excludes a row.
const hostBytesExcluded = (row: HostBytesRow) => Object.hasOwn(row, 'excluded') && row.excluded === true;

// The bytes for each added session of each field and of the sum of the fields that no row excludes, and the distinct
// objects for each added session. A provider field with the name of the sum or of the object count fails.
function hostBytesGrowth(
  low: Pick<HostSample, 'bytes' | 'objects'>,
  high: Pick<HostSample, 'bytes' | 'objects'>,
  added: number,
  rows: Record<string, HostBytesRow>,
): Record<string, number> {
  const growth: Record<string, number> = Object.create(null);
  const read = (table: Record<string, number>, name: string) => (Object.hasOwn(table, name) ? table[name] : 0);
  let total = 0;
  for (const name of new Set([...Object.keys(low.bytes), ...Object.keys(high.bytes)])) {
    assert.ok(
      name !== HOST_BYTES_TOTAL && name !== HOST_OBJECTS,
      `The provider field "${name}" takes the name of a host bytes total row. Rename the field.`,
    );
    growth[name] = (read(high.bytes, name) - read(low.bytes, name)) / added;
    if (!(Object.hasOwn(rows, name) && hostBytesExcluded(rows[name]))) total += growth[name];
  }
  growth[HOST_BYTES_TOTAL] = total;
  growth[HOST_OBJECTS] = (high.objects - low.objects) / added;
  return growth;
}

// Records the budget and the margin of each row that a field measures from its growth, except an excluded row. The
// object row takes its growth to two decimals and the margin of half an object. A byte row takes its growth rounded up
// and a margin of 10 percent of its budget, at least the floor.
function updateHostBytesRows(rows: Record<string, HostBytesRow>, growth: Record<string, number>): void {
  for (const [name, row] of Object.entries(rows)) {
    if (hostBytesExcluded(row) || !Object.hasOwn(growth, name)) continue;
    if (name === HOST_OBJECTS) {
      row.budget = Math.max(0, Number(growth[name].toFixed(2)));
      row.margin = HOST_OBJECTS_MARGIN;
      continue;
    }
    row.budget = Math.max(0, Math.ceil(growth[name]));
    row.margin = Math.max(HOST_BYTES_FLOOR, Math.ceil(row.budget / 10));
  }
}

const countable = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

// Names each row with an `excluded` other than `true`, each row without a usable budget and margin, each field above its
// row, each field above the floor with no row, and each row that no field measures.
function outsideHostBytes(growth: Record<string, number>, rows: Record<string, HostBytesRow>): string[] {
  const failures: string[] = [];
  for (const [name, row] of Object.entries(rows)) {
    if (Object.hasOwn(row, 'excluded') && row.excluded !== true)
      failures.push(
        `Host bytes row "${name}": its excluded value ${JSON.stringify(row.excluded)} is not true. Set it to true or remove it in scripts/test-budget.json.`,
      );
    if (!Object.hasOwn(growth, name))
      failures.push(
        `Host bytes row "${name}": no provider field measures it. The row says: ${row.reason} If the field was renamed or removed, rename or delete the row in scripts/test-budget.json.`,
      );
    else if (!hostBytesExcluded(row) && !(countable(row.budget) && countable(row.margin)))
      failures.push(
        `Host bytes row "${name}": its budget ${row.budget} or margin ${row.margin} is not a number of 0 or more. Run the case with ARC_UPDATE_HOST_BYTES=1 to record both.`,
      );
  }
  for (const [name, bytes] of Object.entries(growth)) {
    const measured = Number(bytes.toFixed(2));
    if (!Object.hasOwn(rows, name)) {
      if (bytes > HOST_BYTES_FLOOR)
        failures.push(
          `Field ${name}: ${measured} bytes for each added session, above the floor of ${HOST_BYTES_FLOOR} with no row in scripts/test-budget.json. The field keeps a copy for each session. If the copy is intended, add a row with a reason. If it is not intended, find the cause.`,
        );
      continue;
    }
    const row = rows[name];
    if (hostBytesExcluded(row) || !countable(row.budget) || !countable(row.margin)) continue;
    if (bytes > row.budget! + row.margin!)
      failures.push(
        `Field ${name}: ${measured} ${row.unit ?? 'bytes'} for each added session, row "${name}" records ${row.budget} with margin ${row.margin}. The row says: ${row.reason} If the growth is intended, raise the row with a reason. If it is not intended, find the cause.`,
      );
  }
  return failures;
}

interface HostCoverage {
  listed: number;
  events: Record<string, Map<string, number>>;
}

async function hostCoverage(
  extra: number,
  session: Session,
  locations: Map<string, Map<number, string>>,
): Promise<HostCoverage> {
  const { budgetWorkspace } = await import('../src/budgetworkspace.ts');
  const savedWorkspace = workspace;
  const savedEnvironment = new Map(
    ['ARC_HOME', 'ARC_PROJECTS_ROOT', 'ARC_CODEX_ROOT'].map((name) => [name, process.env[name]]),
  );
  const root = paddedRoot(tempDir('visit-budget-'));
  // Receipt names keep discovery publication order fixed across fixture roots.
  let serial = 0;
  const uuid = vi
    .spyOn(crypto, 'randomUUID')
    .mockImplementation(() => `00000004-0000-4000-8000-${(++serial).toString(16).padStart(12, '0')}`);
  try {
    workspace = budgetWorkspace(root);
  } finally {
    uuid.mockRestore();
  }
  const update = crypto.Hash.prototype.update;
  // Unique fixture IDs keep source keys distinct without the random temporary path changing their sort order.
  const hash = vi.spyOn(crypto.Hash.prototype, 'update').mockImplementation(function (
    this: crypto.Hash,
    ...args: Parameters<crypto.Hash['update']>
  ) {
    const data = args[0];
    if (typeof data === 'string' && /^(claude|codex)\0/.test(data)) args[0] = data.split('\0').slice(0, 2).join('\0');
    return Reflect.apply(update, this, args);
  });
  vi.stubEnv('ARC_HOME', workspace.home);
  vi.stubEnv('ARC_PROJECTS_ROOT', workspace.projects);
  vi.stubEnv('ARC_CODEX_ROOT', workspace.codexSessions);
  const source = workspace.parents[70];
  for (let index = 0; index < extra; index++) {
    const sessionId = `00000003-${index.toString(16).padStart(4, '0')}-4000-8000-000000000000`;
    const file = path.join(path.dirname(source.file), `${sessionId}.jsonl`);
    fs.writeFileSync(file, fs.readFileSync(source.file, 'utf8').replaceAll(source.sessionId, sessionId));
    fs.utimesSync(file, new Date(modules.BUDGET_CLOCK - 3_600_000), new Date(modules.BUDGET_CLOCK - 3_600_000));
    workspace.parents.push({ ...source, sessionId, file });
  }
  const settledDirectory = new Date(modules.BUDGET_CLOCK - 3_600_000);
  fs.utimesSync(path.dirname(source.file), settledDirectory, settledDirectory);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(modules.BUDGET_CLOCK);
  // The fixed clock keeps the sampler's deadline in the future without running its interval.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  // A canceled timer keeps a Node handle while the script drives polls and omits recurring diagnostic ticks.
  const inactiveInterval = setTimeout(() => {}, 0);
  clearTimeout(inactiveInterval);
  const interval = vi.spyOn(globalThis, 'setInterval').mockReturnValue(inactiveInterval);
  // Garbage collection callbacks depend on when V8 runs them, independent of the fixture clock.
  const observe = PerformanceObserver.prototype.observe;
  const observer = vi
    .spyOn(PerformanceObserver.prototype, 'observe')
    .mockImplementation(function (this: PerformanceObserver, options) {
      if ('type' in options && options.type === 'gc') return;
      if ('entryTypes' in options && options.entryTypes.includes('gc')) {
        const entryTypes = options.entryTypes.filter((type) => type !== 'gc');
        if (entryTypes.length > 0) observe.call(this, { ...options, entryTypes });
        return;
      }
      observe.call(this, options);
    });
  const active = activate({ stubReadPasses: false, coverage: true });
  const events: HostCoverage['events'] = {};
  try {
    await active.receive({ type: 'ready' });
    await active.settle();
    await active.provider.pollCatalog();
    await active.settle();
    assert.equal(active.provider.dispatchFacts.size, workspace.dispatches.length);
    const measure = async (name: string, act: () => unknown) => {
      await session.post('Profiler.takePreciseCoverage');
      await act();
      await active.settle();
      const { result } = await session.post('Profiler.takePreciseCoverage');
      const functions = new Map<string, number>();
      for (const script of result) {
        const file = script.url.replaceAll('\\', '/');
        if (
          !file.includes('/extension/src/') ||
          file.endsWith('/budgetworkspace.ts') ||
          /\.test\.[cm]?[jt]s(?:$|\?)/.test(file)
        )
          continue;
        const raw = (await session.post('Debugger.getScriptSource', { scriptId: script.scriptId })).scriptSource;
        let names = locations.get(script.scriptId);
        if (!names || script.functions.some((fn) => !names!.has(fn.ranges[0].startOffset))) {
          names ??= new Map();
          const encodedMap = /sourceMappingURL=data:application\/json;base64,([^\s]+)/.exec(raw)?.[1];
          assert.ok(encodedMap, `No source map for ${file}`);
          const sourceMap = new SourceMap(JSON.parse(Buffer.from(encodedMap, 'base64').toString('utf8')));
          for (const fn of script.functions) {
            const offset = fn.ranges[0].startOffset;
            const prefix = raw.slice(0, offset);
            const line = prefix.split('\n').length - 1;
            const column = prefix.length - prefix.lastIndexOf('\n') - 1;
            const entry = sourceMap.findEntry(line, column);
            const position =
              'originalLine' in entry
                ? `${entry.originalLine + 1}:${entry.originalColumn + 1}`
                : `generated:${line + 1}:${column + 1}`;
            const location = `${file.split('/extension/src/')[1]}:${position}`;
            names.set(offset, `${location} ${fn.functionName || '<anonymous>'}`);
          }
          locations.set(script.scriptId, names);
        }
        for (const fn of script.functions) {
          const body = raw.slice(fn.ranges[0].startOffset, fn.ranges[0].endOffset);
          if (/^\(\) => \{ try \{ return (?:[\w$]+|__vite_ssr_import_\d+__\.[\w$]+) \} catch \{\} \}$/.test(body))
            continue;
          const key = names.get(fn.ranges[0].startOffset)!;
          functions.set(key, (functions.get(key) ?? 0) + fn.ranges.reduce((sum, range) => sum + range.count, 0));
        }
      }
      events[name] = functions;
    };
    const walks = active.provider.performanceCounters.snapshot().work.catalogWalk;
    await measure('poll refresh', () => active.provider.pollCatalog());
    assert.equal(active.provider.performanceCounters.snapshot().work.catalogWalk, walks);
    await measure('selection', () => active.receive({ type: 'showSession', session: workspace.parents[50].sessionId }));
    await measure('one turn', () => {
      const source = workspace.parents[10];
      workspace.growSource(source, Date.now());
      active.provider.pendingWatch.noteFileEvent(
        path.dirname(source.file),
        path.basename(source.file),
        'change',
        modules.normalizeFsPath,
      );
      active.provider.runPendingWatch({ cause: 'quiet', firstAt: 0, lastAt: 0, firedAt: 0 });
    });
    await measure('discovery reply', async () => {
      active.provider.dispatchDiscoveryPending = true;
      await active.provider.continueDiscovery();
    });
    await measure('session list post', () => active.receive({ type: 'setRailFilters', railFilters: [] }));
    await measure('append inside a turn', () => {
      const source = workspace.parents[20];
      workspace.growTurn(source, Date.now());
      active.provider.pendingWatch.noteFileEvent(
        path.dirname(source.file),
        path.basename(source.file),
        'change',
        modules.normalizeFsPath,
      );
      active.provider.runPendingWatch({ cause: 'quiet', firstAt: 0, lastAt: 0, firedAt: 0 });
    });
    return { listed: active.provider.catalog.sessions.length, events };
  } finally {
    active.provider.writeDerivedCache = () => true;
    active.provider.dispose();
    active.worker.stop();
    clock.mockRestore();
    hash.mockRestore();
    interval.mockRestore();
    observer.mockRestore();
    vi.useRealTimers();
    workspace = savedWorkspace;
    for (const [name, value] of savedEnvironment) vi.stubEnv(name, value);
  }
}

export {
  BUDGET_FILE,
  HOST_WORK_FILE,
  hostWorkSkip,
  coverageSession,
  hostCoverage,
  workspace,
  replaceWorkspace,
  modules,
  paddedRoot,
  paddedRootPath,
  serializedBytes,
  ROOT_BYTES,
  workerTemporaryEnvironment,
  counts,
  difference,
  outsideBudget,
  activate,
  CHECKPOINT_WAIT_MS,
  hostFieldBytes,
  hostBytesGrowth,
  updateHostBytesRows,
  outsideHostBytes,
  HOST_BYTES_FLOOR,
  HOST_OBJECTS,
  HOST_OBJECTS_MARGIN,
  hostBytesExcluded,
};
export type { Counts, BudgetRow, HostBytesRow, HostSample };
