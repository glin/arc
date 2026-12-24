// Generate a measurement fixture of fake sessions for measure.ts and compare.ts.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as zlib from 'node:zlib';
import {
  claudeRecords,
  randomFrom,
  rolloutRecords,
  rolloutRequestTurn,
  rolloutTurn,
  sessionId,
  dispatchStartup,
  reserveDispatchReceipt,
  writeDispatchReceipt,
  type BudgetSource,
} from '../../src/budgetworkspace.ts';
import { CODEX_OPENING_BYTES, CODEX_USAGE_ASSOCIATION_LIMIT } from '../../src/codex.ts';
import { compressedRolloutsReadable, createZstdDecoder, zstdFrames } from '../../src/compressedrollouts.ts';
import { DispatchReceipts, type StandaloneStartup } from '../../src/dispatchreceipts.ts';
import { comparableKeyPath, folderKeys, relatesToScope, repositoryScopeKeys } from '../../src/repositorykey.ts';
import { projectSlug } from '../../src/transcript.ts';
import {
  CODEX_ZSTD_LEVEL,
  DISPATCH_SKIPPED,
  escapeRegExp,
  filesUnder,
  lineRewriter,
  pathSpellings,
  rebindDispatch,
  selectSession,
  writeAll,
  zstdCodec,
} from './freeze.ts';

export const DEFAULT_SEED = 20261129;
export const DEFAULT_CLOCK = '2026-11-01T12:00:00Z';
export const DEFAULT_SHAPE = path.join(__dirname, 'shape-ci.json');

// Sizes in bytes and ages in days. A value is drawn between the points on a log scale: an eighth of the median, the
// median, the 90th percentile and the largest value.
export interface Quantiles {
  p50: number;
  p90: number;
  max: number;
}

export interface FixtureShape {
  claudeParents: number;
  childrenPerParent: number;
  codexWorkspace: number;
  // Workspace rollouts in the day folder of the clock. A running one has a last turn with no end.
  codexToday: number;
  codexRunning: number;
  codexOther: number;
  otherFolders: number;
  compressedWorkspace: number;
  compressedOther: number;
  compressedUndecodable: number;
  compressedTruncated: number;
  receiptsCodex: number;
  receiptsClaude: number;
  // Dispatch launches of repositories other than the workspace, spread over that many repositories.
  foreignLaunches: number;
  foreignRepositories: number;
  unlinkedLaunches?: number;
  foreignMainLaunches?: number;
  hostedLaunches?: number;
  launchCodexPercent?: number;
  launchAgeDays?: Quantiles;
  launchRecords?: Partial<Record<LaunchRecord, number>>;
  collisions: number;
  largeTranscripts: number;
  largeBytes: number;
  selectedBytes: number;
  // Day folders before the clock day that hold workspace rollouts.
  dayFolders: number;
  claudeBytes: Quantiles;
  childBytes: Quantiles;
  codexBytes: Quantiles;
  // Decoded bytes of a compressed rollout.
  compressedBytes: Quantiles;
  ageDays: Quantiles;
  // Model requests in the one turn of each compressed workspace rollout, which then holds no filler. Absent or 0 keeps
  // the filler turns.
  compressedRequests?: number;
  // Model requests in the last turn of each Claude parent and child, before its closing reply. Absent reads as 0.
  claudeRequests?: number;
  // Decoded bytes of a compressed rollout of another folder. Absent takes `compressedBytes`.
  compressedOtherBytes?: Quantiles;
}

const COUNTS = [
  'claudeParents',
  'codexWorkspace',
  'codexToday',
  'codexRunning',
  'codexOther',
  'otherFolders',
  'compressedWorkspace',
  'compressedOther',
  'compressedUndecodable',
  'compressedTruncated',
  'receiptsCodex',
  'receiptsClaude',
  'foreignLaunches',
  'foreignRepositories',
  'collisions',
  'largeTranscripts',
  'largeBytes',
  'selectedBytes',
  'dayFolders',
] as const;
const QUANTILES = ['claudeBytes', 'childBytes', 'codexBytes', 'compressedBytes', 'ageDays'] as const;
// Shape values that a shape file can leave out and that the checked shape then leaves out too, so the manifest of a shape
// without them keeps its bytes.
const DISPATCH_SHAPE_KEYS = [
  'unlinkedLaunches',
  'foreignMainLaunches',
  'hostedLaunches',
  'launchCodexPercent',
  'launchAgeDays',
  'launchRecords',
] as const;
const ABSENT_COUNTS = [
  'compressedRequests',
  'claudeRequests',
  'unlinkedLaunches',
  'foreignMainLaunches',
  'hostedLaunches',
] as const;
const ABSENT_QUANTILES = ['compressedOtherBytes', 'launchAgeDays'] as const;
const QUANTILE_KEYS: readonly string[] = [...QUANTILES, ...ABSENT_QUANTILES];
const SHAPE_KEYS: readonly string[] = [
  ...COUNTS,
  'childrenPerParent',
  ...QUANTILES,
  ...ABSENT_COUNTS,
  ...ABSENT_QUANTILES,
  'launchCodexPercent',
  'launchRecords',
];

const LAUNCH_RECORDS = [
  'accepted',
  'source-candidate',
  'startup',
  'source-baseline',
  'source-baseline-witness',
  'background',
  'startup-refused',
] as const;
type LaunchRecord = (typeof LAUNCH_RECORDS)[number];

function launchCounts(shape: FixtureShape) {
  const linked = shape.receiptsCodex + shape.receiptsClaude;
  const unlinked = shape.unlinkedLaunches ?? 0;
  const hosted = shape.hostedLaunches ?? 0;
  const standalone = linked + unlinked + shape.foreignLaunches;
  const total = standalone + hosted;
  const codex =
    shape.launchCodexPercent === undefined
      ? shape.receiptsCodex + shape.foreignLaunches + (shape.compressedWorkspace > 0 ? unlinked : 0)
      : Math.round((standalone * shape.launchCodexPercent) / 100);
  return { linked, unlinked, hosted, standalone, total, codex };
}

function recordCount(shape: FixtureShape, kind: LaunchRecord, total: number): number {
  return Math.round((total * (shape.launchRecords?.[kind] ?? 0)) / 100);
}

function checkPercent(value: unknown, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)
    throw new Error(`The shape value ${name} takes a percentage from 0 to 100.`);
}

function checkLaunchShape(shape: FixtureShape): void {
  if (shape.foreignMainLaunches !== undefined) {
    if (shape.foreignMainLaunches > shape.foreignLaunches)
      throw new Error('The shape value foreignMainLaunches cannot exceed foreignLaunches.');
    const rest = shape.foreignLaunches - shape.foreignMainLaunches;
    const repositories = Math.max(0, shape.foreignRepositories - 1);
    if (
      (shape.foreignRepositories > 0 && shape.foreignMainLaunches === 0) ||
      rest < repositories ||
      (rest > 0 && repositories === 0)
    )
      throw new Error('The split in foreignMainLaunches must give each foreign repository at least one launch.');
  }
  if (shape.launchCodexPercent !== undefined) checkPercent(shape.launchCodexPercent, 'launchCodexPercent');
  const { linked, unlinked, hosted, standalone, total, codex } = launchCounts(shape);
  if (!Number.isSafeInteger(total)) throw new Error('The total number of launches must be a safe integer.');
  if (codex < shape.receiptsCodex || standalone - codex < shape.receiptsClaude)
    throw new Error('The shape value launchCodexPercent must leave enough launches for each linked provider.');
  if (unlinked && !shape.compressedWorkspace && codex > shape.receiptsCodex + shape.foreignLaunches)
    throw new Error('Unlinked Codex launches need a compressed workspace rollout.');
  const shares = shape.launchRecords;
  if (shares === undefined) return;
  if (!shares || typeof shares !== 'object' || Array.isArray(shares))
    throw new Error('The shape value launchRecords takes an object of record percentages.');
  for (const [kind, share] of Object.entries(shares)) {
    if (!LAUNCH_RECORDS.some((name) => name === kind)) throw new Error(`Unknown launch record kind ${kind}.`);
    checkPercent(share, `launchRecords.${kind}`);
  }
  const count = (kind: LaunchRecord) => recordCount(shape, kind, total);
  if (count('source-baseline-witness') !== count('source-baseline'))
    throw new Error('The source-baseline and source-baseline-witness shares must give the same count.');
  if (count('accepted') < linked + hosted || count('startup') < linked)
    throw new Error('Linked launches need accepted and startup records. Hosted launches need accepted records.');
  const capacities: Array<[LaunchRecord, number]> = [
    ['source-candidate', standalone],
    ['source-baseline', standalone],
    ['background', standalone - codex],
    ['startup-refused', standalone - linked],
    ['startup', standalone - count('startup-refused')],
  ];
  for (const [kind, available] of capacities)
    if (count(kind) > available)
      throw new Error(`The launchRecords share for ${kind} needs more than the ${available} eligible launches.`);
}

// Shape values that a shape file can leave out, with the value that a missing one takes.
const OPTIONAL_COUNTS = { foreignLaunches: 0, foreignRepositories: 0 } as const;

export function checkShape(given: Record<string, unknown>): FixtureShape {
  const raw: Record<string, unknown> = { ...OPTIONAL_COUNTS };
  for (const [key, value] of Object.entries(given)) if (value !== undefined) raw[key] = value;
  const unknown = Object.keys(raw).filter((key) => !SHAPE_KEYS.includes(key));
  if (unknown.length) throw new Error(`The shape names unknown values: ${unknown.join(', ')}.`);
  for (const key of [...COUNTS, ...ABSENT_COUNTS.filter((name) => raw[name] !== undefined)]) {
    const value = raw[key];
    if (!Number.isSafeInteger(value) || (value as number) < 0)
      throw new Error(`The shape value ${key} takes a whole number of at least 0.`);
  }
  const ratio = raw.childrenPerParent;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0)
    throw new Error('The shape value childrenPerParent takes a number of at least 0.');
  for (const key of [...QUANTILES, ...ABSENT_QUANTILES.filter((name) => raw[name] !== undefined)]) {
    const value = raw[key] as Partial<Quantiles> | undefined;
    const points = [value?.p50, value?.p90, value?.max];
    if (
      !value ||
      Object.keys(value).some((name) => !['p50', 'p90', 'max'].includes(name)) ||
      points.some((point) => typeof point !== 'number' || !Number.isFinite(point) || point <= 0) ||
      value.p50! > value.p90! ||
      value.p90! > value.max!
    )
      throw new Error(`The shape value ${key} takes p50, p90 and max, each above 0 and in rising order.`);
  }
  const shape = raw as unknown as FixtureShape;
  if (shape.claudeParents < 1) throw new Error('The shape needs a Claude parent session to select.');
  if (shape.otherFolders < 1 && shape.codexOther + shape.compressedOther > 0)
    throw new Error('Rollouts of other folders need at least one other folder.');
  if (shape.receiptsCodex > shape.codexWorkspace)
    throw new Error('Each Codex receipt targets its own workspace rollout.');
  if (shape.receiptsClaude + shape.largeTranscripts > shape.claudeParents - 1)
    throw new Error('Large transcripts and Claude receipt targets each take a parent other than the selected one.');
  if (shape.collisions > shape.claudeParents) throw new Error('Each collision shares the id of its own Claude parent.');
  if (shape.dayFolders < 1) throw new Error('The shape needs at least one day folder.');
  if (shape.foreignLaunches > 0 && shape.foreignRepositories < 1)
    throw new Error('Launches of other repositories need at least one repository.');
  if (shape.foreignRepositories > shape.foreignLaunches)
    throw new Error('Each repository of the other launches needs at least one launch.');
  if ((shape.compressedRequests ?? 0) > CODEX_USAGE_ASSOCIATION_LIMIT)
    throw new Error(
      `The shape value compressedRequests takes at most ${CODEX_USAGE_ASSOCIATION_LIMIT}, the request events that one Codex entry keeps.`,
    );
  checkLaunchShape(shape);
  return shape;
}

// The shape file, then one flag for each value. A flag takes the kebab-case name of its value, and a quantile flag
// takes `p50,p90,max`. The launch record flag takes a JSON object.
export function readShape(args: string[]): FixtureShape {
  const value = (flag: string) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const file = value('--shape') ?? DEFAULT_SHAPE;
  const shape = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  for (const key of SHAPE_KEYS) {
    const text = value(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`);
    if (text === undefined) continue;
    if (QUANTILE_KEYS.includes(key)) {
      const [p50, p90, max] = text.split(',').map(Number);
      shape[key] = { p50, p90, max };
    } else if (key === 'launchRecords') {
      try {
        shape[key] = JSON.parse(text);
      } catch {
        throw new Error('--launch-records takes a JSON object of record percentages.');
      }
    } else shape[key] = Number(text);
  }
  return checkShape(shape);
}

export type FileKind =
  | 'claude-parent'
  | 'claude-child'
  | 'codex-workspace'
  | 'codex-today'
  | 'codex-running'
  | 'codex-collision'
  | 'codex-other'
  | 'compressed-workspace'
  | 'compressed-other'
  | 'compressed-undecodable'
  | 'compressed-truncated'
  | 'foreign-target';

export interface PlannedFile extends BudgetSource {
  kind: FileKind;
  // Forward slashes, from the fixture root.
  relative: string;
  // Whole seconds.
  at: number;
  fillerBytes: number;
  // Turns of the transcript. The last one ends 30 seconds before `at`.
  turns: number;
  children: string[];
  prompt: string;
  // A dispatch receipt names this rollout as its target.
  dispatched: boolean;
}

// A repository beside the workspace: its main checkout and the folders of its three linked worktrees.
export interface FixtureRepository {
  main: string;
  worktrees: string[];
}

// A dispatch launch whose working folder lies in another repository. The requester has no transcript, so the catalog
// never holds it. `repository` is the main checkout, and `gone` marks a launch folder that the generator removes.
export interface ForeignLaunch {
  requester: BudgetSource;
  target: PlannedFile;
  repository: string;
  gone: boolean;
}

interface PlannedLaunch {
  requester: BudgetSource;
  target: BudgetSource;
  transport: 'standalone' | 'hosted';
  reservedAt: number;
  records: Set<LaunchRecord>;
}

export interface FixturePlan {
  root: string;
  workspace: string;
  projects: string;
  codex: string;
  store: string;
  files: PlannedFile[];
  selected: PlannedFile;
  dispatches: Array<{ requester: PlannedFile; target: PlannedFile }>;
  repositories: FixtureRepository[];
  foreign: ForeignLaunch[];
  launches?: PlannedLaunch[];
}

const DAY_SECONDS = 86_400;
// A selected session written this long before the clock counts as settled for selectSession.
const SELECTED_AGE_SECONDS = 15 * 60;
const MINIMUM_AGE_SECONDS = 20 * 60;
// A turn holds at most this much filler text. The panel finds turns from the end of a transcript, so one turn larger
// than its read window lists no turn at all.
const TURN_BYTES = 256 * 1024;
const TURN_SECONDS = 30;
const turnsOf = (bytes: number) => Math.max(1, Math.ceil(bytes / TURN_BYTES));

function shuffle<T>(values: T[], random: () => number): T[] {
  for (let index = values.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [values[index], values[swap]] = [values[swap], values[index]];
  }
  return values;
}

function planLaunchRecords(shape: FixtureShape, launches: PlannedLaunch[], random: () => number): void {
  const { linked, total } = launchCounts(shape);
  const standalone = launches.filter(({ transport }) => transport === 'standalone');
  const add = (kind: LaunchRecord, eligible: PlannedLaunch[], required: PlannedLaunch[] = []) => {
    for (const launch of required) launch.records.add(kind);
    const remaining = recordCount(shape, kind, total) - required.length;
    for (const launch of shuffle(
      eligible.filter(({ records }) => !records.has(kind)),
      random,
    ).slice(0, remaining))
      launch.records.add(kind);
  };
  if (!shape.launchRecords) {
    for (const launch of launches) launch.records.add('accepted');
    for (const launch of standalone) launch.records.add('startup');
    return;
  }
  const linkedLaunches = standalone.slice(0, linked);
  add('accepted', launches, [...linkedLaunches, ...launches.slice(standalone.length)]);
  add('source-candidate', standalone);
  add('startup-refused', standalone.slice(linked));
  add(
    'startup',
    standalone.filter(({ records }) => !records.has('startup-refused')),
    linkedLaunches,
  );
  add('source-baseline', standalone);
  for (const { records } of standalone) if (records.has('source-baseline')) records.add('source-baseline-witness');
  add(
    'background',
    standalone.filter(({ target }) => target.agent === 'claude'),
  );
}

function draw(random: () => number, quantiles: Quantiles): number {
  const points: Array<[number, number]> = [
    [0, quantiles.p50 / 8],
    [0.5, quantiles.p50],
    [0.9, quantiles.p90],
    [1, quantiles.max],
  ];
  const u = random();
  const upper = points.findIndex(([at]) => at > u);
  const [a, low] = points[upper - 1];
  const [b, high] = points[upper];
  return Math.exp(Math.log(low) + ((u - a) / (b - a)) * (Math.log(high) - Math.log(low)));
}

function rolloutName(at: number, id: string): string[] {
  const stamp = new Date(at * 1000).toISOString();
  return [
    stamp.slice(0, 4),
    stamp.slice(5, 7),
    stamp.slice(8, 10),
    `rollout-${stamp.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`,
  ];
}

// Lay out every transcript of the fixture under `root` with the path rules of `paths`. The plan touches no disk.
export function planFixture(
  root: string,
  shape: FixtureShape,
  seed: number,
  clock: number,
  paths: path.PlatformPath = path,
): FixturePlan {
  const random = randomFrom(seed);
  const used = new Set<number>();
  // Each file takes its own whole second, so no order depends on how a directory lists equal times.
  const claim = (seconds: number) => {
    let at = Math.floor(seconds);
    while (used.has(at)) at--;
    used.add(at);
    return at;
  };
  const now = Math.floor(clock / 1000);
  const workspace = paths.join(root, 'workspace');
  const projects = paths.join(root, 'projects');
  const codex = paths.join(root, 'codex');
  const store = paths.join(root, 'store');
  const project = paths.join(projects, projectSlug(workspace));
  const relative = (file: string) => paths.relative(root, file).split(paths.sep).join('/');
  const files: PlannedFile[] = [];
  const add = (entry: Omit<PlannedFile, 'relative'>) => {
    const planned = { ...entry, relative: relative(entry.file) };
    files.push(planned);
    return planned;
  };

  const parents: PlannedFile[] = [];
  for (let index = 0; index < shape.claudeParents; index++) {
    const id = sessionId(1, index);
    const age =
      index === 0 ? SELECTED_AGE_SECONDS : Math.max(MINIMUM_AGE_SECONDS, draw(random, shape.ageDays) * DAY_SECONDS);
    const large = index > 0 && index <= shape.largeTranscripts;
    const bytes = index === 0 ? shape.selectedBytes : large ? shape.largeBytes : draw(random, shape.claudeBytes);
    parents.push(
      add({
        kind: 'claude-parent',
        agent: 'claude',
        sessionId: id,
        file: paths.join(project, `${id}.jsonl`),
        cwd: workspace,
        at: claim(now - age),
        fillerBytes: Math.round(bytes),
        turns: turnsOf(bytes),
        children: [],
        prompt: `Parent task ${index}.`,
        dispatched: false,
      }),
    );
  }
  // The children go to parents the seed picks, so some parents hold several and most hold none.
  const childCount = Math.round(shape.claudeParents * shape.childrenPerParent);
  for (let child = 0; child < childCount; child++) {
    const parent = parents[Math.floor(random() * parents.length)];
    const id = `child${child.toString(16).padStart(4, '0')}`;
    const bytes = Math.round(draw(random, shape.childBytes));
    parent.children.push(id);
    add({
      kind: 'claude-child',
      agent: 'claude',
      sessionId: id,
      file: paths.join(project, parent.sessionId, 'subagents', `agent-${id}.jsonl`),
      cwd: workspace,
      at: claim(parent.at + 5 + parent.children.length),
      fillerBytes: bytes,
      turns: turnsOf(bytes),
      children: [],
      prompt: `Child task ${child}.`,
      dispatched: false,
    });
  }

  const folders = Array.from({ length: shape.otherFolders }, (_, index) =>
    paths.join(root, 'elsewhere', `folder-${index}`),
  );
  const today = Math.floor(now / DAY_SECONDS) * DAY_SECONDS;
  let workspaceRollouts = 0;
  // Workspace rollouts fill the day folders first, so each day folder holds one. Every other rollout takes a day that
  // its age picks among them.
  const rollout = (
    kind: FileKind,
    id: string,
    cwd: string,
    quantiles: Quantiles | null,
    compressed: boolean,
    base = codex,
    agent: BudgetSource['agent'] = 'codex',
  ) => {
    const inWorkspace = cwd === workspace;
    const day =
      inWorkspace && workspaceRollouts < shape.dayFolders
        ? workspaceRollouts
        : Math.min(shape.dayFolders - 1, Math.floor(draw(random, shape.ageDays)));
    if (inWorkspace) workspaceRollouts++;
    const bytes = quantiles ? Math.round(draw(random, quantiles)) : 0;
    const turns = turnsOf(bytes);
    // The rollout starts and ends inside its day, so its name and its folder name the same day.
    const span = turns * TURN_SECONDS;
    const room = Math.max(1, DAY_SECONDS - 1200 - span);
    const at = claim(today - (day + 1) * DAY_SECONDS + 600 + span + Math.floor(random() * room));
    const name = rolloutName(at - span, id);
    return add({
      kind,
      agent,
      sessionId: id,
      file:
        agent === 'claude'
          ? paths.join(base, `${id}.jsonl`)
          : paths.join(base, ...name.slice(0, 3), compressed ? `${name[3]}.zst` : name[3]),
      cwd,
      at,
      fillerBytes: bytes,
      turns,
      children: [],
      prompt: '',
      dispatched: false,
    });
  };
  // A rollout of the clock day starts after its midnight and ends at least ten minutes before the clock. A running one
  // writes its last record two minutes before the clock.
  const clockDay = (kind: FileKind, id: string) => {
    const bytes = Math.round(draw(random, shape.codexBytes));
    const turns = turnsOf(bytes);
    const span = turns * TURN_SECONDS;
    const room = now - today - 1200 - span;
    if (room < 1)
      throw new Error(
        `The clock falls ${Math.floor((now - today) / 60)} minutes into its UTC day. A rollout of the clock day that spans ${span} s needs at least ${Math.ceil((1201 + span) / 60)} minutes.`,
      );
    const at = claim(kind === 'codex-running' ? now - 120 : today + 600 + span + Math.floor(random() * room));
    const name = rolloutName(at - span, id);
    add({
      kind,
      agent: 'codex',
      sessionId: id,
      file: paths.join(codex, ...name),
      cwd: workspace,
      at,
      fillerBytes: bytes,
      turns,
      children: [],
      prompt: '',
      dispatched: false,
    });
  };
  for (let index = 0; index < shape.codexToday; index++) clockDay('codex-today', sessionId(10, index));
  for (let index = 0; index < shape.codexRunning; index++) clockDay('codex-running', sessionId(11, index));
  const codexTargets: PlannedFile[] = [];
  for (let index = 0; index < shape.codexWorkspace; index++)
    codexTargets.push(rollout('codex-workspace', sessionId(2, index), workspace, shape.codexBytes, false));
  for (let index = 0; index < shape.collisions; index++)
    rollout('codex-collision', parents[index].sessionId, workspace, shape.codexBytes, false);
  for (let index = 0; index < shape.compressedWorkspace; index++)
    rollout('compressed-workspace', sessionId(4, index), workspace, shape.compressedBytes, true);
  for (let index = 0; index < shape.compressedUndecodable; index++)
    rollout('compressed-undecodable', sessionId(6, index), workspace, shape.compressedBytes, true);
  for (let index = 0; index < shape.compressedTruncated; index++)
    rollout('compressed-truncated', sessionId(7, index), workspace, shape.compressedBytes, true);
  for (let index = 0; index < shape.codexOther; index++)
    rollout('codex-other', sessionId(3, index), folders[index % folders.length], null, false);
  for (let index = 0; index < shape.compressedOther; index++)
    rollout(
      'compressed-other',
      sessionId(5, index),
      folders[index % folders.length],
      shape.compressedOtherBytes ?? shape.compressedBytes,
      true,
    );

  const extended = DISPATCH_SHAPE_KEYS.some((key) => shape[key] !== undefined);
  const dispatchRandom = randomFrom(seed ^ 0x6a09e667);
  const { unlinked, hosted, codex: codexLaunches } = launchCounts(shape);
  const codexSlots = new Set(
    shuffle(
      Array.from(
        { length: shape.foreignLaunches + (shape.compressedWorkspace > 0 ? unlinked : 0) },
        (_, index) => index,
      ),
      dispatchRandom,
    ).slice(0, codexLaunches - shape.receiptsCodex),
  );
  // Foreign launches cycle through each repository's main checkout and linked worktrees. Their targets lie outside the
  // workspace sources. A named split fills the first repository before cycling through the others.
  const repositoryRoot = paths.join(root, 'repositories');
  const repositories: FixtureRepository[] = Array.from({ length: shape.foreignRepositories }, (_, index) => {
    const main = paths.join(repositoryRoot, `repo-${index}`);
    return { main, worktrees: [0, 1, 2].map((worktree) => paths.join(main, '.claude', 'worktrees', `w${worktree}`)) };
  });
  const foreign: ForeignLaunch[] = Array.from({ length: shape.foreignLaunches }, (_, index) => {
    const mainLaunches = shape.foreignMainLaunches;
    const afterMain = mainLaunches === undefined ? index : index - mainLaunches;
    const otherRepositories = mainLaunches === undefined ? repositories.length : repositories.length - 1;
    const repositoryIndex = afterMain < 0 ? 0 : (afterMain % otherRepositories) + (mainLaunches === undefined ? 0 : 1);
    const repository = repositories[repositoryIndex];
    const slot = (afterMain < 0 ? index : Math.floor(afterMain / otherRepositories)) % 4;
    const folder = slot === 0 ? repository.main : repository.worktrees[slot - 1];
    const target = rollout(
      'foreign-target',
      sessionId(13, index),
      folder,
      null,
      false,
      paths.join(repositoryRoot, 'sessions'),
      !extended || codexSlots.has(index) ? 'codex' : 'claude',
    );
    target.dispatched = true;
    const requester: BudgetSource = { agent: 'claude', sessionId: sessionId(12, index), file: '', cwd: folder };
    return { requester, target, repository: repository.main, gone: slot === 3 };
  });

  // Claude targets come from the oldest parents, and the requesters from the parents before them.
  const claudeTargets = parents.slice(parents.length - shape.receiptsClaude);
  const requesters = parents.slice(0, parents.length - shape.receiptsClaude);
  const dispatches = [...codexTargets.slice(0, shape.receiptsCodex), ...claudeTargets].map((target, index) => ({
    requester: requesters[index % requesters.length],
    target,
  }));
  for (const { target } of dispatches) target.dispatched = true;
  let launches: PlannedLaunch[] | undefined;
  if (extended) {
    const reserve = (
      requester: BudgetSource,
      target: BudgetSource,
      at: number,
      transport: PlannedLaunch['transport'] = 'standalone',
    ): PlannedLaunch => ({ requester, target, reservedAt: at, transport, records: new Set() });
    const unlinkedTime = (fallback: number) =>
      shape.launchAgeDays
        ? clock - Math.round(draw(dispatchRandom, shape.launchAgeDays) * DAY_SECONDS * 1000)
        : fallback;
    const compressed = files.filter(({ kind }) => kind === 'compressed-workspace');
    launches = [
      ...dispatches.map(({ requester, target }, index) =>
        reserve(requester, target, (requester.at - TURN_SECONDS) * 1000 + 1000 + index),
      ),
      ...foreign.map(({ requester, target }) => reserve(requester, target, unlinkedTime(target.at * 1000))),
    ];
    let compressedIndex = 0;
    for (let index = 0; index < unlinked; index++) {
      const claudeId = sessionId(14, index);
      const rollout = codexSlots.has(shape.foreignLaunches + index)
        ? compressed[compressedIndex++ % compressed.length]
        : undefined;
      if (rollout) rollout.dispatched = true;
      const target: BudgetSource = rollout
        ? { ...rollout, file: rollout.file.slice(0, -'.zst'.length) }
        : { agent: 'claude', sessionId: claudeId, file: paths.join(project, `${claudeId}.jsonl`), cwd: workspace };
      launches.push(reserve(requesters[index % requesters.length], target, unlinkedTime(clock - 1000 - index)));
    }
    for (let index = 0; index < hosted; index++) {
      const target: BudgetSource = { agent: 'codex', sessionId: sessionId(15, index), file: '', cwd: '' };
      launches.push(
        reserve(requesters[index % requesters.length], target, unlinkedTime(clock - 1000 - index), 'hosted'),
      );
    }
    planLaunchRecords(shape, launches, dispatchRandom);
    shuffle(launches, dispatchRandom);
  }
  files.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0));
  return {
    root,
    workspace,
    projects,
    codex,
    store,
    files,
    selected: parents[0],
    dispatches,
    repositories,
    foreign,
    launches,
  };
}

// Seeded word text that fills transcripts. Each file reads slices of it at offsets of its own seed.
const WORDS =
  'the cache reads each session file and keeps its opening so a later walk skips work that a change did not touch while the panel lists rows by their newest turn and the worker settles discovery before it posts'.split(
    ' ',
  );
const TEXT_BYTES = 4 * 1024 * 1024;
const FILLER_PIECE = 32 * 1024;

function fillerText(seed: number): string {
  const random = randomFrom(seed ^ 0x5eed5eed);
  const words: string[] = [];
  let length = 0;
  while (length < TEXT_BYTES) {
    const word = WORDS[Math.floor(random() * WORDS.length)];
    words.push(word);
    length += word.length + 1;
  }
  return words.join(' ');
}

function* fillerOf(text: string, bytes: number, random: () => number): Generator<string> {
  for (let left = bytes; left > 0; left -= FILLER_PIECE) {
    const length = Math.min(FILLER_PIECE, left);
    const start = Math.floor(random() * (text.length - length));
    yield text.slice(start, start + length);
  }
}

// The record of a later turn takes the session id with the turn number in its last group.
function turnId(id: string, turn: number): string {
  return `${id.slice(0, 24)}${turn.toString(16).padStart(12, '0')}`;
}

// The model requests of a generated transcript: in the one turn of a compressed workspace rollout, and in the last turn
// of a Claude transcript.
interface PlannedRequests {
  compressed: number;
  claude: number;
}

function* recordsOf(entry: PlannedFile, text: string, random: () => number, requests: PlannedRequests): Generator {
  const start = entry.at - entry.turns * TURN_SECONDS;
  // Dispatched rollouts keep the exec source that `codex exec` writes. Others name the interactive client.
  const meta = entry.dispatched ? {} : { source: 'cli' };
  if (entry.kind === 'codex-other' || (entry.kind === 'foreign-target' && entry.agent === 'codex')) {
    yield rolloutRecords(entry.sessionId, entry.cwd, start * 1000, true, [], meta).next().value;
    return;
  }
  // A compressed workspace rollout with requests holds its opening and one turn of requests, with no filler.
  if (entry.kind === 'compressed-workspace' && requests.compressed > 0) {
    yield rolloutRecords(entry.sessionId, entry.cwd, start * 1000, true, [], meta).next().value;
    yield* rolloutRequestTurn(entry.sessionId, start * 1000, requests.compressed);
    return;
  }
  for (let turn = 0; turn < entry.turns; turn++) {
    const at = (start + turn * TURN_SECONDS) * 1000;
    const filler = fillerOf(text, Math.min(TURN_BYTES, entry.fillerBytes - turn * TURN_BYTES), random);
    const last = turn === entry.turns - 1;
    const complete = !last || entry.kind !== 'codex-running';
    if (entry.agent === 'claude')
      yield* claudeRecords(
        turn ? turnId(entry.sessionId, turn) : entry.sessionId,
        entry.cwd,
        at,
        0,
        turn ? [] : entry.children,
        last ? entry.prompt : `${entry.prompt} Step ${turn + 1}.`,
        filler,
        entry.sessionId,
        last ? requests.claude : 0,
      );
    else if (turn) yield* rolloutTurn(turnId(entry.sessionId, turn), at, complete, filler);
    else yield* rolloutRecords(entry.sessionId, entry.cwd, at, complete, filler, meta);
  }
  // The unfinished turn of a running rollout ends in a tool call with no output, which the panel lists as a running
  // activity. The call is the last record, written at the modification time of the file.
  if (entry.kind === 'codex-running')
    yield {
      type: 'response_item',
      timestamp: new Date(entry.at * 1000).toISOString(),
      payload: {
        type: 'function_call',
        name: 'shell_command',
        arguments: JSON.stringify({ command: 'npm test' }),
        call_id: `call-${entry.sessionId}`,
      },
    };
}

// Serialize records to newline-ended lines in pieces of about a mebibyte.
function* linesOf(records: Iterable<unknown>): Generator<Buffer> {
  let pending: string[] = [];
  let length = 0;
  for (const record of records) {
    const line = JSON.stringify(record) + '\n';
    pending.push(line);
    length += line.length;
    if (length >= 1024 * 1024) {
      yield Buffer.from(pending.join(''), 'utf8');
      pending = [];
      length = 0;
    }
  }
  if (pending.length) yield Buffer.from(pending.join(''), 'utf8');
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

async function writePlanned(
  entry: PlannedFile,
  text: string,
  random: () => number,
  requests: PlannedRequests,
): Promise<void> {
  fs.mkdirSync(path.dirname(entry.file), { recursive: true });
  const lines = linesOf(recordsOf(entry, text, random, requests));
  if (entry.kind.startsWith('compressed-') && entry.kind !== 'compressed-undecodable') {
    const codec = zstdCodec();
    if (!codec) throw new Error('This Node.js has no zstd, so the generator cannot write compressed rollouts.');
    await pipeline(
      Readable.from(lines),
      codec.createZstdCompress({ params: { [codec.level]: CODEX_ZSTD_LEVEL } }),
      fs.createWriteStream(entry.file, { flags: 'wx' }),
    );
    // A truncated rollout ends inside the magic number of a second frame.
    if (entry.kind === 'compressed-truncated') fs.appendFileSync(entry.file, ZSTD_MAGIC);
  } else {
    // An undecodable rollout holds plain lines under the compressed name.
    const descriptor = fs.openSync(entry.file, 'wx');
    try {
      for (const chunk of lines) writeAll(descriptor, chunk);
    } finally {
      fs.closeSync(descriptor);
    }
  }
  fs.utimesSync(entry.file, entry.at, entry.at);
}

// Replace every spelling of the fixture root, and the project slug that it starts, with tokens. Each spelling also
// counts in its JSON-escaped form. A token replaces only a whole path: no name character stands before the root or after
// it, and the slug starts a path component. A name character is a Unicode letter or digit, `_`, `.` or `-`, and on macOS
// and Linux also a backslash, because there only `/` separates components. A path below the root takes forward slashes,
// so the text reads the same on every platform. Windows and macOS paths match in any case, and Linux paths in their own
// case.
export function rootNormalizer(root: string, platform: NodeJS.Platform = process.platform): (text: string) => string {
  const windows = platform === 'win32';
  const trimmed = root.replace(windows ? /[\\/]+$/ : /\/+$/, '');
  const spellings = [
    ...new Set(pathSpellings(trimmed).flatMap((spelling) => [spelling, JSON.stringify(spelling).slice(1, -1)])),
  ].sort((a, b) => b.length - a.length);
  const flags = platform === 'linux' ? 'gu' : 'giu';
  const nameClass = windows ? String.raw`\p{L}\p{N}_.` : String.raw`\p{L}\p{N}_.\\`;
  const name = `[${nameClass}-]`;
  const separator = windows ? String.raw`(?:\\\\|\\|/)` : '/';
  const below = new RegExp(
    `(?<!${name})(?:${spellings.map(escapeRegExp).join('|')})((?:${separator}${name}+)*)(?!${name})`,
    flags,
  );
  // The slug of the workspace continues with `-workspace`, so a hyphen after the slug ends it.
  const slug = new RegExp(
    `(?<=^|${windows ? String.raw`[\\/]` : '/'})${escapeRegExp(projectSlug(trimmed))}(?![${nameClass}])`,
    flags,
  );
  const forward = (tail: string) => (windows ? tail.replace(/\\\\|\\/g, '/') : tail);
  return (text) => text.replace(below, (_match, tail: string) => `<root>${forward(tail)}`).replace(slug, '<slug>');
}

// Receipt lengths and digests cover bytes that hold the root, so the identity reads them as derived values.
const DERIVED = /"(sha256|bytes)":("[0-9a-f]{64}"|[0-9]+)/g;

// One fixture identity for one seed, clock and shape, on every platform and under every spelling of the root. It
// digests each file's normalized relative path, its modification second and its normalized text. A compressed
// rollout gives its decoded text. A truncated one gives the text of its complete frames and a mark. A file under the compressed name without the zstd magic number gives its bytes.
export async function fixtureIdentity(root: string): Promise<string> {
  const normalize = rootNormalizer(root);
  const manifest = path.join(root, 'manifest.json');
  const entries = filesUnder(root)
    .filter((file) => file !== manifest)
    .map((file) => ({ file, name: normalize(path.relative(root, file).split(path.sep).join('/')) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const hash = createHash('sha256');
  for (const { file, name } of entries) {
    hash.update(`${name}\0${Math.floor(fs.statSync(file).mtimeMs / 1000)}\0`);
    const derived = name.startsWith('store/');
    const lines = lineRewriter((text) => {
      const moved = normalize(text);
      return derived ? moved.replace(DERIVED, '"$1":"<derived>"') : moved;
    });
    const take = (chunk: Buffer | null) => {
      if (chunk) hash.update(chunk);
    };
    const head = Buffer.alloc(4);
    const descriptor = fs.openSync(file, 'r');
    const read = fs.readSync(descriptor, head, 0, 4, 0);
    fs.closeSync(descriptor);
    const compressed = file.endsWith('.jsonl.zst') && read === 4 && head.equals(ZSTD_MAGIC);
    if (compressed && compressedRolloutsReadable()) {
      // A truncated rollout gives the decoded text of its complete frames and a fixed mark, so its identity does not
      // depend on how many bytes a decoder emits before it stops.
      const bytes = fs.readFileSync(file);
      const frames = zstdFrames();
      frames.push(bytes);
      const complete = frames.complete();
      const body = complete ? bytes : bytes.subarray(0, frames.end());
      if (body.length)
        await new Promise<void>((resolve, reject) => {
          const decoder = createZstdDecoder()!;
          decoder.on('data', (chunk: Buffer) => take(lines.push(chunk)));
          decoder.on('end', () => resolve());
          decoder.on('error', reject);
          decoder.end(body);
        });
      take(lines.flush());
      if (!complete) hash.update('\0truncated');
    } else {
      for await (const chunk of fs.createReadStream(file)) take(lines.push(chunk as Buffer));
      take(lines.flush());
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

export interface GenerateOptions {
  output: string;
  shape: FixtureShape;
  seed?: number;
  clock?: string;
}

export interface Generated {
  root: string;
  manifest: string;
  identity: string;
  files: number;
  bytes: number;
}

function sha256Of(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// The order in which the generator stamps the files under `root`: by their path below `root` with forward slashes, in
// code unit order. A native path sorts by its own separator, so the order would differ between Windows and the other
// platforms.
export function stampOrder(root: string, files: string[], paths: path.PlatformPath = path): string[] {
  const key = (file: string) => paths.relative(root, file).split(paths.sep).join('/');
  return files
    .map((file) => [key(file), file] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, file]) => file);
}

// Each repository holds a `.git` directory with a `HEAD` file. Each linked worktree holds a `.git` file that names its
// Git directory, and that directory names the main Git directory in `commondir` and the worktree in `gitdir`.
function writeRepositories(repositories: FixtureRepository[]): void {
  for (const { main, worktrees } of repositories) {
    const git = path.join(main, '.git');
    fs.mkdirSync(git, { recursive: true });
    fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
    for (const worktree of worktrees) {
      const linked = path.join(git, 'worktrees', path.basename(worktree));
      fs.mkdirSync(linked, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${linked}\n`);
      fs.writeFileSync(path.join(linked, 'commondir'), '../..\n');
      fs.writeFileSync(path.join(linked, 'gitdir'), `${path.join(worktree, '.git')}\n`);
    }
  }
}

// Check that each launch folder of another repository resolves the main checkout of its repository, and that no such
// launch relates to the scope of the workspace. Answer the count of distinct repository keys.
function checkForeignLaunches(plan: FixturePlan): number {
  const scope = repositoryScopeKeys([plan.workspace], process.platform);
  const keys = new Set<string>();
  for (const { target, repository } of plan.foreign) {
    const expected = comparableKeyPath(fs.realpathSync.native(repository), process.platform);
    const found = folderKeys(target.cwd, process.platform);
    if (found?.repository !== expected)
      throw new Error(
        `The launch folder ${target.cwd} resolves the repository ${found?.repository ?? 'nothing'}, not ${expected}.`,
      );
    if (relatesToScope([found.repository, found.folder, found.written], scope))
      throw new Error(`The launch folder ${target.cwd} relates to the workspace ${plan.workspace}.`);
    keys.add(found.repository);
  }
  return keys.size;
}

const STARTUP_READ_BYTES = 64 * 1024;
const zstd: {
  zstdDecompressSync?: (bytes: Buffer) => Buffer;
  constants: typeof zlib.constants;
} = zlib;

// The standalone writer in cli/src/standalone.ts reads 64 KiB blocks until it finds a newline or reaches 128 KiB.
// It hashes every byte it reads.
export function compressedStartupPrefix(decoded: Buffer): Buffer {
  const firstBlock = decoded.subarray(0, STARTUP_READ_BYTES);
  return firstBlock.includes(10) ? firstBlock : decoded.subarray(0, CODEX_OPENING_BYTES);
}

function writeLaunch(
  receipts: DispatchReceipts,
  launch: PlannedLaunch,
  index: number,
  roots: { projects: string; codex: string },
): number {
  const { requester, target, transport, records } = launch;
  const hosted = transport === 'hosted';
  const id = reserveDispatchReceipt(
    receipts,
    requester,
    index,
    roots,
    hosted ? undefined : target,
    records.has('background'),
  );
  if (hosted) {
    if (records.has('accepted'))
      receipts.bind(id, { provider: target.agent, sessionId: target.sessionId, submissionId: 1, nativeTurnId: null });
    return 0;
  }
  let startup: StandaloneStartup | null = null;
  if (records.has('startup') || records.has('source-candidate') || records.has('source-baseline')) {
    const plain = fs.existsSync(target.file);
    const compressed = `${target.file}.zst`;
    let prefix: Buffer | undefined;
    if (!plain && fs.existsSync(compressed)) {
      if (!zstd.zstdDecompressSync)
        throw new Error(`This Node.js has no zstd, so the generator cannot read ${compressed}.`);
      prefix = compressedStartupPrefix(zstd.zstdDecompressSync(fs.readFileSync(compressed)));
    }
    const evidence: StandaloneStartup = plain
      ? { ...dispatchStartup(target), identity: '0:0', directory: '0:0' }
      : {
          file: target.file,
          ancestor: path.dirname(target.file),
          cwd: target.cwd,
          identity: '0:0',
          directory: '0:0',
          bytes: prefix?.length ?? 1,
          sha256: prefix ? createHash('sha256').update(prefix).digest('hex') : '0'.repeat(64),
        };
    if (records.has('source-candidate')) receipts.sourceCandidate(id, evidence);
    if (records.has('source-baseline'))
      receipts.sourceBaseline(id, {
        root: target.agent === 'codex' ? roots.codex : roots.projects,
        ancestor: evidence.ancestor,
        cwd: evidence.cwd,
        directory: '0:0',
        state: 'unavailable',
      });
    if (records.has('startup')) startup = receipts.startup(id, evidence);
  }
  if (records.has('startup-refused')) receipts.startupRefused(id, true);
  if (records.has('background')) receipts.background(id, target.sessionId);
  if (records.has('accepted')) receipts.standaloneSession(id, target.sessionId);
  return startup?.bytes ?? 0;
}

// Write a fixture that measure.ts and compare.ts accept. The output directory must not exist.
export async function generateFixture(options: GenerateOptions): Promise<Generated> {
  const shape = checkShape(options.shape as unknown as Record<string, unknown>);
  const seed = options.seed ?? DEFAULT_SEED;
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('--seed takes a whole number of at least 0.');
  const clockText = options.clock ?? DEFAULT_CLOCK;
  const parsed = Date.parse(clockText);
  // A time without an offset reads as local time, so two machines would write two fixtures.
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(clockText) || !Number.isFinite(parsed))
    throw new Error(
      `--clock takes an ISO time that ends in Z or an offset, such as ${DEFAULT_CLOCK}, not ${clockText}.`,
    );
  const clock = Math.floor(parsed / 1000) * 1000;
  const compressed =
    shape.compressedWorkspace + shape.compressedOther + shape.compressedTruncated + shape.compressedUndecodable;
  if (compressed > 0 && !zstdCodec())
    throw new Error('This Node.js has no zstd, so the generator cannot write compressed rollouts.');
  const output = path.resolve(options.output);
  if (fs.existsSync(output)) throw new Error(`The fixture directory already exists: ${output}`);
  // A clock that the plan refuses stops the generator before it creates the directory.
  planFixture(output, shape, seed, clock);
  fs.mkdirSync(output, { recursive: true });
  // The real path keeps an 8.3 short name or a linked temporary directory out of the project slug.
  const root = fs.realpathSync.native(output);
  const plan = planFixture(root, shape, seed, clock);
  for (const directory of [plan.workspace, plan.codex, plan.store]) fs.mkdirSync(directory, { recursive: true });
  const text = fillerText(seed);
  const requests = { compressed: shape.compressedRequests ?? 0, claude: shape.claudeRequests ?? 0 };
  for (const [index, entry] of plan.files.entries())
    await writePlanned(entry, text, randomFrom((seed + (index + 1) * 0x9e3779b1) >>> 0), requests);

  // Seeded launch identifiers and a constant file identity keep the receipt bytes off the disk. The runner binds the
  // receipts to its own copies with rebindDispatch. Reservation times come from the plan, so the receipt bytes do not
  // depend on the time the generator runs. A linked launch reserves one second into the last planned turn of its
  // requester, plus one millisecond for each launch before it, so the card of that turn lists it.
  let nextLaunch = 0;
  let reservedAt = 0;
  const seededId = (kind: number, index: number) => {
    if (!plan.launches) return sessionId(kind, index);
    const id = sessionId((seed ^ kind) >>> 0, index % 0x10000);
    return (
      id.slice(0, -12) +
      Math.floor(index / 0x10000)
        .toString(16)
        .padStart(12, '0')
    );
  };
  const receipts = new DispatchReceipts(
    plan.store,
    process.platform,
    {},
    () => seededId(8, nextLaunch++),
    () => reservedAt,
  );
  const roots = { projects: plan.projects, codex: plan.codex };
  writeRepositories(plan.repositories);
  checkForeignLaunches(plan);
  let compressedLaunchCounts: { compressedLaunches: number; compressedLaunchBytes: number } | undefined;
  if (plan.launches) {
    const compressedTargets = new Set(
      plan.files.filter(({ kind }) => kind === 'compressed-workspace').map(({ file }) => file),
    );
    for (const [index, launch] of plan.launches.entries()) {
      reservedAt = launch.reservedAt;
      const bytes = writeLaunch(receipts, launch, index, roots);
      if (!compressedTargets.has(`${launch.target.file}.zst`)) continue;
      compressedLaunchCounts ??= { compressedLaunches: 0, compressedLaunchBytes: 0 };
      const { records } = launch;
      if (records.has('accepted') && records.has('startup') && !records.has('startup-refused')) {
        compressedLaunchCounts.compressedLaunches++;
        compressedLaunchCounts.compressedLaunchBytes += bytes;
      }
    }
  } else {
    for (const [index, dispatch] of plan.dispatches.entries()) {
      reservedAt = (dispatch.requester.at - TURN_SECONDS) * 1000 + 1000 + index;
      writeDispatchReceipt(receipts, dispatch, index, roots);
    }
    for (const [index, launch] of plan.foreign.entries()) {
      reservedAt = launch.target.at * 1000;
      writeDispatchReceipt(receipts, launch, plan.dispatches.length + index, roots);
    }
  }
  // The last worktree of each repository loses its folder. Its Git directory stays, and its launches keep the key of
  // the main checkout.
  for (const { worktrees } of plan.repositories) {
    fs.rmSync(path.join(worktrees[2], '.git'));
    fs.rmdirSync(worktrees[2]);
  }
  const foreignRepositories = checkForeignLaunches(plan);
  // Write locks and their release marks carry random names, and the freezer leaves them out too.
  for (const file of filesUnder(receipts.root)) if (DISPATCH_SKIPPED.test(path.basename(file))) fs.rmSync(file);
  // An accepting intent names the pending file it came from with a random name. The intent takes a seeded name and the
  // constant identity.
  let pending = 0;
  const intents = filesUnder(receipts.root).filter((name) => name.endsWith('.accepting.json'));
  if (plan.launches) rebindDispatch(receipts.root, undefined, () => ({ dev: '0', ino: '0' }));
  for (const file of intents) {
    const intent = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (typeof intent.name === 'string')
      intent.name = intent.name.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/, seededId(9, pending++));
    if (intent.identity) intent.identity = { dev: '0', ino: '0' };
    if (plan.launches) {
      const witness = file.replace(/(\.[a-z-]+)?\.accepting\.json$/, (_suffix, kind) => `${kind ?? '.accepted'}.json`);
      intent.sha256 = JSON.parse(fs.readFileSync(witness, 'utf8')).sha256;
    }
    fs.writeFileSync(file, JSON.stringify(intent));
  }
  if (!plan.launches) rebindDispatch(receipts.root, undefined, () => ({ dev: '0', ino: '0' }));
  const late = new Set(plan.files.map((entry) => entry.at));
  let second = Math.floor(clock / 1000) - 1;
  const stamp = (file: string) => {
    while (late.has(second)) second--;
    late.add(second);
    fs.utimesSync(file, second, second);
  };
  const storeFiles = stampOrder(plan.store, filesUnder(plan.store));
  for (const file of storeFiles) stamp(file);
  for (const { main } of plan.repositories) for (const file of stampOrder(main, filesUnder(main))) stamp(file);

  const state = path.join(root, 'state.json');
  fs.writeFileSync(state, JSON.stringify({ showing: plan.selected.sessionId }));
  stamp(state);
  const selected = selectSession(plan.projects, plan.workspace, clock);
  if (!selected || selected.session !== plan.selected.sessionId)
    throw new Error('The selected session has no newest turn with a prompt and a summary.');
  const identity = await fixtureIdentity(root);

  const kinds = (kind: FileKind) => plan.files.filter((entry) => entry.kind === kind);
  const nativeRelative = (file: string) => path.relative(root, file);
  const sizeOf = (file: string) => fs.statSync(file).size;
  const reduced = kinds('codex-other').map((entry) => ({
    file: nativeRelative(entry.file),
    bytes: sizeOf(entry.file),
    openingSha256: sha256Of(entry.file),
  }));
  const archives: Array<[FileKind, string]> = [
    ['compressed-workspace', 'copied'],
    ['compressed-other', 'copied'],
    ['compressed-undecodable', 'undecodable'],
    ['compressed-truncated', 'truncated'],
  ];
  const rollouts = plan.files
    .filter((entry) => entry.kind.startsWith('compressed-'))
    .map((entry) => {
      const sha256 = sha256Of(entry.file);
      const bytes = sizeOf(entry.file);
      const archive = archives.find(([kind]) => kind === entry.kind)![1];
      return { file: nativeRelative(entry.file), sha256, bytes, frozenBytes: bytes, frozenSha256: sha256, archive };
    });
  const all = filesUnder(root);
  const bytes = all.reduce((sum, file) => sum + sizeOf(file), 0);
  const dayFolders = new Set(
    plan.files
      .filter((entry) => entry.agent === 'codex' && entry.cwd === plan.workspace)
      .map((entry) => path.dirname(entry.relative)),
  ).size;
  const storeBytes = storeFiles.reduce((sum, file) => sum + sizeOf(file), 0);
  const manifest = path.join(root, 'manifest.json');
  fs.writeFileSync(
    manifest,
    JSON.stringify(
      {
        workspace: 'workspace',
        projects: 'projects',
        codex: 'codex',
        store: 'store',
        state: 'state.json',
        expectedSelection: { key: selected.key, prompt: selected.prompt, summary: selected.summary },
        frozen: {
          at: new Date(clock).toISOString(),
          files: all.length,
          bytes,
          frozenBytes: bytes,
          reducedBytes: reduced.reduce((sum, entry) => sum + entry.bytes, 0),
          reduced,
          compressed: {
            files: rollouts.length,
            bytes: rollouts.reduce((sum, entry) => sum + entry.bytes, 0),
            frozenBytes: rollouts.reduce((sum, entry) => sum + entry.bytes, 0),
            rewritten: 0,
            undecodable: kinds('compressed-undecodable').length,
            truncated: kinds('compressed-truncated').length,
            rollouts,
          },
          dispatch: {
            files: storeFiles.length,
            bytes: storeBytes,
            excluded: 0,
            prefixes: plan.launches?.length ?? plan.dispatches.length + plan.foreign.length,
          },
        },
        generated: {
          seed,
          clock: new Date(clock).toISOString(),
          shape,
          identity,
          zstd: process.versions.zstd ?? null,
          zstdLevel: CODEX_ZSTD_LEVEL,
          expected: {
            claudeParents: kinds('claude-parent').length,
            claudeChildren: kinds('claude-child').length,
            largeTranscripts: shape.largeTranscripts,
            selected: { session: plan.selected.sessionId, bytes: sizeOf(plan.selected.file) },
            codexWorkspace: kinds('codex-workspace').length,
            codexToday: kinds('codex-today').length,
            codexRunning: kinds('codex-running').length,
            collisions: kinds('codex-collision').length,
            codexOther: kinds('codex-other').length,
            otherFolders: new Set(
              kinds('codex-other')
                .concat(kinds('compressed-other'))
                .map((entry) => entry.cwd),
            ).size,
            compressedWorkspace: kinds('compressed-workspace').length,
            compressedOther: kinds('compressed-other').length,
            compressedUndecodable: kinds('compressed-undecodable').length,
            compressedTruncated: kinds('compressed-truncated').length,
            receiptsCodex: plan.dispatches.filter(({ target }) => target.agent === 'codex').length,
            receiptsClaude: plan.dispatches.filter(({ target }) => target.agent === 'claude').length,
            foreignLaunches: plan.foreign.length,
            foreignRepositories,
            ...(plan.launches && {
              linkedLaunches: plan.dispatches.length,
              unlinkedLaunches: shape.unlinkedLaunches ?? 0,
              hostedLaunches: shape.hostedLaunches ?? 0,
              foreignMainLaunches: plan.foreign.filter(({ repository }) => repository === plan.repositories[0]?.main)
                .length,
              launchRecords: Object.fromEntries(
                LAUNCH_RECORDS.map((kind) => [kind, plan.launches!.filter(({ records }) => records.has(kind)).length]),
              ),
              ...compressedLaunchCounts,
            }),
            dayFolders,
          },
        },
      },
      null,
      2,
    ) + '\n',
  );
  stamp(manifest);
  // Directory times come last, because each write above moves the time of its directory.
  const settled = Math.floor(clock / 1000) - 3600;
  const directories: string[] = [];
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }))
      if (entry.isDirectory()) {
        const inner = path.join(directory, entry.name);
        walk(inner);
        directories.push(inner);
      }
  };
  walk(root);
  for (const directory of directories) fs.utimesSync(directory, settled, settled);
  return { root, manifest, identity, files: all.length + 1, bytes: bytes + sizeOf(manifest) };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const value = (flag: string) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const output = value('--output');
  if (!output) throw new Error('--output names the directory that the generator creates.');
  const seedText = value('--seed');
  const generated = await generateFixture({
    output,
    shape: readShape(args),
    seed: seedText === undefined ? undefined : Number(seedText),
    clock: value('--clock'),
  });
  process.stdout.write(`${JSON.stringify(generated)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename)
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
