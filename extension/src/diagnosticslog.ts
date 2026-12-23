// Writes per-host JSON-line diagnostics from a directory, host identity, and clock.
// Each host writes its own file to avoid interleaved appends across editor windows and instances.
// Instance identity on each line supports sorting by time and grouping by host.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { LostPage, PageHeap, WrittenPageHeap } from './pagehealth';
import type { StartupMilestone } from './performancediagnostics';

// The directory this module owns, under the Arc home directory.
export const DIAGNOSTICS_LOG_DIRECTORY = 'logs';

// Byte threshold for stopping ordinary log lines, and retained log file count.
export const DIAGNOSTICS_LOG_MAXIMUM_BYTES = 8 * 1024 * 1024;
export const DIAGNOSTICS_LOG_KEPT_FILES = 20;

// Matches owned log filenames. Pruning leaves other names untouched.
const LOG_FILE_NAME = /^arc-\d{8}-\d{6}-\d+\.jsonl$/;

export type DiagnosticsRecord = Record<string, unknown>;

export interface DiagnosticsLog {
  // Writes a line when detailed logging is enabled. Returns immediately when disabled.
  log(event: string, record?: DiagnosticsRecord): void;
  // Writes regardless of the detailed logging setting, including startup threshold warnings.
  warn(event: string, record?: DiagnosticsRecord): void;
  // Selected log file path, or null before the first successful directory setup.
  file(): string | null;
  // Reports whether detailed logging is enabled so callers can skip building records.
  enabled(): boolean;
}

export interface DiagnosticsLogOptions {
  // What `arc.diagnostics.log` says.
  enabled: boolean;
  // The directory this log owns. It prunes and writes here, and nowhere else.
  directory: string;
  // Workspace identifier included on every line.
  workspace: string;
  pid: number;
  // Host start time used in the filename and instance identity.
  startedAt: number;
  // Clock used for each line, injectable for tests.
  now?: () => number;
  maximumBytes?: number;
  keptFiles?: number;
  measurementRun?: string;
}

function twoDigits(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

// UTC timestamps keep filename sorting stable when local clocks move backward.
function stamp(at: number): string {
  const when = new Date(at);
  return (
    `${when.getUTCFullYear()}${twoDigits(when.getUTCMonth() + 1)}${twoDigits(when.getUTCDate())}` +
    `-${twoDigits(when.getUTCHours())}${twoDigits(when.getUTCMinutes())}${twoDigits(when.getUTCSeconds())}`
  );
}

export function diagnosticsLogFileName(startedAt: number, pid: number): string {
  return `arc-${stamp(startedAt)}-${pid}.jsonl`;
}

// Combines process id and start time to distinguish host runs across windows and restarts.
export function diagnosticsInstanceIdentity(startedAt: number, pid: number): string {
  return `${pid}-${startedAt.toString(36)}`;
}

// Keeps the newest matching regular files. Pruning neither recurses nor removes directories or symbolic links.
export function pruneDiagnosticsLogs(directory: string, keep: number): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const owned = entries
    .filter((entry) => entry.isFile() && LOG_FILE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const removed: string[] = [];
  for (const name of owned.slice(0, Math.max(0, owned.length - keep))) {
    try {
      fs.unlinkSync(path.join(directory, name));
      removed.push(name);
    } catch {
      // Failed deletion leaves the file for a later prune attempt.
    }
  }
  return removed;
}

class FileDiagnosticsLog implements DiagnosticsLog {
  private readonly now: () => number;
  private readonly maximumBytes: number;
  private readonly instance: string;
  private target: string | null = null;
  private written = 0;
  private stopped = false;

  constructor(private readonly options: DiagnosticsLogOptions) {
    this.now = options.now ?? Date.now;
    this.maximumBytes = options.maximumBytes ?? DIAGNOSTICS_LOG_MAXIMUM_BYTES;
    this.instance = diagnosticsInstanceIdentity(options.startedAt, options.pid);
  }

  log(event: string, record?: DiagnosticsRecord): void {
    // Disabled logging skips serialization and filesystem operations.
    if (!this.options.enabled) {
      return;
    }
    this.write(event, record);
  }

  warn(event: string, record?: DiagnosticsRecord): void {
    this.write(event, record);
  }

  file(): string | null {
    return this.target;
  }

  enabled(): boolean {
    return this.options.enabled;
  }

  private write(event: string, record?: DiagnosticsRecord): void {
    if (this.stopped) {
      return;
    }
    // Logging failures must not interrupt the measured operation.
    // Circular references and BigInt values fail JSON serialization.
    try {
      const line = this.line(event, record);
      const bytes = Buffer.byteLength(line, 'utf8');
      if (!this.open()) {
        return;
      }
      if (this.written + bytes > this.maximumBytes) {
        this.stopped = true;
        this.append(this.line('logFull', { maximumBytes: this.maximumBytes, writtenBytes: this.written }));
        return;
      }
      if (this.append(line)) {
        this.written += bytes;
      }
    } catch {
      // Drops the failed line without interrupting the caller.
    }
  }

  private line(event: string, record?: DiagnosticsRecord): string {
    return `${JSON.stringify({
      at: new Date(this.now()).toISOString(),
      pid: this.options.pid,
      instance: this.instance,
      ...(this.options.measurementRun ? { measurementRun: this.options.measurementRun } : {}),
      workspace: this.options.workspace,
      event,
      ...record,
    })}\n`;
  }

  private open(): boolean {
    if (this.target) {
      return true;
    }
    const directory = this.options.directory;
    try {
      fs.mkdirSync(directory, { recursive: true });
    } catch {
      this.stopped = true;
      return false;
    }
    pruneDiagnosticsLogs(directory, this.options.keptFiles ?? DIAGNOSTICS_LOG_KEPT_FILES);
    this.target = path.join(directory, diagnosticsLogFileName(this.options.startedAt, this.options.pid));
    try {
      this.written = fs.statSync(this.target).size;
    } catch {
      this.written = 0;
    }
    return true;
  }

  private append(line: string): boolean {
    if (!this.target) {
      return false;
    }
    try {
      fs.appendFileSync(this.target, line, 'utf8');
      return true;
    } catch {
      // Append failure stops logging without interrupting the caller.
      this.stopped = true;
      return false;
    }
  }
}

export function createDiagnosticsLog(options: DiagnosticsLogOptions): DiagnosticsLog {
  return new FileDiagnosticsLog(options);
}

export async function readStartupArtifact(directory: string): Promise<unknown> {
  try {
    const [text, bundle] = await Promise.all([
      fs.promises.readFile(path.join(directory, 'build-identity.json'), 'utf8'),
      fs.promises.readFile(path.join(directory, 'extension.js')),
    ]);
    const identity = JSON.parse(text);
    if (!identity || identity.extensionSha256 !== createHash('sha256').update(bundle).digest('hex'))
      return { unavailable: true };
    return identity;
  } catch {
    return { unavailable: true };
  }
}

// Returns a no-op log until a caller supplies a diagnostics directory.
export function silentDiagnosticsLog(): DiagnosticsLog {
  return {
    log() {},
    warn() {},
    file() {
      return null;
    },
    enabled() {
      return false;
    },
  };
}

export const HOST_HEALTH_CADENCE_MS = 5000;
export const HOST_HEALTH_EVENT_BYTES = 64 * 1024;
export const HOST_HEALTH_KEPT_RUNS = 20;
export const HOST_HEALTH_EVENT_RATE = 8;
export const HOST_HEALTH_IN_FLIGHT = 32;
// Duration below which `observe` drops a returned operation.
export const HOST_HEALTH_SLOW_MS = 100;
// Longest wait of `HostHealth.closed` for the publication of the clean snapshot.
export const HOST_HEALTH_CLOSE_MS = 1_000;
const HOST_HEALTH_SNAPSHOT_BYTES = 16 * 1024;
// Room for the `publication` block that the writer adds to a built snapshot.
const HOST_HEALTH_PUBLICATION_BYTES = 256;
const HEALTH_NAME = /^health-[a-f0-9-]{36}\.(json|json\.next|jsonl|previous\.jsonl)$/;
const HEALTH_PHASES = [
  'select',
  'new',
  'send',
  'retention',
  'serialize',
  'ledgerSave',
  'serializer',
  'shutdown',
  'refresh',
  'sessionIndex',
  'hostSave',
] as const;
export type HostHealthPhase = (typeof HEALTH_PHASES)[number];
const HEALTH_EVENTS = [
  'activated',
  'attached',
  'adopted',
  'disposed',
  'ready',
  'unready',
  'parseRejected',
  'ack',
  'postFailed',
  'pageLost',
  'tabOrphaned',
  'begin',
  'settled',
  'clean',
] as const;
type HostHealthEvent = (typeof HEALTH_EVENTS)[number];
export type HostHealthOutcome = 'returned' | 'failed' | 'pending' | 'rejected';

export interface HostHealthOptions {
  directory: string;
  workspace: string;
  build: { sourceCommit: string | null; dirty: boolean | null; builtAt: number; unavailable?: 'watch' | 'missing' };
  bundle?: string;
  pid?: number;
  now?: () => number;
  wall?: () => number;
  counts?: () => {
    attached: number;
    ready: number;
    retainedTabs: number | null;
    panels: { id: number; ready: boolean; sent: number; ack: number; heap?: PageHeap }[];
    lostPages?: readonly LostPage[];
  };
  pulse?: (sequence: number) => void;
  // Times one synchronous call on the host thread under a name.
  hostStep?: <T>(name: string, run: () => T) => T;
  work?: () =>
    | {
        worker: ReturnType<import('./progressiveworker').ProgressiveWorker['snapshot']>;
        discovery: import('./progressiveworker').DiscoveryCharges & {
          continuations: number;
          publications: number;
          partialPublications: number;
        };
        discoveryObservation?: {
          hostRequest: number;
          generation: number;
          sequence: number;
          ageSinceReceiptMs: number;
          charges: import('./progressiveworker').DiscoveryCharges;
        } | null;
        generation: number;
        discoveryPending: boolean;
        discoverySpendPending?: boolean;
        loadingFailed: boolean;
        checkpoint: { position: number; sequence: number; sources: number; completed: number } | null;
        hostSaves?: { pending: number; oldestAgeMs: number | null };
      }
    | undefined;
}

// The JSON text of a snapshot. A text over `bytes` leaves out the heap samples, then the lost pages, then every other heap
// figure, so the figures of the page never stop the health record.
function pageHeapWithin(
  record: { panels: { observations: { heap?: PageHeap }[] }; lostPages?: readonly LostPage[] },
  bytes: number,
): string {
  const unsampled = (heap: PageHeap | undefined): WrittenPageHeap | undefined =>
    heap && { ...heap, samplesMiB: undefined };
  const observed = (heap: (heap: PageHeap | undefined) => WrittenPageHeap | undefined) => ({
    ...record.panels,
    observations: record.panels.observations.map((panel) => ({ ...panel, heap: heap(panel.heap) })),
  });
  const panels = observed(unsampled);
  const lostPages = record.lostPages?.map((page) => ({ ...page, heap: unsampled(page.heap) }));
  let text = JSON.stringify(record);
  for (const smaller of [
    { panels, lostPages },
    { panels, lostPages: undefined },
    { panels: observed(() => undefined), lostPages: undefined },
  ]) {
    if (Buffer.byteLength(text) <= bytes) break;
    text = JSON.stringify({ ...record, ...smaller });
  }
  return text;
}

// Sparse evidence survives an extension-host exit independently of detailed logging.
// Only bounded content-free lifecycle and work observations reach disk.
export class HostHealth {
  readonly provider = randomUUID();
  readonly file: string;
  private readonly events: string;
  private readonly previous: string;
  private readonly now: () => number;
  private readonly wall: () => number;
  private readonly started: number;
  private readonly bundleStamp: string | null;
  // The stamp of the last completed bundle stat. A failed stat sets it to null.
  private bundleNow: string | null;
  private bundleStatRunning = false;
  private bundleStatMaxMs = 0;
  // The end of the last completed bundle stat, or null when no bundle is given.
  private bundleStatEndedAt: number | null = null;
  // The newest snapshot text that waits for the writer. A newer text replaces it.
  private pending: string | null = null;
  private publishing = false;
  private flushed: Promise<void> = Promise.resolve();
  private replaced = 0;
  private publicationMaxMs = 0;
  private cleanText: string | null = null;
  private cleanEnded!: () => void;
  // Settles when the writer ends the publication of the clean snapshot, with success or failure.
  private readonly cleanPublished = new Promise<void>((resolve) => (this.cleanEnded = resolve));
  // The bound that `dispose` arms when it offers the clean snapshot.
  private cleanBound: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private journalFailed = false;
  // True while `dispose` runs.
  private disposing = false;
  private clean = false;
  private bytes = 0;
  private sequence = 0;
  private rateAt = 0;
  private emitted = 0;
  private suppressed = 0;
  private dropped = 0;
  private lastSample: number;
  private ioFailures = 0;
  private observationFailures = 0;
  private outcomeSnapshotAt = -Infinity;
  private readonly outcomes: {
    request: number;
    panel: number;
    phase: HostHealthPhase;
    outcome: HostHealthOutcome;
    durationMs: number;
  }[] = [];
  private readonly outcomeCounts: Partial<Record<HostHealthPhase, Partial<Record<HostHealthOutcome, number>>>> = {};
  private readonly active = new Map<number, { phase: HostHealthPhase; started: number; panel: number }>();
  private readonly samples: unknown[] = [];
  private readonly counters: Partial<Record<HostHealthEvent, number>> = {};

  constructor(private readonly options: HostHealthOptions) {
    this.now = options.now ?? (() => performance.now());
    this.wall = options.wall ?? Date.now;
    this.started = this.now();
    this.lastSample = this.started;
    this.rateAt = this.started;
    this.file = path.join(options.directory, `health-${this.provider}.json`);
    this.events = path.join(options.directory, `health-${this.provider}.jsonl`);
    this.previous = path.join(options.directory, `health-${this.provider}.previous.jsonl`);
    this.bundleStamp = this.diskStamp();
    this.bundleNow = this.bundleStamp;
    if (options.bundle) this.bundleStatEndedAt = this.now();
    try {
      fs.mkdirSync(options.directory, { recursive: true });
      const owned = fs
        .readdirSync(options.directory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && HEALTH_NAME.test(entry.name));
      const runs = new Map<string, number>();
      for (const entry of owned) {
        const run = entry.name.slice(0, 43);
        try {
          runs.set(run, Math.max(runs.get(run) ?? 0, fs.statSync(path.join(options.directory, entry.name)).mtimeMs));
        } catch {
          // A peer activation can remove an enumerated file.
        }
      }
      const remove = new Set(
        [...runs]
          .sort((a, b) => b[1] - a[1])
          .slice(HOST_HEALTH_KEPT_RUNS - 1)
          .map(([name]) => name),
      );
      for (const entry of owned)
        if (remove.has(entry.name.slice(0, 43))) {
          try {
            fs.rmSync(path.join(options.directory, entry.name), { force: true });
          } catch {
            // Retention failure does not prevent this activation from recording.
          }
        }
    } catch {
      this.stopped = true;
    }
    this.event('activated');
    // The first snapshot is written before the constructor returns, so the file exists for `arc.openDiagnosticsLog`.
    const first = this.sampleText('unknown', true);
    if (first !== null) {
      try {
        const text = this.stamp(first);
        if (Buffer.byteLength(text) > HOST_HEALTH_SNAPSHOT_BYTES) this.stopped = true;
        else {
          this.publish(text);
          this.stopped = false;
        }
      } catch {
        this.ioFailures++;
        this.stopped = true;
      }
    }
    this.timer = setInterval(() => {
      if (this.options.hostStep) this.options.hostStep('healthSample', () => this.sample());
      else this.sample();
      try {
        this.options.pulse?.(++this.sequence);
      } catch {
        this.observationFailures++;
      }
    }, HOST_HEALTH_CADENCE_MS);
    this.timer.unref();
  }

  event(
    event: HostHealthEvent,
    panel = 0,
    phase?: HostHealthPhase,
    request = 0,
    outcome?: HostHealthOutcome,
    durationMs?: number,
    heapMiB?: number,
  ): void {
    if (this.clean || !HEALTH_EVENTS.includes(event)) return;
    this.counters[event] = Math.min(Number.MAX_SAFE_INTEGER, (this.counters[event] ?? 0) + 1);
    const now = this.now();
    if (now - this.rateAt >= 1000) {
      this.rateAt = now;
      this.emitted = 0;
    }
    if (this.emitted >= HOST_HEALTH_EVENT_RATE) {
      this.suppressed++;
      return;
    }
    this.emitted++;
    if (this.stopped) return;
    try {
      const line =
        JSON.stringify({
          at: this.wall(),
          elapsedMs: now - this.started,
          event,
          panel: Number.isSafeInteger(panel) && panel >= 0 ? panel : 0,
          request: Number.isSafeInteger(request) && request >= 0 ? request : 0,
          durationMs:
            typeof durationMs === 'number' && Number.isFinite(durationMs) ? Math.max(0, durationMs) : undefined,
          heapMiB: Number.isSafeInteger(heapMiB) ? heapMiB : undefined,
          phase: phase && HEALTH_PHASES.includes(phase) ? phase : undefined,
          outcome: outcome && ['returned', 'failed', 'pending', 'rejected'].includes(outcome) ? outcome : undefined,
        }) + '\n';
      const lineBytes = Buffer.byteLength(line);
      // The line reaches the disk before the call returns, so it precedes a hang that follows it.
      const append = () => {
        if (this.bytes + lineBytes > HOST_HEALTH_EVENT_BYTES) {
          try {
            this.bytes = fs.statSync(this.events).size;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            this.bytes = 0;
          }
          if (this.bytes + lineBytes > HOST_HEALTH_EVENT_BYTES) {
            if (fs.existsSync(this.previous)) fs.unlinkSync(this.previous);
            try {
              fs.renameSync(this.events, this.previous);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
            this.bytes = 0;
          }
        }
        fs.appendFileSync(this.events, line, 'utf8');
        this.bytes += lineBytes;
      };
      if (this.options.hostStep) this.options.hostStep('healthEvent', append);
      else append();
      this.journalFailed = false;
    } catch {
      this.ioFailures++;
      this.journalFailed = true;
    }
  }

  begin(phase: HostHealthPhase, panel = 0): number {
    if (this.clean || !HEALTH_PHASES.includes(phase)) return 0;
    if (this.active.size >= HOST_HEALTH_IN_FLIGHT) {
      this.dropped++;
      return 0;
    }
    const request = ++this.sequence;
    this.active.set(request, {
      phase,
      started: this.now(),
      panel: Number.isSafeInteger(panel) && panel >= 0 ? panel : 0,
    });
    this.event('begin', panel, phase, request);
    return request;
  }

  settle(request: number, outcome: HostHealthOutcome = 'returned'): void {
    const work = this.active.get(request);
    if (!work) return;
    this.active.delete(request);
    this.record(request, work.panel, work.phase, outcome, this.now() - work.started);
  }

  // Records an operation that finished without a `begin`. A returned operation shorter than HOST_HEALTH_SLOW_MS leaves no record.
  observe(phase: HostHealthPhase, elapsedMs: number, outcome: HostHealthOutcome = 'returned', panel = 0): void {
    if (this.clean || !HEALTH_PHASES.includes(phase)) return;
    if (outcome === 'returned' && !(elapsedMs >= HOST_HEALTH_SLOW_MS)) return;
    this.record(++this.sequence, Number.isSafeInteger(panel) && panel >= 0 ? panel : 0, phase, outcome, elapsedMs);
  }

  private record(
    request: number,
    panel: number,
    phase: HostHealthPhase,
    outcome: HostHealthOutcome,
    elapsedMs: number,
  ): void {
    const result = ['returned', 'failed', 'pending', 'rejected'].includes(outcome) ? outcome : 'failed';
    const durationMs = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
    this.outcomes.push({ request, panel, phase, outcome: result, durationMs });
    if (this.outcomes.length > 16) this.outcomes.shift();
    const counts = (this.outcomeCounts[phase] ??= {});
    counts[result] = Math.min(Number.MAX_SAFE_INTEGER, (counts[result] ?? 0) + 1);
    const suppressed = this.suppressed;
    this.event('settled', panel, phase, request, result, durationMs);
    if (this.suppressed !== suppressed && this.now() - this.outcomeSnapshotAt >= 1000) {
      this.outcomeSnapshotAt = this.now();
      this.sample('unknown', false);
    }
  }

  status(): { file: string; failed: boolean; provider: string } {
    return { file: this.file, failed: this.stopped || this.journalFailed, provider: this.provider };
  }

  // Builds a snapshot and hands it to the writer, then starts a bundle stat. No call here waits on the disk.
  sample(termination: 'unknown' | 'clean' = 'unknown', heartbeat = true): void {
    if (this.clean) return;
    const text = this.sampleText(termination, heartbeat);
    // A `counts` or `work` callback can dispose the recorder, and the clean snapshot then stays the last one offered.
    if (this.clean) return;
    if (text !== null) this.offer(text);
    this.statBundle();
  }

  // Resolves when no publication runs and no snapshot waits for the writer.
  written(): Promise<void> {
    return this.flushed;
  }

  // Settles when the writer ends the publication of the clean snapshot, or HOST_HEALTH_CLOSE_MS after `dispose` offers it
  // or `renewCleanBound` starts that bound again. The bound of `boundMs` from this call ends the wait only when `dispose`
  // has not run before it fires. Synchronous work can delay that bound past a later `dispose`, and the bound of `dispose`
  // then ends the wait.
  closed(boundMs = HOST_HEALTH_CLOSE_MS): Promise<void> {
    return new Promise((resolve) => {
      const bound = setTimeout(() => {
        if (!this.clean) resolve();
      }, boundMs);
      bound.unref?.();
      void this.cleanPublished.then(() => {
        clearTimeout(bound);
        resolve();
      });
    });
  }

  // The snapshot text without its `publication` block, or null when building it failed.
  private sampleText(termination: 'unknown' | 'clean', heartbeat: boolean): string | null {
    try {
      const now = this.now();
      const memory = process.memoryUsage();
      this.samples.push({
        elapsedMs: now - this.started,
        lagMs: heartbeat ? Math.max(0, now - this.lastSample - HOST_HEALTH_CADENCE_MS) : null,
        rss: memory.rss,
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        external: memory.external,
      });
      if (this.samples.length > 12) this.samples.shift();
      if (heartbeat) this.lastSample = now;
      let counts: ReturnType<NonNullable<HostHealthOptions['counts']>> | undefined;
      let work: ReturnType<NonNullable<HostHealthOptions['work']>> | undefined;
      try {
        counts = this.options.counts?.();
        work = this.options.work?.();
      } catch {
        this.observationFailures++;
      }
      const count = (value: unknown) =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 1_000_000) : null;
      const build = this.options.build;
      const record = {
        version: 1,
        provider: this.provider,
        pid: this.options.pid ?? process.pid,
        workspace: createHash('sha256').update(this.options.workspace).digest('hex'),
        at: this.wall(),
        elapsedMs: now - this.started,
        termination,
        logging: this.journalFailed ? 'failed' : 'active',
        ioFailures: this.ioFailures,
        observationFailures: this.observationFailures,
        build: {
          sourceCommit:
            typeof build.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(build.sourceCommit)
              ? build.sourceCommit
              : null,
          dirty: typeof build.dirty === 'boolean' ? build.dirty : null,
          builtAt: build.builtAt > 0 && Number.isFinite(build.builtAt) ? build.builtAt : null,
          unavailable: build.unavailable === 'watch' || build.unavailable === 'missing' ? build.unavailable : undefined,
          diskChanged: this.bundleStamp === null ? null : this.bundleNow !== this.bundleStamp,
        },
        panels: {
          attached: count(counts?.attached),
          ready: count(counts?.ready),
          retainedTabs: count(counts?.retainedTabs),
          observations: (counts?.panels ?? []).slice(0, 16).map((panel) => ({
            id: count(panel.id),
            ready: panel.ready,
            sent: count(panel.sent),
            ack: count(panel.ack),
            heap: panel.heap,
          })),
        },
        lostPages: counts?.lostPages ?? [],
        counters: this.counters,
        work,
        outcomes: this.outcomes,
        outcomeCounts: this.outcomeCounts,
        suppressed: this.suppressed,
        dropped: this.dropped,
        active: [...this.active].map(([request, work]) => ({
          request,
          panel: work.panel,
          phase: work.phase,
          elapsedMs: now - work.started,
        })),
        samples: this.samples,
        memoryScopes: {
          rss: 'extension-host process including all extensions and worker threads',
          heap: 'extension-host thread',
          external: 'extension-host thread',
        },
      };
      return pageHeapWithin(record, HOST_HEALTH_SNAPSHOT_BYTES - HOST_HEALTH_PUBLICATION_BYTES);
    } catch {
      this.ioFailures++;
      this.stopped = true;
      return null;
    }
  }

  // The writer publishes the clean snapshot. A synchronous write here could land before a running rename, and that rename
  // would then put back an `unknown` snapshot.
  dispose(): void {
    // A `counts` or `work` callback that disposes the recorder while this call builds the clean text returns here.
    if (this.clean || this.disposing) return;
    this.disposing = true;
    // A disposal that throws, for example from the clock, leaves a later call free to publish the clean snapshot.
    try {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.event('clean');
      const text = this.sampleText('clean', true);
      this.clean = true;
      this.active.clear();
      if (text === null) this.cleanEnded();
      else {
        this.cleanText = text;
        this.armCleanBound();
        this.offer(text);
      }
    } finally {
      this.disposing = false;
    }
  }

  // Starts the bound of the clean wait again while that bound is armed. The disposal arms the bound and then offers the
  // clean text. For that armed wait, `endClean` runs when the bound expires or when the writer ends the publication of
  // the clean text. When the disposal builds no clean text, the wait ends without a bound and without `endClean`. A
  // renewal while no bound is armed starts no new wait. Synchronous work after the offer can keep the file callbacks of
  // the writer behind a bound that is already due.
  renewCleanBound(): void {
    if (this.cleanBound) this.armCleanBound();
  }

  // The clean wait ends at this bound when the writer has not ended the publication by then.
  private armCleanBound(): void {
    if (this.cleanBound) clearTimeout(this.cleanBound);
    this.cleanBound = setTimeout(() => this.endClean(), HOST_HEALTH_CLOSE_MS);
    this.cleanBound.unref?.();
  }

  private endClean(): void {
    if (this.cleanBound) clearTimeout(this.cleanBound);
    this.cleanBound = null;
    this.cleanEnded();
  }

  // Keeps only the newest waiting text. One publication runs at a time.
  private offer(text: string): void {
    if (this.pending !== null) this.replaced++;
    this.pending = text;
    if (!this.publishing) this.flushed = this.drain();
  }

  private async drain(): Promise<void> {
    this.publishing = true;
    try {
      while (this.pending !== null) {
        const taken = this.pending;
        this.pending = null;
        try {
          const text = this.stamp(taken);
          if (Buffer.byteLength(text) > HOST_HEALTH_SNAPSHOT_BYTES) {
            this.stopped = true;
            continue;
          }
          const started = this.now();
          await fs.promises.mkdir(this.options.directory, { recursive: true });
          await fs.promises.writeFile(`${this.file}.next`, text, 'utf8');
          await fs.promises.rename(`${this.file}.next`, this.file);
          this.publicationMaxMs = Math.max(this.publicationMaxMs, this.now() - started);
          this.stopped = false;
        } catch {
          this.ioFailures++;
          this.stopped = true;
        } finally {
          if (taken === this.cleanText) this.endClean();
        }
      }
    } finally {
      this.publishing = false;
    }
  }

  // Adds the `publication` block and sets `ioFailures` when the writer takes the text, so the snapshot counts the
  // replacement that the text's own offer caused and every publication that ended before it.
  private stamp(text: string): string {
    const block = {
      replaced: this.replaced,
      maxMs: this.publicationMaxMs,
      bundleStatMaxMs: this.bundleStatMaxMs,
      bundleStatAgeMs: this.bundleStatEndedAt === null ? null : this.now() - this.bundleStatEndedAt,
    };
    // The first match is the top-level count: every field before it holds a number, an identifier, a hash or a fixed word.
    const counted = text.replace(/"ioFailures":\d+/, `"ioFailures":${this.ioFailures}`);
    return counted.slice(0, -1) + ',"publication":' + JSON.stringify(block) + '}';
  }

  // Runs at most one bundle stat at a time, apart from the writer. A failed stat reports the bundle as changed and does
  // not count as an I/O failure.
  private statBundle(): void {
    const bundle = this.options.bundle;
    if (!bundle || this.bundleStatRunning) return;
    this.bundleStatRunning = true;
    const started = this.now();
    void (async () => {
      try {
        const stat = await fs.promises.stat(bundle);
        this.bundleNow = `${stat.size}:${stat.mtimeMs}`;
      } catch {
        this.bundleNow = null;
      } finally {
        const ended = this.now();
        this.bundleStatMaxMs = Math.max(this.bundleStatMaxMs, ended - started);
        this.bundleStatEndedAt = ended;
        this.bundleStatRunning = false;
      }
    })();
  }

  private diskStamp(): string | null {
    if (!this.options.bundle) return null;
    try {
      const stat = fs.statSync(this.options.bundle);
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return null;
    }
  }

  private publish(text: string): void {
    fs.mkdirSync(this.options.directory, { recursive: true });
    fs.writeFileSync(`${this.file}.next`, text, 'utf8');
    fs.renameSync(`${this.file}.next`, this.file);
  }
}

// Sparse startup history remains available with detailed logging disabled.
export class StartupHistory {
  // Records that wait for the writer, in order. The queue always appends and keeps `panel-revived` and `sweep-ended`.
  // Every other record replaces the last waiting record if that record is not kept, and appends otherwise.
  private readonly pending: { line: string; kept: boolean }[] = [];
  private writing = false;
  private flushed: Promise<void> = Promise.resolve();
  private stopped = false;
  private disposed = false;
  private deadline: ReturnType<typeof setTimeout> | null = null;
  private samples: ReturnType<typeof setInterval> | null = null;
  private sampleCount = 0;
  private maximumRss = 0;
  private readonly stages: Record<string, number> = {};
  private readonly started: number;
  private panelStarted: number | null = null;
  private selected = false;
  private background = false;
  // Time with no visible ready panel after the first panel opened. Discovery continuations and polling wait for one.
  private hiddenSince: number | null = null;
  private hiddenCount = 0;
  private hiddenMs = 0;
  // Hidden time from `catalogReady` to `railPaintArrived`. A hidden page runs no animation frames, so it delays that paint.
  private hiddenAtCatalog: number | null = null;
  private hiddenCatalogToPaintMs: number | null = null;

  constructor(
    private readonly directory: string,
    private readonly details: () => DiagnosticsRecord,
    private readonly now: () => number = () => performance.now(),
    activationAt = performance.now(),
    // Receives each stage that the history holds for the first time, with its time.
    private readonly held: (name: string, at: number) => void = () => {},
  ) {
    this.started = activationAt;
    this.stage('activation', this.started);
  }

  visibility(visible: boolean, at = this.now()): void {
    if (this.background || this.panelStarted === null) return;
    if (!visible && this.hiddenSince === null) {
      this.hiddenSince = at;
      this.hiddenCount++;
    } else if (visible && this.hiddenSince !== null) {
      this.hiddenMs += at - this.hiddenSince;
      this.hiddenSince = null;
    }
  }

  get catalogToPaintMs(): number | null {
    return this.hiddenCatalogToPaintMs;
  }

  stage(name: string, at = this.now()): void {
    if (this.disposed) return;
    if (this.background) {
      // A cold pass can outlast the first draw, so its stages reach a later record.
      if ((name === 'coldPassEnumerated' || name === 'coldPassPrimed') && this.stages[name] === undefined) {
        this.stages[name] = at;
        this.held(name, at);
        if (name === 'coldPassPrimed') this.write('cold-pass-complete');
      }
      // A tab that the editor restores after another panel completed, and a sweep that returns after completion, also
      // reach a later record.
      if ((name === 'panelRevived' || name === 'sweepEnded') && this.stages[name] === undefined) {
        this.stages[name] = at;
        this.held(name, at);
        this.write(name === 'panelRevived' ? 'panel-revived' : 'sweep-ended');
      }
      return;
    }
    if (this.stages[name] === undefined) {
      this.stages[name] = at;
      this.held(name, at);
    }
    if (name === 'catalogReady') this.hiddenAtCatalog ??= this.hiddenTotalMs(at);
    if (name === 'railPaintArrived' && this.hiddenAtCatalog !== null)
      this.hiddenCatalogToPaintMs ??= this.hiddenTotalMs(at) - this.hiddenAtCatalog;
    if (name === 'panelOpened' && this.panelStarted === null) {
      this.panelStarted = at;
      this.sample();
      this.samples = setInterval(() => {
        this.sample();
        if (this.sampleCount >= 60 && this.samples) {
          clearInterval(this.samples);
          this.samples = null;
        }
      }, 1000);
      this.samples.unref();
      this.deadline = setTimeout(() => this.write('pending-deadline'), 30_000);
      this.deadline.unref();
      this.write('opened');
    }
    if (name === 'firstCard' && !this.selected) {
      this.selected = true;
      if (this.deadline) clearTimeout(this.deadline);
      this.deadline = null;
      this.write('selected-text');
    }
    if (name === 'completeRender' && !this.background) {
      this.background = true;
      if (this.deadline) clearTimeout(this.deadline);
      this.deadline = null;
      this.write('background-complete');
      this.stopSamples();
    }
  }

  // Records that wait for the writer still reach the file. A stage after this writes nothing.
  dispose(): void {
    if (this.panelStarted !== null && !this.background) this.write('closed-pending');
    this.disposed = true;
    this.stopSamples();
    if (this.deadline) clearTimeout(this.deadline);
    this.deadline = null;
  }

  private hiddenTotalMs(at: number): number {
    return this.hiddenMs + (this.hiddenSince === null ? 0 : at - this.hiddenSince);
  }

  private stopSamples(): void {
    if (this.samples) clearInterval(this.samples);
    this.samples = null;
  }

  private sample(): void {
    this.sampleCount++;
    this.maximumRss = Math.max(this.maximumRss, process.memoryUsage().rss);
  }

  private write(outcome: string): void {
    if (this.stopped) return;
    this.sample();
    const at = this.now();
    let line: string;
    try {
      line =
        JSON.stringify({
          at: new Date().toISOString(),
          pid: process.pid,
          hostTimeOrigin: performance.timeOrigin,
          outcome,
          hostElapsedMs: at,
          activationElapsedMs: at - this.started,
          panelElapsedMs: this.panelStarted === null ? null : at - this.panelStarted,
          selectedTextElapsedMs:
            this.panelStarted === null || this.stages.firstCard === undefined
              ? null
              : this.stages.firstCard - this.panelStarted,
          stages: { ...this.stages },
          hidden: {
            count: this.hiddenCount,
            ms: this.hiddenTotalMs(at),
            catalogToPaintMs: this.hiddenCatalogToPaintMs,
          },
          memory: {
            scope: 'extension-host process including all extensions and worker threads',
            currentHeapScope: 'extension-host thread',
            samples: this.sampleCount,
            observedMaximumRssBytes: this.maximumRss,
            current: process.memoryUsage(),
            processLifetimeMaximumRssBytes: process.resourceUsage().maxRSS * 1024,
          },
          ...this.details(),
        }) + '\n';
    } catch {
      return;
    }
    const record = { line, kept: outcome === 'panel-revived' || outcome === 'sweep-ended' };
    const last = this.pending.at(-1);
    if (!record.kept && last && !last.kept) this.pending[this.pending.length - 1] = record;
    else this.pending.push(record);
    if (!this.writing) this.flushed = this.flush();
  }

  // Resolves when the writer has appended every record that waits for it, or has stopped.
  written(): Promise<void> {
    return this.flushed;
  }

  private async flush(): Promise<void> {
    this.writing = true;
    try {
      await fs.promises.mkdir(this.directory, { recursive: true });
      const names = (await fs.promises.readdir(this.directory)).filter((name) => LOG_FILE_NAME.test(name)).sort();
      await Promise.all(
        names
          .slice(0, Math.max(0, names.length - DIAGNOSTICS_LOG_KEPT_FILES))
          .map((name) => fs.promises.unlink(path.join(this.directory, name)).catch(() => undefined)),
      );
      const target = path.join(this.directory, diagnosticsLogFileName(Math.round(performance.timeOrigin), process.pid));
      for (let next = this.pending.shift(); next; next = this.pending.shift())
        await fs.promises.appendFile(target, next.line, 'utf8');
    } catch {
      this.stopped = true;
      this.pending.length = 0;
    } finally {
      this.writing = false;
    }
  }
}

// Startup milestone limits for warning messages. Only the first card has a threshold.
export const STARTUP_THRESHOLDS_MS: Partial<Record<StartupMilestone, number>> = {
  firstCard: 30_000,
};

const MILESTONE_WORDS: Record<StartupMilestone, string> = {
  shellReady: 'open its panel',
  catalogReady: 'list the sessions',
  railReady: 'draw the rail',
  firstCard: 'draw its first card',
  completeRender: 'finish its first draw',
};

export interface StartupThresholdBreach {
  milestone: StartupMilestone;
  elapsedMs: number;
  thresholdMs: number;
  // What the "Arc" output channel shows the reader.
  notice: string;
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(1).replace(/\.0$/, '');
}

// Ends startup measurement when the panel reports its complete render.
const FIRST_DRAW_DONE: StartupMilestone = 'completeRender';

// Reports each startup threshold breach once before the first complete render.
// A card that arrives after an empty workspace finishes rendering does not count as slow startup.
export class StartupThresholdWatch {
  private readonly reported = new Set<StartupMilestone>();
  private firstDrawDone = false;

  check(milestone: StartupMilestone, elapsedMs: number): StartupThresholdBreach | null {
    const afterFirstDraw = this.firstDrawDone;
    if (milestone === FIRST_DRAW_DONE) {
      this.firstDrawDone = true;
    }
    if (afterFirstDraw) {
      return null;
    }
    const thresholdMs = STARTUP_THRESHOLDS_MS[milestone];
    if (thresholdMs === undefined || !Number.isFinite(elapsedMs) || elapsedMs <= thresholdMs) {
      return null;
    }
    if (this.reported.has(milestone)) {
      return null;
    }
    this.reported.add(milestone);
    return {
      milestone,
      elapsedMs,
      thresholdMs,
      notice:
        `Arc took ${seconds(elapsedMs)} seconds to ${MILESTONE_WORDS[milestone]}. ` +
        `The expected time is under ${seconds(thresholdMs)} seconds.`,
    };
  }
}
