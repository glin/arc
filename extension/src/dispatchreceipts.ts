import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  ReplacementRefused,
  retryingReplace,
  writeFileAtomically,
  type Replacement,
  type ReplacementPolicy,
} from './atomicfile';
import { arcHome } from './store';
import { payloadSha256, type RequesterIdentity } from './sessionwrites';
import type { LaunchPolicy } from './launchpolicy';
import { canonicalToolPath } from './toolownership';
import { meterRead } from './readmeter';
import { isCompressedRollout } from './compressedrollouts';
import { comparableKeyPath, repositoryKeyRoot, validKeyPath } from './repositorykey';
import type { ClaudeDispatchSessionReference, SessionFile } from './transcript';
import type { ClaudeDenialFields } from './claudedenials';

export const DISPATCH_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const DISPATCH_TEXT_LIMIT = 16_000;
const JSON_BYTES = 48 * 1024;
const EVENT_BYTES = JSON_BYTES - 20 * 1024;
const STATUS_BYTES = JSON_BYTES - 4096;
const REPORT_BYTES = 8 * 1024 * 1024;
const CAPTURE_SLICE_BYTES = 64 * 1024;
// The checkpoint holds this many unpublished slices, well inside its read allowance. Later boundaries wait in the queue file.
const PENDING_SLICES = 256;
// Each boundary in the queue file is one fixed-width line: padded JSON, then a checksum of the JSON, then a newline.
const QUEUE_RECORD_BYTES = 128;
const QUEUE_SUM_BYTES = 8;
const QUEUE_BODY_BYTES = QUEUE_RECORD_BYTES - QUEUE_SUM_BYTES - 1;
const queueSum = (body: Uint8Array) => createHash('sha256').update(body).digest('hex').slice(0, QUEUE_SUM_BYTES);
const OWNER = /^[A-Za-z0-9_.:-]{1,128}$/;
const TOKEN = /^[a-f0-9]{64}$/;
type FileIdentity = { dev: string; ino: string };
type CaptureSource = 'stdout.log' | 'stderr.log' | 'native-source.log';
type CaptureCursor = { offset: number; identity: string };
interface CaptureState {
  raw: FileIdentity;
  alias: FileIdentity | null;
  aliasBytes?: number;
  bytes: number;
  sources: Partial<Record<CaptureSource, CaptureCursor>>;
}
type PendingSlice = CaptureCursor & { name: 'stdout.log' | 'stderr.log' };
type SourceCaptureState = CaptureState & {
  sourceFiles: true;
  // Unpublished channel slices in arrival order. The first slice is the one in publication.
  pending?: PendingSlice[];
  // Every queued boundary has a record in `capture-queue.log`, in arrival order. Records from `read` to `end` wait to
  // join `pending`. Records past `end` are boundaries that a capture wrote and did not save.
  // `ends` holds the last position of each channel in the queue file.
  records?: { read: number; end: number; ends: Partial<Record<PendingSlice['name'], number>> };
};
export type DispatchOutcome = 'running' | 'succeeded' | 'failed' | 'interrupted' | 'needs-input' | 'unknown';
export interface DispatchLaunch {
  launchId: string;
  origin: string;
  transport: 'hosted' | 'standalone';
  requester: RequesterIdentity | null;
  policy: LaunchPolicy | null;
  promptSha256: string;
  completion: 'manual' | 'wait';
  alias: string | null;
  aliasParent?: FileIdentity;
  standalone?: StandaloneOptions;
  // A hosted receipt can lack it. Its launch then links without a name, a working folder or an ownership claim.
  hosted?: HostedOptions;
  // Epoch milliseconds when `reserve` wrote the receipt. A relationship read of a receipt without it takes the receipt's
  // birth time instead.
  reservedAt?: number;
}
// Claude keeps only the last instance of this flag.
export const APPEND_SYSTEM_PROMPT_FILE = '--append-system-prompt-file';
type ReservationInput = Omit<DispatchLaunch, 'launchId' | 'transport' | 'reservedAt'> & {
  transport?: DispatchLaunch['transport'];
};
export interface HostedOptions {
  cwd: string;
  // The name that the request asked for, or null.
  name: string | null;
  agentRun: boolean;
}
export interface StandaloneOptions {
  provider: 'claude' | 'codex';
  command: string;
  args: string[];
  cwd: string;
  model: string;
  effort: string;
  name: string;
  agentRun: boolean;
  background: boolean;
  sessionHint: string | null;
  logAlias: string | null;
  logAliasParent?: FileIdentity;
  deadlineMs: number;
  env?: Record<string, string | null>;
}
export interface StandaloneObservation {
  supervisor: { pid: number; token: string };
  worker: { pid: number; command: string; argsSha256: string; startedAt: string; commandLineSha256: string } | null;
  launcher?: StandaloneObservation['worker'];
  sessionId: string | null;
  exitCode: number | null;
  signal: string | null;
  monitor: 'starting' | 'observing' | 'finished' | 'unavailable' | 'timed-out';
  reason?: string;
}
export interface StandaloneStartup {
  file: string;
  identity: string;
  ancestor: string;
  directory: string;
  cwd: string;
  bytes: number;
  sha256: string;
}
export interface StandaloneSourceBaseline {
  root: string;
  ancestor: string;
  directory: string;
  cwd: string;
  state: 'ready' | 'unavailable';
  binary?: { file: string; identity: string; bytes: number; count: number; sha256: string };
}
// Only an event of a read-only `arc run claude` launch can hold `denials`. It lacks them when Claude's result lists
// no blocked call, when Arc accepts no result, or when an Arc version that did not record them wrote it.
export interface DispatchEvent extends ClaudeDenialFields {
  launchId: string;
  eventId: string;
  assignment: 1;
  outcome: DispatchOutcome;
  availability: 'pending' | 'available' | 'unavailable';
  nativeEnding: unknown;
  askId: string | null;
  report: { path: string; sha256: string; bytes: number } | null;
}
interface Anchor {
  launchId: string;
  directory: FileIdentity;
  receipt: FileIdentity;
  sha256: string;
}
interface EventState {
  owner?: string;
  token?: string;
  disposition?: string;
  dispositionSha256?: string;
}

class DispatchPathRedirected extends Error {
  constructor() {
    super('The dispatch path is redirected.');
  }
}
type LockHold = { owner?: string; keep: () => boolean };

// The launch saved its result and closed, so no process observes it again.
export class DispatchLaunchClosed extends Error {
  constructor() {
    super('This dispatch launch is complete.');
  }
}
// An alias publication that failed, or waits behind an earlier unpublished slice, keeps its slice queued for a retry.
export class CapturePublicationPending extends Error {
  readonly code = 'EPERM';
  constructor(cause?: unknown) {
    super('The requested log is temporarily unavailable.', { cause });
  }
}
// A lookup of the lost order marker that failed leaves the order of new output unknown for a retry. The saved queue
// keeps its known order and can still publish.
export class CaptureOrderPending extends Error {
  readonly code = 'EPERM';
  constructor(cause?: unknown) {
    super('The requested log is temporarily unavailable.', { cause });
  }
}
// A lookup of the lost order marker that failed with a fault outside the transient set leaves the order of new output
// unknown. The flush catches it only at the deferral of the saved queue. The error ends capture only at a live
// capture's final drain or in the producer loop, because the 50 ms timer flush retries. The error writes no marker,
// so without held boundaries a later recovery looks the marker up again. A capture that closes with held boundaries
// still marks the order lost, unless its close retry saves them.
export class CaptureOrderUnknown extends Error {
  constructor(cause: unknown) {
    super('The requested log order cannot be checked.', { cause });
  }
}
function identity(file: string): FileIdentity {
  const stat = fs.lstatSync(file, { bigint: true });
  if (stat.isSymbolicLink()) throw new DispatchPathRedirected();
  return { dev: String(stat.dev), ino: String(stat.ino) };
}
function equalIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}
export function safeDispatchPath(file: string, platform = process.platform): void {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const normalized = (value: string) =>
    platform === 'win32' ? paths.resolve(value).toLowerCase() : paths.resolve(value);
  let current = paths.resolve(file);
  while (true) {
    if ([os.homedir(), os.tmpdir()].some((base) => normalized(current) === normalized(base))) break;
    if (platform === 'darwin' && current === '/tmp' && fs.realpathSync.native(current) === '/private/tmp') break;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new DispatchPathRedirected();
    const parent = paths.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}
const safePath = safeDispatchPath;
export function outsideDispatchStorage(root: string, file: string, platform = process.platform): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const relative = paths.relative(root, file);
  return (
    paths.isAbsolute(file) && (paths.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${paths.sep}`))
  );
}
class DispatchFileChanged extends Error {}

function read(file: string, limit = JSON_BYTES, exactSize = false): string {
  safePath(file);
  const before = identity(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size > BigInt(limit)) throw new Error('The dispatch file is unavailable or replaced.');
    if (!equalIdentity(before, { dev: String(stat.dev), ino: String(stat.ino) }))
      throw new DispatchFileChanged('The dispatch file is unavailable or replaced.');
    const buffer = Buffer.alloc((exactSize ? Number(stat.size) : limit) + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit || (exactSize && length > Number(stat.size)))
      throw new Error('The dispatch file exceeds its read allowance.');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
    if (!equalIdentity(before, identity(file)))
      throw new DispatchFileChanged('The dispatch file changed during the read.');
    if (Buffer.byteLength(text) > limit) throw new Error('The dispatch file changed during the read.');
    return text;
  } finally {
    fs.closeSync(fd);
  }
}
function readChanging(file: string): string {
  try {
    return read(file);
  } catch (error) {
    if (error instanceof DispatchFileChanged)
      throw new Error('The dispatch write changed during recovery. Try again.', { cause: error });
    throw error;
  }
}
// Windows flushes a file only through a handle that can write.
function flushFile(file: string): void {
  const fd = fs.openSync(file, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function exclusive(file: string, text: string): void {
  safePath(path.dirname(file));
  fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
}
// Access and sharing faults that clear when another process, such as a scanner or a sync client, releases the file.
const TRANSIENT_FAULTS = ['EPERM', 'EACCES', 'EBUSY'];
// A marker that exists, as any file type, stays written. Only a confirmed absence counts as no marker. A failed lookup
// settles neither and writes nothing. After a transient fault the caller retries. Any other fault ends capture only
// at a live capture's final drain or in the producer loop, because the 50 ms timer flush retries. A capture without
// held boundaries writes no marker, and a capture that closes with held boundaries writes it unless its close retry
// saves them.
function marked(file: string): boolean {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  } catch (cause) {
    if (TRANSIENT_FAULTS.includes((cause as NodeJS.ErrnoException).code ?? '')) throw new CaptureOrderPending(cause);
    throw new CaptureOrderUnknown(cause);
  }
}
function mark(file: string, text: string): void {
  try {
    exclusive(file, text);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}
function validId(id: string): void {
  if (!DISPATCH_ID.test(id)) throw new Error('The dispatch identity is invalid.');
}
function statusLaunch(launch: DispatchLaunch) {
  return {
    launchId: launch.launchId,
    transport: launch.transport,
    completion: launch.completion,
    origin: launch.origin,
  };
}

export interface DispatchRelationshipAllowance {
  entries: number;
  bytes: number;
  checks: number;
}
// The requester and dispatched session that a receipt names, which its catalog lookup matches by provider and session ID.
// A launch rejected at its requester names no dispatched session, because its read stopped before the accepted record.
export interface DispatchRelationshipIdentities {
  requester: { agent: 'claude' | 'codex'; sessionId: string };
  child?: { agent: 'claude' | 'codex'; sessionId: string };
}
// Where the read of a launch that names both identities ended without a link. `session` is the lookup of the dispatched
// session, which found no single row, found a child-transcript row or found the requester itself. `file` is the comparison of
// the startup file with the row file. `path` is the ancestor and working directory checks. `opening` is the opening read of the
// dispatched transcript and the recheck after it.
export type DispatchRelationshipStop = 'session' | 'file' | 'path' | 'opening';
export interface DispatchRelationshipStep extends DispatchRelationshipAllowance {
  reference?: ClaudeDispatchSessionReference;
  refusal?: { error: unknown } & ({ launchId: string } | { storeOpened: boolean });
  // The final step of one launch names it. Identities are present when its read reached a catalog lookup.
  launchId?: string;
  identities?: DispatchRelationshipIdentities;
  // The final step of a launch without a link names its stop when its read passed the lookup of its requester and bindings.
  stop?: DispatchRelationshipStop;
  // The dispatched transcript of a found reference, with the revision that its opening check read.
  startup?: DispatchStartupRevision;
  // The final step of a launch whose read used the relationship cache, because its working directory was missing.
  cache?: true;
  // A read or parse of the anchor or a binding can throw on a present entry. The final step then names the root entry that
  // publishes that file. `revision` joins the stats of that root entry and of a binding's file in the launch directory.
  // Neither stat follows a link. The read takes both stats whatever check threw.
  unread?: { name: string; revision: string };
  // The root entries that the read found absent. A missing anchor or binding names the entry that publishes it. For a binding
  // in the launch directory, the read does not check that entry.
  absent?: string[];
  // The final step of a launch whose receipt parsed names what the key index holds for it: the working folder of a
  // launch, or `never` for a receipt that never links. A read that ends before the parse names nothing, and so does the
  // read of a hosted receipt without a working folder.
  keyed?: { cwd: string } | 'never';
  // The final step of a launch that the scope of a scan skipped. The scan read no file of the launch.
  skipped?: true;
  // What a later scan checks in place of a read of the launch. A read that cannot give a proof has none.
  proof?: DispatchLaunchProof;
  // The proof of an earlier read held, so this scan read no file of the launch.
  proved?: true;
}
// What the last read of a launch depended on. While each part holds, another read gives the same result for the same
// catalog rows, so a scan settles the launch without a read. It holds no catalog row.
export interface DispatchLaunchProof {
  // Each path that the read checked, in order, with its state. A file gives its device, inode, size, modification time
  // and change time, a folder its device and inode, and an absent path `-`.
  states: Array<[path: string, state: string]>;
  // The native real path of the working folder. Only a link whose working folder was present holds it.
  real?: string;
  identities?: DispatchRelationshipIdentities;
  requester?: DispatchRelationshipIdentities['requester'];
  // The startup file and the startup ancestor of a standalone launch. A read that reached the lookup of the dispatched
  // session names the file, and a read that reached the ancestor names both. A hosted launch has neither.
  file?: string;
  ancestor?: string;
  startup?: DispatchStartupRevision;
  link?: DispatchReceiptLink;
  absent?: string[];
  keyed?: { cwd: string } | 'never';
  cache?: true;
  // The revision of the saved verification. A link whose working folder was present holds for a later scan only with
  // it.
  saved?: string;
}
// The parts of a dispatch reference that the receipt alone gives.
type DispatchReceiptLink = Pick<ClaudeDispatchSessionReference, 'name' | 'owned' | 'ownerUnknown' | 'reservedAt'>;
// The proofs of a store as their file holds them. `text` holds each path, each absent name and each folder state one
// time. The other parts hold positions in it. A NUL in a text stands for the launch ID, so the launches share their
// paths in the store.
interface SavedLaunchProofs {
  text: string[];
  launches: Record<string, SavedLaunchProof>;
}
interface SavedLaunchProof {
  states: Array<[path: number, state: number | string]>;
  real?: number;
  identities?: DispatchRelationshipIdentities;
  requester?: DispatchRelationshipIdentities['requester'];
  file?: number;
  ancestor?: number;
  startup?: [file: number, revision: string];
  link?: DispatchReceiptLink;
  absent?: number[];
  keyed?: number | 'never';
  cache?: true;
  saved?: string;
}
// The file of the saved proofs that the worker last wrote or restored, and the digest of its text without the save
// time.
export interface DispatchProofSave {
  file: string;
  sum: string;
}
// The folder states that the proofs of one discovery request share, by path. The owner of the scan raises `run` and
// clears `states` at the start of each request, so no proof uses a state from before a pause.
export interface DispatchSharedStates {
  run: number;
  states: Map<string, string>;
}
// The proofs that a scan checks before it reads a launch. `proof` answers once for each read, just before it starts.
export interface DispatchLaunchProofs {
  proof(launchId: string): DispatchLaunchProof | undefined;
  shared: DispatchSharedStates;
}
// What the key index holds for one launch, or null for a launch that never links. Any other launch holds the repository
// key root and the real path of its working folder in key form, and its working folder as written in the form that the
// catalog compares.
export type DispatchLaunchKey = { repository: string; folder: string; written: string } | null;
// True when two key index entries hold the same paths, or are both absent or both a launch that never links.
export function sameDispatchLaunchKey(one: DispatchLaunchKey | undefined, two: DispatchLaunchKey | undefined): boolean {
  return (
    one === two ||
    (!!one && !!two && one.repository === two.repository && one.folder === two.folder && one.written === two.written)
  );
}
// The launches that a receipt scan skips without a read. The iterator asks once for each launch directory, just before it
// reads that launch. With `growingTranscripts`, a dispatched transcript that grows during its opening check keeps its link
// when further reads find the same opening. Without it, that launch gives no link and no refusal. With `proofs`, a
// launch whose proof holds gives its final step without a read.
export interface DispatchReceiptScope {
  skip(launchId: string): boolean;
  growingTranscripts?: boolean;
  proofs?: DispatchLaunchProofs;
}
// The sessions that the records of one launch name, before any check of those records. A launch that never links names none.
// `unsaved` is true when a verification can run now and no saved one is newer than the records.
export interface DispatchStatedSessions {
  requester: string | null;
  child: string | null;
  unsaved: boolean;
}
// The sessions that a launch named at one `revision` of its receipt and accepted record, for a later read. `cwd` is the
// working folder of a standalone launch, and null marks a hosted one.
export interface StatedLaunchRow {
  revision: string;
  requester: string;
  child: string;
  cwd: string | null;
}
// The version of the key index file. It changes whenever a rule of `repositoryKeyRoot`, the entry format or the set of
// launches that never link changes, so a reader drops a file whose entries follow other rules. The file name holds it, so
// windows of two Arc builds each keep their own file in one store.
const KEY_INDEX_VERSION = 2;
// The version whose file has no version in its name. It marks each hosted launch as one that never links.
const UNHOSTED_KEY_INDEX_VERSION = 1;
const RECEIPT_CACHE_BYTES = 64 * 1024 * 1024;
// An unchanged file of saved proofs gets a new time once it is this old, so a window in use keeps its file.
const LAUNCH_PROOF_REFRESH_MS = 24 * 60 * 60_000;
const LAUNCH_PROOF_FILE_AGE_MS = 30 * LAUNCH_PROOF_REFRESH_MS;
// The names in the store root by launch ID, sorted and joined, with a slash after a directory name. `complete` is true after
// the listing read the last entry.
export interface DispatchRootNames {
  names: Map<string, string>;
  complete: boolean;
}
export interface DispatchStartupRevision {
  file: string;
  revision: string;
}

type RelationshipScan<T> = Generator<DispatchRelationshipStep, T, DispatchRelationshipAllowance>;

// The root directory revisions observed before a complete receipt scan, and the clock time when the scan observed them.
export interface DispatchStoreRevision {
  store: string;
  observedAt: number;
}
// The device, inode and modification time of the store root and of the relationship cache directory. A part is an empty
// string for a missing directory. It is undefined for a directory that is too young. It is null for a path that cannot be
// read or holds no directory.
export interface DispatchStoreRevisions {
  root: string | null | undefined;
  cache: string | null | undefined;
}
export function joinedStoreRevision({ root, cache }: DispatchStoreRevisions): string | undefined {
  return root == null || cache == null ? undefined : `${root}\0${cache}`;
}
// The most reads that the opening check of a growing transcript takes.
const GROWING_OPENING_READS = 4;
// A write inside this margin of a stat can keep the directory's modification time on a filesystem with coarse times, so a
// directory this young proves nothing about the next write.
const STORE_REVISION_MARGIN_MS = 2_000;
// The time a receipt reserved its launch: the `reservedAt` it records, or else the birth time of the identity-checked
// receipt file. `reserve` writes the receipt once and never replaces it, so its birth time is the reservation time. A
// birth time of zero is unrecorded, as on a Linux file system without one. A birth time later than the modification time
// belongs to a copied or restored receipt that kept its modification time. Neither gives a time.
function reservationTime(launch: DispatchLaunch, receipt: fs.BigIntStats): { reservedAt?: number } {
  if (Number.isSafeInteger(launch.reservedAt) && launch.reservedAt! > 0) return { reservedAt: launch.reservedAt };
  const born = Number(receipt.birthtimeMs);
  return Number.isSafeInteger(born) && born > 0 && receipt.birthtimeMs <= receipt.mtimeMs ? { reservedAt: born } : {};
}
function relationshipRevision(stat: fs.BigIntStats | null): string | null {
  if (!stat) return null;
  return stat.isDirectory()
    ? `${stat.dev}:${stat.ino}:directory`
    : `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}
// True when both revisions name one file and the later one is not smaller. An append gives such a pair. Its time can change
// before its size, so an equal size also passes.
function keptOrGrew(earlier: string | null | undefined, later: string | null): boolean {
  const [from, to] = [earlier, later].map((revision) => revision?.split(':') ?? []);
  return (
    from.length === 5 && to.length === 5 && from[0] === to[0] && from[1] === to[1] && BigInt(to[2]) >= BigInt(from[2])
  );
}
// True when a revision names no file whose modification time or change time is later than `latest`, in milliseconds. A
// folder revision holds no time.
function revisionQuiet(revision: string, latest: number): boolean {
  const parts = revision.split(':');
  return parts.length !== 5 || parts.slice(3).every((time) => BigInt(time) <= BigInt(Math.floor(latest)) * 1_000_000n);
}
// The device, inode, size, modification time and change time of a dispatched transcript, in the form of the revision that
// its opening check read, or null when the path holds nothing. A link or another failure to stat it never matches.
export function dispatchStartupRevision(file: string): string | null {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() ? relationshipRevision(stat) : null;
}
// The device, inode, size, modification time and change time of the entry at a path, without following a link, or `-` for
// a missing entry. A link and a directory also give a modification time, so an old rejected entry ages.
function publishedEntryRevision(file: string): string {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : '-';
}
// The newest modification time in milliseconds among the present entries of an unread revision, or undefined when none is
// present.
export function dispatchRevisionModifiedAt(revision: string): number | undefined {
  const times = revision.split('\0').flatMap((entry) => {
    const parts = entry.split(':');
    return parts.length === 5 ? [Number(BigInt(parts[3]) / 1_000_000n)] : [];
  });
  return times.length ? Math.max(...times) : undefined;
}
// The form in which the file comparison of a receipt read compares a transcript path on a platform. On Windows it resolves
// the path and lowers its letter case. On other platforms it resolves the path and keeps each backslash as a name character.
export function dispatchFileKey(file: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? path.win32.resolve(file).toLowerCase() : path.posix.resolve(file);
}
const requesterRows = (rows: readonly SessionFile[], requester: DispatchRelationshipIdentities['requester']) =>
  rows.filter((value) => value.agent === requester.agent && value.sessionId === requester.sessionId);
// The two catalog rows of a launch, or the stop of a launch that its rows do not link. `file` is the startup file. A hosted
// launch has none, and a compressed rollout counts as no row of its session.
function dispatchedRows(
  rows: readonly SessionFile[],
  { requester, child }: Required<DispatchRelationshipIdentities>,
  file: string | undefined,
  platform: NodeJS.Platform,
): { parent: SessionFile; child: SessionFile } | 'session' | 'file' {
  const parents = requesterRows(rows, requester);
  const children = rows.filter((value) => value.agent === child.agent && value.sessionId === child.sessionId);
  if (
    parents.length !== 1 ||
    children.length !== 1 ||
    children[0].childTranscript ||
    (file === undefined && isCompressedRollout(children[0].file)) ||
    requester.sessionId === child.sessionId
  )
    return 'session';
  if (file !== undefined && dispatchFileKey(file, platform) !== dispatchFileKey(children[0].file, platform))
    return 'file';
  return { parent: parents[0], child: children[0] };
}
const dispatchReference = (
  rows: { parent: SessionFile; child: SessionFile },
  child: Required<DispatchRelationshipIdentities>['child'],
  link: DispatchReceiptLink,
): ClaudeDispatchSessionReference => ({
  kind: 'dispatch',
  agent: child.agent,
  parentSessionId: rows.parent.sessionId,
  sessionId: child.sessionId,
  file: rows.child.file,
  toolUseIds: [],
  ...link,
});
const emptyRelationshipStep = (): DispatchRelationshipStep => ({ entries: 0, bytes: 0, checks: 0 });

// Gives the position of a text in `texts`, and appends a text that the list lacks.
function textPositions(texts: string[]): (text: string) => number {
  const positions = new Map<string, number>();
  return (text) => {
    let at = positions.get(text);
    if (at === undefined) {
      at = texts.length;
      texts.push(text);
      positions.set(text, at);
    }
    return at;
  };
}
// The saved form of proofs, in the order of the launch IDs. Equal proofs give an equal form.
function savedLaunchProofs(proofs: ReadonlyMap<string, DispatchLaunchProof>): SavedLaunchProofs {
  const text: string[] = [];
  const position = textPositions(text);
  const launches: SavedLaunchProofs['launches'] = {};
  for (const id of [...proofs.keys()].sort()) {
    const proof = proofs.get(id)!;
    const at = (value: string) => position(value.replaceAll(id, '\0'));
    launches[id] = {
      states: proof.states.map(([file, state]) => [at(file), state.endsWith(':directory') ? position(state) : state]),
      ...(proof.real !== undefined ? { real: at(proof.real) } : {}),
      ...(proof.identities ? { identities: proof.identities } : {}),
      ...(proof.requester ? { requester: proof.requester } : {}),
      ...(proof.file !== undefined ? { file: at(proof.file) } : {}),
      ...(proof.ancestor !== undefined ? { ancestor: at(proof.ancestor) } : {}),
      ...(proof.startup ? { startup: [at(proof.startup.file), proof.startup.revision] } : {}),
      ...(proof.link ? { link: proof.link } : {}),
      ...(proof.absent ? { absent: proof.absent.map(at) } : {}),
      ...(proof.keyed ? { keyed: proof.keyed === 'never' ? proof.keyed : at(proof.keyed.cwd) } : {}),
      ...(proof.cache ? { cache: proof.cache } : {}),
      ...(proof.saved !== undefined ? { saved: proof.saved } : {}),
    };
  }
  return { text, launches };
}
const FILE_REVISION = /^-?\d+:-?\d+:\d+:-?\d+:-?\d+$/;
const FOLDER_REVISION = /^-?\d+:-?\d+:directory$/;
// The proof of one launch from its saved form. Throws for a form that `savedLaunchProofs` gives for no usable proof.
function restoredLaunchProof(
  id: string,
  saved: SavedLaunchProof,
  text: readonly string[],
  platform: NodeJS.Platform,
): DispatchLaunchProof {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const valid = (condition: unknown) => {
    if (!condition) throw new Error('The saved launch proof is invalid.');
  };
  const named = (at: number) => text[at].replaceAll('\0', id);
  const located = (at: number) => {
    const file = named(at);
    valid(paths.isAbsolute(file));
    return file;
  };
  const revision = (value: string) => {
    valid(typeof value === 'string' && FILE_REVISION.test(value));
    return value;
  };
  const session = (value: DispatchRelationshipIdentities['requester']) =>
    valid(['claude', 'codex'].includes(value.agent) && DISPATCH_ID.test(value.sessionId));
  const { identities, requester, link, real, file, ancestor, startup, keyed } = saved;
  valid(Array.isArray(saved.states) && saved.states.length);
  if (identities) {
    session(identities.requester);
    if (identities.child) session(identities.child);
  }
  if (requester !== undefined) {
    valid(!identities);
    session(requester);
  }
  valid(identities?.child || file === undefined);
  if (link)
    valid(
      identities?.child &&
        !startup === (file === undefined) &&
        (ancestor === undefined) === (file === undefined) &&
        (link.name === null || typeof link.name === 'string') &&
        typeof link.owned === 'boolean' &&
        (link.reservedAt === undefined || Number.isSafeInteger(link.reservedAt)),
    );
  // A link whose working folder was present holds only with the folder and the revision of its saved verification.
  if (real !== undefined) valid(link && typeof keyed === 'number' && saved.saved !== undefined);
  return {
    states: saved.states.map(([at, state]) => {
      const value = typeof state === 'number' ? text[state] : state;
      if (value !== '-' && !FOLDER_REVISION.test(value)) revision(value);
      return [located(at), value];
    }),
    ...(real !== undefined ? { real: located(real) } : {}),
    ...(identities ? { identities } : {}),
    ...(requester ? { requester } : {}),
    ...(file !== undefined ? { file: located(file) } : {}),
    ...(ancestor !== undefined ? { ancestor: located(ancestor) } : {}),
    ...(startup ? { startup: { file: located(startup[0]), revision: revision(startup[1]) } } : {}),
    ...(link
      ? {
          link: {
            name: link.name,
            owned: link.owned,
            ...(link.ownerUnknown ? { ownerUnknown: true as const } : {}),
            ...(link.reservedAt !== undefined ? { reservedAt: link.reservedAt } : {}),
          },
        }
      : {}),
    ...(saved.absent ? { absent: saved.absent.map(named) } : {}),
    ...(keyed !== undefined ? { keyed: keyed === 'never' ? keyed : { cwd: located(keyed) } } : {}),
    ...(saved.cache ? { cache: true } : {}),
    ...(saved.saved !== undefined ? { saved: revision(saved.saved) } : {}),
  };
}

// The version of the saved launch proofs. Raise it with each change of what `RelationshipReader` or `readRelationship`
// checks, and with each change of the format, so a reader drops each proof of another rule. The file name depends on it, so
// windows of two Arc builds each keep their own file.
const RECEIPT_PROOF_VERSION = 2;
// Each next call grants one filesystem operation. Zero grants preserve its position.
class RelationshipReader {
  progress = emptyRelationshipStep();
  refusal: { error: unknown } | null = null;
  identities?: DispatchRelationshipIdentities;
  stop?: DispatchRelationshipStop;
  startup?: DispatchStartupRevision;
  cache?: true;
  unread?: { name: string; revision: string };
  absent?: string[];
  keyed?: { cwd: string } | 'never';
  // True after a path check found no entry.
  missing = false;
  // The transcript that can grow during its checks, and whether a check found it changed. The caller then reads its
  // opening again.
  growing?: string;
  grew = false;
  // What only a proof needs. These parts never join `revisions`, because the verification digest covers that map.
  readonly startedAt = Date.now();
  requester?: DispatchRelationshipIdentities['requester'];
  real?: string;
  file?: string;
  ancestor?: string;
  link?: DispatchReceiptLink;
  // True after the read used evidence that a later stat cannot check.
  unprovable = false;
  readonly revisions = new Map<string, string | null>();
  readonly digests = new Map<string, string>();
  private readonly descriptors = new Set<number>();
  constructor(
    readonly signal?: AbortSignal,
    readonly platform = process.platform,
  ) {
    signal?.addEventListener('abort', this.close, { once: true });
  }
  close = (): void => {
    for (const fd of this.descriptors) fs.closeSync(fd);
    this.descriptors.clear();
  };
  // What a later scan can check in place of this read, or undefined for a read that it must repeat. A file that changed
  // inside the write margin of the start of the read can change again and keep its times.
  proof(): DispatchLaunchProof | undefined {
    if (this.unprovable || this.signal?.aborted) return undefined;
    if (!this.link && (this.stop === 'path' || this.stop === 'opening')) return undefined;
    // A relative working folder depends on the folder of the process.
    if (this.real !== undefined && typeof this.keyed !== 'object') return undefined;
    const states: DispatchLaunchProof['states'] = [];
    for (const [file, revision] of this.revisions) {
      if (revision !== null && !revisionQuiet(revision, this.startedAt - STORE_REVISION_MARGIN_MS)) return undefined;
      states.push([file, revision ?? '-']);
    }
    return {
      states,
      ...(this.identities ? { identities: this.identities } : this.requester ? { requester: this.requester } : {}),
      ...(this.file !== undefined ? { file: this.file } : {}),
      ...(this.ancestor !== undefined ? { ancestor: this.ancestor } : {}),
      ...(this.link ? { link: this.link } : {}),
      ...(this.link && this.real !== undefined ? { real: this.real } : {}),
      ...(this.link && this.startup ? { startup: this.startup } : {}),
      ...(this.absent ? { absent: this.absent } : {}),
      ...(this.keyed ? { keyed: this.keyed } : {}),
      ...(this.cache ? { cache: this.cache } : {}),
    };
  }
  dispose(): void {
    this.signal?.removeEventListener('abort', this.close);
    this.close();
  }
  *operation<T>(kind: keyof DispatchRelationshipAllowance, work: (allowance: number) => T): RelationshipScan<T> {
    let allowance = yield this.progress;
    this.progress = emptyRelationshipStep();
    while (!this.signal?.aborted && (!allowance || !Number.isSafeInteger(allowance[kind]) || allowance[kind] < 1))
      allowance = yield emptyRelationshipStep();
    if (this.signal?.aborted) throw new Error('The dispatch relationship scan stopped.');
    if (kind !== 'bytes') this.progress[kind] = 1;
    try {
      return work(allowance[kind]);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (!this.signal?.aborted && code !== 'ENOENT' && code !== 'ENOTDIR') this.refusal ??= { error };
      throw error;
    }
  }
  private kept(file: string, earlier: string | null | undefined, later: string | null): boolean {
    if (earlier === later) return true;
    if (file !== this.growing || !keptOrGrew(earlier, later)) return false;
    this.grew = true;
    // The next check compares with the newest size, so a transcript that shrinks back fails.
    this.revisions.set(file, later);
    return true;
  }
  *stat(file: string): RelationshipScan<fs.BigIntStats | null> {
    const stat = yield* this.operation('checks', () => {
      try {
        return fs.lstatSync(file, { bigint: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    });
    if (stat?.isSymbolicLink()) throw new DispatchPathRedirected();
    const revision = relationshipRevision(stat);
    if (this.revisions.has(file) && !this.kept(file, this.revisions.get(file), revision))
      throw new Error('The dispatch relationship evidence changed.');
    this.revisions.set(file, revision);
    return stat;
  }
  *path(file: string, allowMissing = false): RelationshipScan<void> {
    // safeDispatchPath owns the synchronous counterpart of this resumable path contract.
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const normalized = (value: string) =>
      this.platform === 'win32' ? paths.resolve(value).toLowerCase() : paths.resolve(value);
    for (let current = paths.resolve(file); ; current = paths.dirname(current)) {
      if ([os.homedir(), os.tmpdir()].some((base) => normalized(current) === normalized(base))) break;
      if (this.platform === 'darwin' && current === '/tmp') {
        const physical = yield* this.operation('checks', () => fs.realpathSync.native(current));
        if (physical === '/private/tmp') {
          this.unprovable = true;
          break;
        }
      }
      if (!(yield* this.stat(current)) && !allowMissing) {
        this.missing = true;
        throw new Error('The dispatch relationship path is unavailable.');
      }
      if (current === paths.dirname(current)) break;
    }
  }
  *read(file: string, prefix?: StandaloneStartup): RelationshipScan<string> {
    yield* this.path(file);
    const before = yield* this.stat(file);
    if (!before?.isFile() || (!prefix && before.size > BigInt(JSON_BYTES)))
      throw new Error('The dispatch relationship file is unavailable.');
    const fd = yield* this.operation('checks', () => {
      const opened = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      this.descriptors.add(opened);
      if (this.signal?.aborted) {
        this.close();
        throw new Error('The dispatch relationship scan stopped.');
      }
      return opened;
    });
    try {
      const stat = yield* this.operation('checks', () => fs.fstatSync(fd, { bigint: true }));
      if (stat.dev !== before.dev || stat.ino !== before.ino || !stat.isFile())
        throw new Error('The dispatch relationship file was replaced.');
      if (!prefix && stat.size > BigInt(JSON_BYTES)) throw new Error('The dispatch relationship file is unavailable.');
      const length = prefix ? prefix.bytes : Number(stat.size);
      if (prefix && (`${stat.dev}:${stat.ino}` !== prefix.identity || stat.size < BigInt(length)))
        throw new Error('The original dispatch source changed.');
      if (prefix && !this.kept(file, relationshipRevision(before), relationshipRevision(stat)))
        throw new Error('The dispatch relationship file changed during validation.');
      const chunks: Buffer[] = [];
      const digest = createHash('sha256');
      let position = 0;
      while (position < length) {
        const bytes = yield* this.operation('bytes', (remaining) => {
          const buffer = Buffer.allocUnsafe(Math.min(remaining, 64 * 1024, length - position));
          this.progress.bytes = buffer.length;
          const count = fs.readSync(fd, buffer, 0, buffer.length, position);
          meterRead(file, count, position);
          return buffer.subarray(0, count);
        });
        if (!bytes.length) throw new Error('The dispatch relationship file ended during validation.');
        position += bytes.length;
        digest.update(bytes);
        if (!prefix) chunks.push(bytes);
      }
      const after = yield* this.operation('checks', () => fs.fstatSync(fd, { bigint: true }));
      if (!after.isFile() || !this.kept(file, relationshipRevision(stat), relationshipRevision(after)))
        throw new Error('The dispatch relationship file changed during validation.');
      const sha256 = digest.digest('hex');
      if (prefix && sha256 !== prefix.sha256) throw new Error('The original dispatch source changed.');
      yield* this.stat(file);
      this.digests.set(file, sha256);
      return prefix ? '' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    } finally {
      if (this.descriptors.delete(fd)) fs.closeSync(fd);
    }
  }
  *recheck(): RelationshipScan<void> {
    for (const file of this.revisions.keys()) yield* this.stat(file);
  }
}

// Native records supply response and usage evidence. These files retain launch and consumption identity only.
export class DispatchReceipts {
  readonly root: string;
  private readonly verifiedRelationships = new Map<string, string>();
  private readonly replace: Replacement;
  // `newLaunchId` names each reserved launch. A generated fixture passes seeded identifiers.
  constructor(
    home = arcHome(),
    readonly platform = process.platform,
    replacement: ReplacementPolicy = {},
    private readonly newLaunchId: () => string = randomUUID,
    // The clock `reserve` records as the reservation time. Null records none.
    private readonly reservationClock: (() => number) | null = Date.now,
  ) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    this.root = paths.join(paths.resolve(home), 'dispatch');
    this.replace = retryingReplace(replacement);
  }
  // The device and inode of the store directory, or an empty string when the directory cannot be read.
  storeIdentity(): string {
    try {
      const stat = fs.statSync(this.root, { bigint: true });
      return `${stat.dev}:${stat.ino}`;
    } catch {
      return '';
    }
  }
  // The device, inode and modification time of the store and relationship cache directories, or undefined when a directory is
  // too young to prove the next write or cannot be read. A write inside a launch directory moves neither directory, so
  // it waits for the full pass age bound. That scan checks the proof or reads each launch the key index admits.
  storeRevision(now = Date.now()): string | undefined {
    return joinedStoreRevision(this.storeRevisions(now));
  }
  storeRevisions(now = Date.now()): DispatchStoreRevisions {
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const [root, cache] = [this.root, paths.dirname(this.relationshipCacheFile(''))].map((directory) => {
      let stat: fs.BigIntStats | undefined;
      try {
        stat = fs.lstatSync(directory, { bigint: true, throwIfNoEntry: false });
      } catch {
        return null;
      }
      if (stat && !stat.isDirectory()) return null;
      if (stat && Number(stat.mtimeMs) > now - STORE_REVISION_MARGIN_MS) return undefined;
      return stat ? `${stat.dev}:${stat.ino}:${stat.mtimeNs}` : '';
    });
    return { root, cache };
  }
  private relationshipCacheFile(id: string): string {
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    return paths.join(paths.dirname(this.root), 'cache', 'dispatch-relationships', `${id}.json`);
  }
  private keyIndexFile(version = KEY_INDEX_VERSION): string {
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const name = version === UNHOSTED_KEY_INDEX_VERSION ? 'dispatch-keys.json' : `dispatch-keys-${version}.json`;
    return paths.join(paths.dirname(this.root), 'cache', name);
  }
  // The launch keys of the index file of this store. The relationships iterator never reads them. A file of another store
  // identity or another version, or one that does not parse, gives none. An entry that does not validate is left out, so its
  // launch stays unknown. A valid entry holds positions of three paths that are absolute and in comparison form. Without
  // a usable file, the paths of the unhosted version stand in, so the first scan reads no launch of another repository
  // that they place. Their marks stay out, because they cover hosted launches.
  readKeyIndex(store = this.storeIdentity()): Map<string, DispatchLaunchKey> {
    return (
      this.keyIndexOf(store, KEY_INDEX_VERSION) ??
      new Map([...(this.keyIndexOf(store, UNHOSTED_KEY_INDEX_VERSION) ?? [])].filter(([, key]) => key !== null))
    );
  }
  private keyIndexOf(store: string, version: number): Map<string, DispatchLaunchKey> | null {
    if (!store) return null;
    const keys = new Map<string, DispatchLaunchKey>();
    let value: unknown;
    try {
      value = JSON.parse(read(this.keyIndexFile(version), RECEIPT_CACHE_BYTES, true));
    } catch {
      return null;
    }
    const index = value as { version?: unknown; store?: unknown; keys?: unknown; launches?: unknown } | null;
    const roots = index?.keys;
    if (
      !index ||
      typeof index !== 'object' ||
      index.version !== version ||
      index.store !== store ||
      !Array.isArray(roots) ||
      !roots.every((root) => typeof root === 'string') ||
      !index.launches ||
      typeof index.launches !== 'object'
    )
      return null;
    const forms = ['key', 'key', 'written'] as const;
    const valid = (position: unknown, slot: number) =>
      Number.isSafeInteger(position) &&
      (position as number) >= 0 &&
      (position as number) < roots.length &&
      validKeyPath(roots[position as number], forms[slot], this.platform);
    for (const [id, entry] of Object.entries(index.launches as Record<string, unknown>)) {
      if (!DISPATCH_ID.test(id)) continue;
      if (entry === -1) keys.set(id, null);
      else if (Array.isArray(entry) && entry.length === 3 && entry.every(valid))
        keys.set(id, { repository: roots[entry[0]], folder: roots[entry[1]], written: roots[entry[2]] });
    }
    return keys;
  }
  // The device, inode, size, modification time and change time of the key index file, without following a link, `-` when
  // the path holds nothing, or null when the path cannot be read.
  keyIndexRevision(): string | null {
    try {
      return publishedEntryRevision(this.keyIndexFile());
    } catch {
      return null;
    }
  }
  // Merges launch keys into the index file of the store whose identity is `store`. The merge reads the file. Each entry of
  // `entries` replaces the entry that the file holds for its launch, and every other launch keeps the entry of the file.
  // `listing` holds the IDs of a complete listing of the store root and the key index revision from before that listing.
  // With a listing, the merge leaves out each entry of `entries` that the listing lacks. When the file still has that
  // revision, the listing is not older than the file, and the merge also drops each launch that the listing lacks. The
  // merge writes the file only when its result differs from the entries that the file holds. It checks the store identity
  // before it writes the temporary file and again immediately before each rename attempt. It returns the merged keys and the count of launches that it added, or null when the
  // store directory now has another identity or cannot be read.
  writeKeyIndex(
    entries: ReadonlyMap<string, DispatchLaunchKey>,
    listing?: { ids: ReadonlySet<string>; index: string | null },
    store = this.storeIdentity(),
  ): { launches: Map<string, DispatchLaunchKey>; added: number; written: boolean } | null {
    if (!store) return null;
    const held = this.readKeyIndex(store);
    // A file replaced after the read has another revision, so the listing then drops nothing.
    const revision = this.keyIndexRevision();
    const merged = new Map(held);
    let added = 0;
    for (const [id, key] of entries) {
      if (listing && !listing.ids.has(id)) continue;
      if (!held.has(id)) added++;
      merged.set(id, key);
    }
    if (listing && listing.index !== null && listing.index === revision)
      for (const id of [...merged.keys()]) if (!listing.ids.has(id)) merged.delete(id);
    if (
      merged.size === held.size &&
      [...merged].every(([id, key]) => held.has(id) && sameDispatchLaunchKey(held.get(id), key))
    )
      return this.storeIdentity() === store ? { launches: merged, added, written: false } : null;
    const roots: string[] = [];
    const position = textPositions(roots);
    const launches: Record<string, [number, number, number] | -1> = {};
    for (const id of [...merged.keys()].sort()) {
      const key = merged.get(id)!;
      launches[id] = key ? [position(key.repository), position(key.folder), position(key.written)] : -1;
    }
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const home = paths.dirname(this.root);
    safePath(home);
    const cache = paths.join(home, 'cache');
    if (!fs.existsSync(cache)) fs.mkdirSync(cache, { mode: 0o700 });
    safePath(cache);
    if (this.storeIdentity() !== store) return null;
    try {
      writeFileAtomically(
        this.keyIndexFile(),
        JSON.stringify({ version: KEY_INDEX_VERSION, store, keys: roots, launches }),
        this.replace,
        0o600,
        false,
        undefined,
        false,
        () => this.storeIdentity() === store,
      );
    } catch (error) {
      if (error instanceof ReplacementRefused) return null;
      throw error;
    }
    return { launches: merged, added, written: true };
  }
  // The file of the saved proofs for the repositories of `roots`. Every worktree of a repository gives the same file.
  private launchProofFile(roots: readonly string[]): string {
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const present = roots.filter((root) => fs.existsSync(root));
    const keys = (present.length ? present : roots).map(
      (root) => repositoryKeyRoot(root, this.platform) ?? comparableKeyPath(root, this.platform),
    );
    const name = payloadSha256(
      JSON.stringify([RECEIPT_PROOF_VERSION, this.platform, ...[...new Set(keys)].sort()]),
    ).slice(0, 32);
    return paths.join(paths.dirname(this.root), 'cache', 'dispatch-proofs', `${name}.json`);
  }
  // The proofs that a worker saved for the repositories of `roots`, with the state of that save. The first line of the
  // file is the digest of the second one. The header must match the version, platform, store identity and exact store
  // path, home folder and temporary folder. A damaged file or a future save time gives no proofs.
  readLaunchProofs(
    roots: readonly string[],
    store = this.storeIdentity(),
  ): { launches: Map<string, DispatchLaunchProof>; save: DispatchProofSave | null } {
    const launches = new Map<string, DispatchLaunchProof>();
    const none = { launches, save: null };
    if (!store) return none;
    try {
      const file = this.launchProofFile(roots);
      const content = read(file, RECEIPT_CACHE_BYTES, true);
      const end = content.indexOf('\n');
      const line = content.slice(end + 1);
      if (content.slice(0, end) !== payloadSha256(line)) return none;
      const value = JSON.parse(line) as SavedLaunchProofs & Record<string, unknown>;
      const { savedAt, text } = value;
      const time = `,"savedAt":${savedAt}}`;
      if (
        value.version !== RECEIPT_PROOF_VERSION ||
        value.platform !== this.platform ||
        value.store !== store ||
        value.root !== this.root ||
        value.home !== os.homedir() ||
        value.temp !== os.tmpdir() ||
        !((savedAt as number) <= Date.now()) ||
        !line.endsWith(time) ||
        !Array.isArray(text) ||
        !value.launches ||
        typeof value.launches !== 'object'
      )
        return none;
      for (const [id, saved] of Object.entries(value.launches)) {
        if (!DISPATCH_ID.test(id)) continue;
        try {
          launches.set(id, restoredLaunchProof(id, saved, text, this.platform));
        } catch {
          // Other proofs from the file still apply.
        }
      }
      return { launches, save: { file, sum: payloadSha256(`${line.slice(0, -time.length)}}`) } };
    } catch {
      return none;
    }
  }
  // Renews an old file of saved proofs. False means the held save has no regular file for these roots.
  renewLaunchProofs(roots: readonly string[], held: DispatchProofSave | null, store = this.storeIdentity()): boolean {
    if (!store || this.storeIdentity() !== store) throw new ReplacementRefused();
    if (!held || held.file !== this.launchProofFile(roots)) return false;
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    try {
      safePath(paths.dirname(held.file), this.platform);
      const stat = fs.lstatSync(held.file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return false;
      const now = Date.now();
      if (stat.mtimeMs < now - LAUNCH_PROOF_REFRESH_MS) fs.lutimesSync(held.file, now / 1000, now / 1000);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw error;
    }
  }
  // The call renews an equal file or makes one rename attempt. A file over the size limit keeps the held save.
  // A refused write or a replaced store throws.
  writeLaunchProofs(
    roots: readonly string[],
    proofs: ReadonlyMap<string, DispatchLaunchProof>,
    held: DispatchProofSave | null,
    store = this.storeIdentity(),
  ): DispatchProofSave | null {
    if (!store || this.storeIdentity() !== store) throw new ReplacementRefused();
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const file = this.launchProofFile(roots);
    const body = JSON.stringify({
      version: RECEIPT_PROOF_VERSION,
      platform: this.platform,
      store,
      root: this.root,
      home: os.homedir(),
      temp: os.tmpdir(),
      ...savedLaunchProofs(proofs),
    });
    const save = { file, sum: payloadSha256(body) };
    if (held?.sum === save.sum && this.renewLaunchProofs(roots, held, store)) return held;
    const line = `${body.slice(0, -1)},"savedAt":${Date.now()}}`;
    const header = `${payloadSha256(line)}\n`;
    if (Buffer.byteLength(line) + header.length > RECEIPT_CACHE_BYTES) return held;
    this.createCacheFolder(paths.dirname(file));
    writeFileAtomically(
      file,
      header + line,
      retryingReplace({ windowMs: 0 }),
      0o600,
      true,
      undefined,
      false,
      () => this.storeIdentity() === store,
    );
    const expired = Date.now() - LAUNCH_PROOF_FILE_AGE_MS;
    try {
      for (const name of fs.readdirSync(paths.dirname(file))) {
        const other = paths.join(paths.dirname(file), name);
        const stat = fs.lstatSync(other);
        if (other !== file && stat.isFile() && stat.mtimeMs < expired) fs.unlinkSync(other);
      }
    } catch {
      // Cleanup ends at the first error.
    }
    return save;
  }
  // Creates a folder of the cache that is absent. No part of its path is a link.
  private createCacheFolder(folder: string): void {
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const home = paths.dirname(this.root);
    safePath(home);
    for (const directory of [paths.join(home, 'cache'), folder]) {
      if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
      safePath(directory);
    }
  }
  // Reads the sessions that a launch names without verifying its records. A verified link always names these sessions,
  // because a record that fails verification gives no link. The producer writes each record once. Null stands for a launch
  // whose records do not answer yet, so only `relationship` can classify it. A launch whose two records keep the revision of
  // its row in `rows` answers without a read of them. A read that finds both sessions sets the row.
  async statedSessions(
    id: string,
    signal?: AbortSignal,
    rows?: Map<string, StatedLaunchRow>,
  ): Promise<DispatchStatedSessions | null> {
    const stat = (file: string) => fs.promises.lstat(file, { bigint: true }).catch(() => null);
    const directory = path.join(this.root, id);
    const files = ['receipt.json', 'accepted.json'].map((name) => path.join(directory, name));
    const read = async (file: string, found: fs.BigIntStats | null): Promise<unknown> => {
      if (!found?.isFile() || found.size > JSON_BYTES) throw new Error('The dispatch record is unavailable.');
      return JSON.parse(await fs.promises.readFile(file, { encoding: 'utf8', signal }));
    };
    try {
      const [receipt, accepted] = await Promise.all(files.map(stat));
      const revision =
        receipt?.ino && receipt.ctimeNs && accepted?.ino && accepted.ctimeNs
          ? [receipt, accepted].map((found) => `${found.ino}:${found.size}:${found.ctimeNs}`).join('/')
          : null;
      let row = rows?.get(id);
      if (!row || row.revision !== revision) {
        const launch = (await read(files[0], receipt)) as DispatchLaunch;
        const { standalone } = launch;
        if (!launch.requester || (launch.transport === 'standalone') !== !!standalone)
          return { requester: null, child: null, unsaved: false };
        const requester = launch.requester.id;
        const child = ((await read(files[1], accepted)) as { sessionId?: unknown }).sessionId;
        if (typeof requester !== 'string' || typeof child !== 'string') return null;
        row = { revision: revision ?? '', requester, child, cwd: standalone ? standalone.cwd : null };
        if (revision) rows?.set(id, row);
      }
      const { requester, child, cwd } = row;
      // A hosted link needs no saved verification.
      if (cwd === null) return { requester, child, unsaved: false };
      // The verification, the startup record and the working folder change without a change of the two records.
      const saved = await stat(this.relationshipCacheFile(id));
      const unsaved =
        !(saved && saved.mtimeNs >= receipt!.ctimeNs && saved.mtimeNs >= accepted!.ctimeNs) &&
        !!(await stat(path.join(directory, 'startup.json'))) &&
        !!(await stat(cwd));
      return { requester, child, unsaved };
    } catch {
      return null;
    }
  }
  // Callers publish completed verification separately from receipt discovery. The result holds the revision of each
  // saved verification that this call found equal before any write. The file kept that revision across the read and is
  // older than the write margin. A verification that this call writes gives none.
  checkpointRelationships(): Map<string, string> {
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const saved = new Map<string, string>();
    const latest = Date.now() - STORE_REVISION_MARGIN_MS;
    for (const [id, digest] of this.verifiedRelationships) {
      try {
        const file = this.relationshipCacheFile(id);
        try {
          const before = publishedEntryRevision(file);
          if (JSON.parse(read(file)) === digest) {
            if (before !== '-' && revisionQuiet(before, latest) && publishedEntryRevision(file) === before)
              saved.set(id, before);
            this.verifiedRelationships.delete(id);
            continue;
          }
        } catch {
          // Missing cache evidence requires a complete verification before publication.
        }
        this.lock(id, () => {
          try {
            if (JSON.parse(read(file)) === digest) return;
          } catch {
            // Publication requires a fresh equality check under the launch write lock.
          }
          this.createCacheFolder(paths.dirname(file));
          writeFileAtomically(file, JSON.stringify(digest), this.replace, 0o600, false);
        });
      } catch {
        // Unavailable cache storage leaves the verified relationship in memory.
        continue;
      }
      this.verifiedRelationships.delete(id);
    }
    return saved;
  }
  // Checks each part of a proof with one filesystem call per step and reads no file. After checking the real path and
  // saved verification, it checks the path states again. Both passes use one shared stat for each eligible ancestor.
  // A changed part, a link or a failed call breaks the proof. The read that follows decides on refusal.
  // An interrupted proof fails when the next request starts a new run.
  private *proves(
    id: string,
    proof: DispatchLaunchProof,
    shared: DispatchSharedStates,
    reader: RelationshipReader,
  ): RelationshipScan<boolean> {
    if (proof.real !== undefined && proof.saved === undefined) return false;
    const { run } = shared;
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const cwd = typeof proof.keyed === 'object' ? proof.keyed.cwd : undefined;
    const starts = [this.root, cwd, proof.ancestor].flatMap((file) =>
      file === undefined ? [] : [paths.resolve(file)],
    );
    const own = new Set([...starts, paths.join(this.root, id)]);
    const above = new Set<string>();
    for (const start of starts)
      for (let current = paths.dirname(start); !above.has(current); current = paths.dirname(current))
        above.add(current);
    // A failed call gives `!`, which no state equals.
    const observe = (work: () => string) =>
      reader.operation('checks', () => {
        try {
          return work();
        } catch {
          return '!';
        }
      });
    const shares = (file: string, state: string) => state.endsWith(':directory') && above.has(file) && !own.has(file);
    const observeState = (file: string) =>
      observe(() => {
        const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
        return stat?.isSymbolicLink() ? '!' : (relationshipRevision(stat ?? null) ?? '-');
      });
    for (const [file, state] of proof.states) {
      const common = shares(file, state);
      let current = common ? shared.states.get(file) : undefined;
      if (current === undefined) {
        current = yield* observeState(file);
        if (shared.run !== run) return false;
        if (common) shared.states.set(file, current);
      }
      if (current !== state) return false;
    }
    if (proof.real !== undefined && (yield* observe(() => fs.realpathSync.native(cwd!))) !== proof.real) return false;
    if (
      proof.saved !== undefined &&
      (yield* observe(() => publishedEntryRevision(this.relationshipCacheFile(id)))) !== proof.saved
    )
      return false;
    for (const [file, state] of proof.states) {
      if (shares(file, state)) continue;
      if ((yield* observeState(file)) !== state || shared.run !== run) return false;
    }
    return shared.run === run;
  }
  // The final step that a read of a launch gives for the current catalog while its proof holds, or null when only a
  // read can tell. The proof itself stays valid when a catalog row is missing.
  private provedStep(
    proof: DispatchLaunchProof,
    rows: readonly SessionFile[],
  ): Omit<DispatchRelationshipStep, keyof DispatchRelationshipAllowance> | null {
    const { identities, file, link } = proof;
    const keyed = proof.keyed ? { keyed: proof.keyed } : {};
    const absent = proof.absent ? { absent: proof.absent } : {};
    const requester = identities?.requester ?? proof.requester;
    if (requester && requesterRows(rows, requester).length !== 1) return { identities: { requester }, ...keyed };
    if (!identities) return { ...absent, ...keyed };
    const { child } = identities;
    if (!child) return null;
    const found = dispatchedRows(rows, { requester: identities.requester, child }, file, this.platform);
    if (typeof found === 'string') return { identities, stop: found, ...absent, ...keyed };
    if (!link) return null;
    return {
      identities,
      reference: dispatchReference(found, child, link),
      ...(proof.startup ? { startup: proof.startup } : {}),
      ...(proof.cache ? { cache: proof.cache } : {}),
      ...absent,
      ...keyed,
    };
  }
  // The first next call yields without reading. Each later call needs a remaining work allowance. A launch whose proof
  // holds gives its final step without a read.
  *relationship(
    id: string,
    catalog: readonly SessionFile[] | (() => readonly SessionFile[]),
    signal?: AbortSignal,
    growingTranscripts = false,
    proofs?: DispatchLaunchProofs,
  ): RelationshipScan<ClaudeDispatchSessionReference | null> {
    const reader = new RelationshipReader(signal, this.platform);
    // A growing transcript can change during the read that accepts it.
    if (growingTranscripts) reader.unprovable = true;
    try {
      const held = proofs?.proof(id);
      if (held && (yield* this.proves(id, held, proofs!.shared, reader))) {
        const step = this.provedStep(held, typeof catalog === 'function' ? catalog() : catalog);
        if (step) {
          yield { ...reader.progress, launchId: id, ...step, proof: held, proved: true };
          reader.progress = emptyRelationshipStep();
          return step.reference ?? null;
        }
      }
      const reference = yield* this.readRelationship(id, catalog, reader, growingTranscripts);
      const proof = reader.proof();
      yield {
        ...reader.progress,
        launchId: id,
        ...(reader.identities ? { identities: reader.identities } : {}),
        ...(reference ? { reference } : reader.stop ? { stop: reader.stop } : {}),
        ...(reference && reader.startup ? { startup: reader.startup } : {}),
        ...(reader.cache ? { cache: reader.cache } : {}),
        ...(reader.absent ? { absent: reader.absent } : {}),
        ...(reader.keyed ? { keyed: reader.keyed } : {}),
        ...(proof ? { proof } : {}),
      };
      reader.progress = emptyRelationshipStep();
      return reference;
    } catch {
      // An absent path is a state that a later scan can check. Any other failure, such as a refusal, needs the read
      // again.
      const proof = reader.missing ? reader.proof() : undefined;
      yield {
        ...reader.progress,
        launchId: id,
        ...(reader.identities ? { identities: reader.identities } : {}),
        ...(reader.stop ? { stop: reader.stop } : {}),
        ...(reader.refusal ? { refusal: { ...reader.refusal, launchId: id } } : {}),
        ...(reader.cache ? { cache: reader.cache } : {}),
        ...(reader.unread ? { unread: reader.unread } : {}),
        ...(reader.absent ? { absent: reader.absent } : {}),
        ...(reader.keyed ? { keyed: reader.keyed } : {}),
        ...(proof ? { proof } : {}),
      };
      return null;
    } finally {
      reader.dispose();
    }
  }
  // Each iterator is one epoch. New epochs revisit delayed bindings and changed catalog scope. `root` receives the names of
  // a complete listing. Without `read`, the iterator lists the root with one step for each entry and reads no launch. A
  // launch that `scope` skips gives one step that names it, after the listing records its names, and the iterator reads no
  // file of it. Its relationship cache entry stays.
  *relationships(
    catalog: readonly SessionFile[] | (() => readonly SessionFile[]),
    signal?: AbortSignal,
    root?: DispatchRootNames,
    read = true,
    scope?: DispatchReceiptScope,
  ): RelationshipScan<void> {
    const reader = new RelationshipReader(signal, this.platform);
    const launches = new Set<string>();
    const listed = new Map<string, string[]>();
    let directory: fs.Dir | undefined;
    const close = () => {
      if (directory) {
        directory.closeSync();
        directory = undefined;
      }
    };
    signal?.addEventListener('abort', close, { once: true });
    try {
      yield* reader.path(this.root);
      directory = yield* reader.operation('checks', () => {
        const opened = fs.opendirSync(this.root, { bufferSize: 1 });
        directory = opened;
        if (signal?.aborted) {
          close();
          throw new Error('The dispatch relationship scan stopped.');
        }
        return opened;
      });
      for (;;) {
        const entry = yield* reader.operation('entries', () => directory!.readSync());
        if (read) {
          yield reader.progress;
          reader.progress = emptyRelationshipStep();
        }
        if (!entry) break;
        const id = entry.name.split('.')[0];
        if (root && DISPATCH_ID.test(id))
          listed.set(id, [...(listed.get(id) ?? []), entry.isDirectory() ? `${entry.name}/` : entry.name]);
        if (!read || !entry.isDirectory() || !DISPATCH_ID.test(entry.name)) continue;
        launches.add(entry.name);
        if (scope?.skip(entry.name)) {
          yield { ...emptyRelationshipStep(), launchId: entry.name, skipped: true };
          continue;
        }
        yield* this.relationship(entry.name, catalog, signal, scope?.growingTranscripts, scope?.proofs);
      }
      if (root) {
        for (const [id, names] of listed) root.names.set(id, names.sort().join('\0'));
        root.complete = true;
      }
      yield reader.progress;
    } catch {
      yield {
        ...reader.progress,
        ...(reader.refusal ? { refusal: { ...reader.refusal, storeOpened: !!directory } } : {}),
      };
    } finally {
      signal?.removeEventListener('abort', close);
      close();
      reader.dispose();
    }
    if (read && !reader.refusal && !signal?.aborted) yield* this.pruneRelationshipCache(launches, signal);
  }
  private *pruneRelationshipCache(launches: ReadonlySet<string>, signal?: AbortSignal): RelationshipScan<void> {
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const cache = paths.dirname(this.relationshipCacheFile(''));
    const reader = new RelationshipReader(signal, this.platform);
    let directory: fs.Dir | undefined;
    const close = () => {
      if (directory) {
        directory.closeSync();
        directory = undefined;
      }
    };
    signal?.addEventListener('abort', close, { once: true });
    try {
      yield* reader.path(this.root, true);
      yield* reader.path(cache);
      directory = yield* reader.operation('checks', () => {
        const opened = fs.opendirSync(cache, { bufferSize: 1 });
        directory = opened;
        if (signal?.aborted) {
          close();
          throw new Error('The dispatch relationship scan stopped.');
        }
        return opened;
      });
      for (;;) {
        const entry = yield* reader.operation('entries', () => directory!.readSync());
        if (!entry) break;
        const id = entry.name.slice(0, -5);
        if (!entry.isFile() || !entry.name.endsWith('.json') || !DISPATCH_ID.test(id) || launches.has(id)) continue;
        if (yield* reader.stat(paths.join(this.root, id))) continue;
        yield* reader.operation('checks', () => fs.unlinkSync(paths.join(cache, entry.name)));
        this.verifiedRelationships.delete(id);
      }
    } catch {
      // Later discovery retries unavailable cache cleanup without refusing receipt evidence.
    } finally {
      signal?.removeEventListener('abort', close);
      close();
      reader.dispose();
    }
    yield reader.progress;
  }
  private *readRelationship(
    id: string,
    catalog: readonly SessionFile[] | (() => readonly SessionFile[]),
    reader: RelationshipReader,
    growingTranscripts: boolean,
  ): RelationshipScan<ClaudeDispatchSessionReference | null> {
    validId(id);
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    const directory = paths.join(this.root, id);
    const file = paths.join(directory, 'receipt.json');
    // A root entry publishes the anchor and each binding. A read or parse of such a file that throws names that entry,
    // unless the read was refused. Its revision holds the entry and the binding file `inner`, so a change of either one
    // shows. A check of the anchor after its parse returns no link and names nothing.
    const published = function* <T>(
      name: string,
      read: () => RelationshipScan<T>,
      inner?: string,
    ): RelationshipScan<T> {
      try {
        return yield* read();
      } catch (error) {
        if (reader.missing) reader.absent = [...(reader.absent ?? []), name];
        else if (!reader.refusal) {
          const revisions: string[] = [];
          for (const file of [paths.join(paths.dirname(directory), name), ...(inner ? [inner] : [])])
            revisions.push(yield* reader.operation('checks', () => publishedEntryRevision(file)));
          reader.unread = { name, revision: revisions.join('\0') };
        }
        throw error;
      }
    };
    const anchor = yield* published(`${id}.json`, function* () {
      return JSON.parse(yield* reader.read(paths.join(paths.dirname(directory), `${id}.json`))) as Anchor;
    });
    const text = yield* reader.read(file);
    const folder = yield* reader.stat(directory);
    const receipt = yield* reader.stat(file);
    if (
      !folder?.isDirectory() ||
      !receipt ||
      anchor.launchId !== id ||
      !equalIdentity(anchor.directory, { dev: String(folder.dev), ino: String(folder.ino) }) ||
      !equalIdentity(anchor.receipt, { dev: String(receipt.dev), ino: String(receipt.ino) }) ||
      payloadSha256(text) !== anchor.sha256
    )
      return null;
    const launch = JSON.parse(text) as DispatchLaunch;
    const options = launch.standalone;
    const { hosted } = launch;
    // The anchor binds the receipt text, so what the checks below find never changes for this launch.
    reader.keyed = 'never';
    if (
      launch.launchId !== id ||
      !/^[a-f0-9]{24}$/.test(launch.origin) ||
      !['hosted', 'standalone'].includes(launch.transport) ||
      (launch.transport === 'standalone') !== !!options ||
      !launch.requester ||
      !DISPATCH_ID.test(launch.requester.id) ||
      !['claude', 'codex'].includes(launch.requester.provider) ||
      (options && (!['claude', 'codex'].includes(options.provider) || typeof options.agentRun !== 'boolean'))
    )
      return null;
    const written = (options ?? hosted)?.cwd;
    reader.keyed = typeof written === 'string' && paths.isAbsolute(written) ? { cwd: written } : undefined;
    const requester = { agent: launch.requester.provider, sessionId: launch.requester.id };
    const sessions = () => (typeof catalog === 'function' ? catalog() : catalog);
    // The catalog lookup needs one row for the requester, so the read ends here without one. The final step names the
    // requester, and a later catalog that changes its rows reads the launch again.
    if (requesterRows(sessions(), requester).length !== 1) {
      reader.identities = { requester };
      return null;
    }
    reader.requester = requester;
    const binding = (kind: 'accepted' | 'startup') =>
      published(`${id}.${kind}.json`, () => bound(kind), paths.join(directory, `${kind}.json`));
    const bound = function* (kind: 'accepted' | 'startup'): RelationshipScan<Record<string, unknown>> {
      const boundFile = paths.join(directory, `${kind}.json`);
      const boundText = yield* reader.read(boundFile);
      const witness = JSON.parse(yield* reader.read(paths.join(paths.dirname(directory), `${id}.${kind}.json`)));
      const stat = yield* reader.stat(boundFile);
      const value = JSON.parse(boundText);
      if (
        !stat ||
        witness.launchId !== id ||
        witness.sha256 !== payloadSha256(boundText) ||
        !equalIdentity(witness.identity, { dev: String(stat.dev), ino: String(stat.ino) }) ||
        value.launchId !== id
      )
        throw new Error('The committed dispatch identity changed.');
      return value;
    };
    if (!options) {
      const accepted = yield* binding('accepted');
      if (
        !['claude', 'codex'].includes(accepted.provider as string) ||
        typeof accepted.sessionId !== 'string' ||
        !DISPATCH_ID.test(accepted.sessionId) ||
        !Number.isSafeInteger(accepted.submissionId) ||
        (accepted.submissionId as number) < 1
      )
        return null;
      // The window that hosts a session takes its ID from the running agent. So the binding needs no startup evidence, and
      // the catalog rows alone decide the rest.
      const child = { agent: accepted.provider as 'claude' | 'codex', sessionId: accepted.sessionId };
      reader.identities = { requester, child };
      const lookup = () => dispatchedRows(sessions(), { requester, child }, undefined, this.platform);
      let current = lookup();
      if (typeof current !== 'string') {
        yield* reader.recheck();
        current = lookup();
      }
      if (typeof current === 'string') {
        reader.stop = current;
        return null;
      }
      const agentRun = hosted?.agentRun;
      reader.link = {
        name: typeof hosted?.name === 'string' ? hosted.name : null,
        owned: agentRun === false,
        ...(typeof agentRun === 'boolean' ? {} : { ownerUnknown: true as const }),
        ...reservationTime(launch, receipt),
      };
      return dispatchReference(current, child, reader.link);
    }
    const refusals = [`${id}.startup-refused.json`, `${id}.startup-refused.accepting.json`];
    for (const refused of [
      paths.join(directory, 'startup-refused.json'),
      ...refusals.map((name) => paths.join(this.root, name)),
    ])
      if (yield* reader.stat(refused)) return null;
    // A refusal that a writer publishes after this check adds one of these names to the root.
    reader.absent = refusals;
    const accepted = yield* binding('accepted');
    if (
      accepted.provider !== options.provider ||
      typeof accepted.sessionId !== 'string' ||
      !DISPATCH_ID.test(accepted.sessionId) ||
      accepted.submissionId !== 1 ||
      accepted.nativeTurnId !== null ||
      (options.sessionHint !== null && options.sessionHint !== accepted.sessionId)
    )
      return null;
    // Either provider needs the producer's durable opening, including older accepted bindings.
    const startup = (yield* binding('startup')) as unknown as StandaloneStartup;
    if (
      ![startup.file, startup.ancestor, startup.cwd].every(
        (value) => typeof value === 'string' && paths.isAbsolute(value),
      ) ||
      ![startup.identity, startup.directory].every((value) => typeof value === 'string' && /^\d+:\d+$/.test(value)) ||
      !Number.isSafeInteger(startup.bytes) ||
      startup.bytes < 1 ||
      startup.bytes > 49 * 1024 * 1024 ||
      !TOKEN.test(startup.sha256)
    )
      return null;
    // The receipt check reads plain transcripts only. A compressed child transcript counts as missing.
    if (isCompressedRollout(startup.file)) return null;
    const child = { agent: options.provider, sessionId: accepted.sessionId };
    reader.identities = { requester, child };
    reader.file = startup.file;
    const lookup = () => dispatchedRows(sessions(), { requester, child }, startup.file, this.platform);
    const scoped = lookup();
    if (typeof scoped === 'string') {
      reader.stop = scoped;
      return null;
    }
    reader.stop = 'path';
    reader.ancestor = startup.ancestor;
    yield* reader.path(startup.ancestor);
    const ancestor = yield* reader.stat(startup.ancestor);
    if (!ancestor?.isDirectory() || `${ancestor.dev}:${ancestor.ino}` !== startup.directory) return null;
    // Bind retained cwd agreement to the exact receipt, witnesses, bindings and their physical identities.
    const verification = payloadSha256(JSON.stringify([this.platform, [...reader.revisions], [...reader.digests]]));
    const cwdPresent = yield* reader.stat(options.cwd);
    if (!cwdPresent) reader.cache = true;
    yield* reader.path(options.cwd, !cwdPresent);
    if (cwdPresent) {
      const cwd = yield* reader.operation('checks', () => fs.realpathSync.native(options.cwd));
      reader.real = cwd;
      if (cwd !== startup.cwd) return null;
    } else if (this.verifiedRelationships.get(id) === verification) {
      // Only this object holds that verification, so no file of the read shows it.
      reader.unprovable = true;
    } else {
      const retained = JSON.parse(yield* reader.read(this.relationshipCacheFile(id)));
      if (retained !== verification) return null;
    }
    reader.stop = 'opening';
    if (growingTranscripts) reader.growing = startup.file;
    // An append keeps the opening and a rewrite does not, so a transcript that changed during one read gets another. The
    // last read accepts a change without another read, so a transcript that never rests still links.
    for (let reads = 0; reads < GROWING_OPENING_READS && (!reads || reader.grew); reads++) {
      reader.grew = false;
      yield* reader.read(startup.file, startup);
      yield* reader.recheck();
    }
    const current = lookup();
    if (reader.signal?.aborted || typeof current === 'string') return null;
    if (cwdPresent) this.verifiedRelationships.set(id, verification);
    const opened = reader.revisions.get(startup.file);
    if (opened) reader.startup = { file: startup.file, revision: opened };
    reader.link = { name: options.name, owned: !options.agentRun, ...reservationTime(launch, receipt) };
    return dispatchReference(current, child, reader.link);
  }
  // Joined instruction text becomes `instructions.md` in the launch folder, and the saved worker arguments pass it to
  // Claude. The receipt holds its path and not its text. Only a standalone launch takes joined text.
  reserve(input: ReservationInput & { standalone: StandaloneOptions }, joinedInstructions?: string): DispatchLaunch;
  reserve(input: ReservationInput): DispatchLaunch;
  reserve(input: ReservationInput, joinedInstructions?: string): DispatchLaunch {
    if (
      !/^[a-f0-9]{24}$/.test(input.origin) ||
      !TOKEN.test(input.promptSha256) ||
      (input.requester &&
        (!DISPATCH_ID.test(input.requester.id) || !['claude', 'codex'].includes(input.requester.provider)))
    )
      throw new Error('The dispatch origin or requester is invalid.');
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    safePath(this.root);
    if (input.standalone?.logAlias) {
      const alias = input.standalone.logAlias;
      if (!outsideDispatchStorage(canonicalToolPath(this.root), canonicalToolPath(alias)))
        throw new Error('A log alias must stay outside private dispatch storage.');
      safePath(path.dirname(alias));
      if (fs.existsSync(alias)) {
        safePath(alias);
        if (!fs.lstatSync(alias).isFile()) throw new Error('A log alias must name a regular file.');
      }
    }
    if (input.alias) {
      if (input.standalone?.logAlias && canonicalToolPath(input.alias) === canonicalToolPath(input.standalone.logAlias))
        throw new Error('Choose separate paths for the log and final report.');
      if (
        !path.isAbsolute(input.alias) ||
        !outsideDispatchStorage(canonicalToolPath(this.root), canonicalToolPath(input.alias))
      )
        throw new Error('A report alias must stay outside private dispatch storage.');
      safePath(path.dirname(input.alias));
      for (let parent = fs.realpathSync.native(path.dirname(input.alias)); ; parent = path.dirname(parent)) {
        if (equalIdentity(identity(parent), identity(this.root)))
          throw new Error('A report alias must stay outside private dispatch storage.');
        if (parent === path.dirname(parent)) break;
      }
      if (fs.existsSync(input.alias)) {
        safePath(input.alias);
        if (!fs.lstatSync(input.alias).isFile()) throw new Error('A report alias must name a regular file.');
      }
    }
    const launchId = this.newLaunchId();
    if (!DISPATCH_ID.test(launchId)) throw new Error('The launch identifier is invalid.');
    const directory = path.join(this.root, launchId);
    const instructions =
      input.standalone && joinedInstructions !== undefined
        ? { file: path.join(directory, 'instructions.md'), text: joinedInstructions }
        : null;
    const launch: DispatchLaunch = {
      ...input,
      ...(input.standalone
        ? {
            standalone: {
              ...input.standalone,
              ...(instructions
                ? { args: [...input.standalone.args, APPEND_SYSTEM_PROMPT_FILE, instructions.file] }
                : {}),
              ...(input.standalone.logAlias
                ? { logAliasParent: identity(fs.realpathSync.native(path.dirname(input.standalone.logAlias))) }
                : {}),
            },
          }
        : {}),
      ...(input.alias ? { aliasParent: identity(fs.realpathSync.native(path.dirname(input.alias))) } : {}),
      launchId,
      transport: input.transport ?? 'hosted',
      ...(this.reservationClock ? { reservedAt: this.reservationClock() } : {}),
    };
    const receipt = JSON.stringify(launch);
    if (Buffer.byteLength(receipt) > JSON_BYTES)
      throw new Error('The launch settings are too large for one dispatch receipt. Reduce the selected configuration.');
    this.checkStatusEnvelope(
      launch,
      launch.standalone
        ? {
            supervisor: { pid: Number.MAX_SAFE_INTEGER, token: 'f'.repeat(64) },
            worker: {
              pid: Number.MAX_SAFE_INTEGER,
              command: launch.standalone.command,
              argsSha256: 'f'.repeat(64),
              commandLineSha256: 'f'.repeat(64),
              startedAt: '9999-12-31T23:59:59.9999999+00:00',
            },
            sessionId: 'f'.repeat(36),
            exitCode: Number.MIN_SAFE_INTEGER,
            signal: 'SIGTERM',
            monitor: 'unavailable',
            reason: 'The original worker output is unavailable. No worker was restarted.',
          }
        : null,
    );
    fs.mkdirSync(directory, { mode: 0o700 });
    if (instructions) {
      safePath(directory);
      const fd = fs.openSync(instructions.file, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, instructions.text, 'utf8');
      } catch (error) {
        // The empty launch folder stays, because no write removes a store entry. The partial file that this call
        // created goes.
        try {
          fs.closeSync(fd);
          fs.rmSync(instructions.file, { force: true });
        } catch {
          /* The write error explains the refusal. */
        }
        throw error;
      }
      fs.closeSync(fd);
    }
    exclusive(path.join(directory, 'receipt.json'), receipt);
    const anchor: Anchor = {
      launchId,
      directory: identity(directory),
      receipt: identity(path.join(directory, 'receipt.json')),
      sha256: payloadSha256(receipt),
    };
    exclusive(path.join(this.root, `${launchId}.json`), JSON.stringify(anchor));
    exclusive(path.join(directory, 'state.json'), JSON.stringify({ launchId, events: [] }));
    return launch;
  }
  launch(id: string): DispatchLaunch {
    validId(id);
    const anchor = JSON.parse(read(path.join(this.root, `${id}.json`))) as Anchor;
    const directory = path.join(this.root, id);
    const file = path.join(directory, 'receipt.json');
    const text = read(file);
    if (
      anchor.launchId !== id ||
      !equalIdentity(anchor.directory, identity(directory)) ||
      !equalIdentity(anchor.receipt, identity(file)) ||
      payloadSha256(text) !== anchor.sha256
    )
      throw new Error('The authoritative dispatch receipt was replaced.');
    const launch = JSON.parse(text) as DispatchLaunch;
    if (
      launch.launchId !== id ||
      !['hosted', 'standalone'].includes(launch.transport) ||
      !/^[a-f0-9]{24}$/.test(launch.origin)
    )
      throw new Error('The dispatch receipt identity is invalid.');
    return launch;
  }
  input(id: string, text?: string): string {
    const launch = this.launch(id);
    const file = this.file(id, 'prompt.txt');
    if (text !== undefined) {
      if (Buffer.byteLength(text) > 48 * 1024 || payloadSha256(text) !== launch.promptSha256)
        throw new Error('The dispatch prompt does not match its receipt.');
      exclusive(file, text);
    }
    const saved = read(file);
    if (payloadSha256(saved) !== launch.promptSha256) throw new Error('The dispatch prompt changed.');
    return saved;
  }
  artifact(
    id: string,
    name:
      | 'source-paths.bin'
      | 'stdout.log'
      | 'stderr.log'
      | 'worker.log'
      | 'native.log'
      | 'native-source.log'
      | 'native.md'
      | 'instructions.md'
      | 'attend.sh'
      | 'output-owner.json'
      | 'capture.json'
      | 'capture-queue.log',
  ): string {
    this.launch(id);
    return this.file(id, name);
  }
  private captureSourceFiles(id: string, aliasByteBudget: number, options: StandaloneOptions) {
    const alias = options.logAlias!;
    const checkpoint = this.file(id, 'capture.json');
    const marker = this.artifact(id, 'worker.log');
    const load = () => {
      this.launch(id);
      const state = JSON.parse(readChanging(checkpoint)) as SourceCaptureState;
      if (!state.sourceFiles || !Number.isSafeInteger(state.bytes) || state.bytes < 0)
        throw new Error('The saved log position is unavailable.');
      safePath(marker);
      if (!equalIdentity(state.raw, identity(marker))) throw new Error('The captured worker output was replaced.');
      const sources = Object.entries(state.sources);
      const ends: Partial<Record<CaptureSource, number>> = {};
      if (state.pending !== undefined) {
        if (!Array.isArray(state.pending) || !state.pending.length)
          throw new Error('The saved log position is unavailable.');
        for (const slice of state.pending) {
          if (slice.offset <= (ends[slice.name] ?? state.sources[slice.name]?.offset ?? 0))
            throw new Error('The saved log position is unavailable.');
          ends[slice.name] = slice.offset;
          sources.push([slice.name, slice]);
        }
      }
      if (state.records !== undefined) {
        const { read, end, ends: queued } = state.records;
        if (
          !state.pending ||
          !Number.isSafeInteger(read) ||
          !Number.isSafeInteger(end) ||
          read < 0 ||
          end < read ||
          read % QUEUE_RECORD_BYTES ||
          end % QUEUE_RECORD_BYTES ||
          typeof queued !== 'object' ||
          !queued
        )
          throw new Error('The saved log position is unavailable.');
        // Records already moved into `pending` can share their channel's last position with it.
        for (const [name, offset] of Object.entries(queued) as [CaptureSource, number][]) {
          if (
            (name !== 'stdout.log' && name !== 'stderr.log') ||
            !Number.isSafeInteger(offset) ||
            offset < (ends[name] ?? state.sources[name]?.offset ?? 0)
          )
            throw new Error('The saved log position is unavailable.');
          ends[name] = offset;
        }
      }
      // Each channel is read once, however many queued slices it has.
      const stats = new Map<string, fs.BigIntStats>();
      for (const [name, cursor] of sources) {
        if (name !== 'stdout.log' && name !== 'stderr.log') throw new Error('The log source is invalid.');
        let stat = stats.get(name);
        if (!stat) {
          const file = this.file(id, name);
          safePath(file);
          stat = fs.statSync(file, { bigint: true });
          stats.set(name, stat);
        }
        if (
          !stat.isFile() ||
          `${stat.dev}:${stat.ino}` !== cursor.identity ||
          !Number.isSafeInteger(cursor.offset) ||
          cursor.offset < 0 ||
          stat.size < BigInt(cursor.offset)
        )
          throw new Error('The original worker output was replaced or truncated.');
      }
      return state;
    };
    load();
    // A transient checkpoint or queue file failure keeps the previous checkpoint, and the caller retries.
    const transient = <T>(operation: () => T): T => {
      try {
        return operation();
      } catch (cause) {
        if (!TRANSIENT_FAULTS.includes((cause as NodeJS.ErrnoException).code ?? '')) throw cause;
        throw Object.assign(new Error('The requested log is temporarily unavailable.', { cause }), { code: 'EPERM' });
      }
    };
    const save = (state: SourceCaptureState) =>
      transient(() => writeFileAtomically(checkpoint, JSON.stringify(state), this.replace, 0o600, false));
    const openAlias = (state: SourceCaptureState) => {
      if (!state.alias) return null;
      try {
        safePath(alias);
        if (
          !equalIdentity(options.logAliasParent!, identity(fs.realpathSync.native(path.dirname(alias)))) ||
          !equalIdentity(state.alias, identity(alias))
        )
          return null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof DispatchPathRedirected) return null;
        throw error;
      }
      const fd = fs.openSync(alias, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const stat = fs.fstatSync(fd, { bigint: true });
        if (
          !stat.isFile() ||
          !equalIdentity(state.alias, { dev: String(stat.dev), ino: String(stat.ino) }) ||
          stat.size < BigInt(state.aliasBytes ?? 0)
        ) {
          fs.closeSync(fd);
          return null;
        }
        return fd;
      } catch (error) {
        fs.closeSync(fd);
        throw error;
      }
    };
    const queueFile = this.file(id, 'capture-queue.log');
    const openQueue = (flags: number) => {
      safePath(path.dirname(queueFile));
      if (fs.existsSync(queueFile)) safePath(queueFile);
      const fd = fs.openSync(queueFile, flags | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
      if (!fs.fstatSync(fd).isFile()) {
        fs.closeSync(fd);
        throw new Error('The saved log position is unavailable.');
      }
      return fd;
    };
    // Reads `count` records from `position`, as far as the file reaches. An unreadable record reads as null.
    const readQueue = (position: number, count: number) =>
      transient(() => {
        const buffer = Buffer.alloc(count * QUEUE_RECORD_BYTES);
        const fd = openQueue(fs.constants.O_RDONLY);
        let read = 0;
        try {
          while (read < buffer.length) {
            const bytes = fs.readSync(fd, buffer, read, buffer.length - read, position + read);
            if (!bytes) break;
            read += bytes;
          }
        } finally {
          fs.closeSync(fd);
        }
        return Array.from({ length: Math.floor(read / QUEUE_RECORD_BYTES) }, (_, index): PendingSlice | null => {
          const start = index * QUEUE_RECORD_BYTES;
          const body = buffer.subarray(start, start + QUEUE_BODY_BYTES);
          if (
            buffer[start + QUEUE_RECORD_BYTES - 1] !== 0x0a ||
            buffer.toString('latin1', start + QUEUE_BODY_BYTES, start + QUEUE_RECORD_BYTES - 1) !== queueSum(body)
          )
            return null;
          try {
            const slice = JSON.parse(body.toString('utf8')) as PendingSlice;
            if (
              (slice?.name === 'stdout.log' || slice?.name === 'stderr.log') &&
              Number.isSafeInteger(slice.offset) &&
              typeof slice.identity === 'string'
            )
              return { name: slice.name, offset: slice.offset, identity: slice.identity };
          } catch {
            /* The caller decides what an unreadable record means. */
          }
          return null;
        });
      });
    // A new queue truncates the file, so a record that stops partway never lies over a complete older one.
    const appendQueue = (position: number, slices: readonly PendingSlice[], truncate: boolean) =>
      transient(() => {
        const records = slices.map((slice) => {
          const body = Buffer.from(JSON.stringify(slice).padEnd(QUEUE_BODY_BYTES));
          return Buffer.concat([body, Buffer.from(`${queueSum(body)}\n`)]);
        });
        if (records.some((record) => record.length !== QUEUE_RECORD_BYTES))
          throw new Error('The saved log position is unavailable.');
        const fd = openQueue(fs.constants.O_WRONLY | fs.constants.O_CREAT | (truncate ? fs.constants.O_TRUNC : 0));
        try {
          records.forEach((record, index) => {
            for (let written = 0; written < record.length;) {
              const at = position + index * QUEUE_RECORD_BYTES + written;
              const count = fs.writeSync(fd, record, written, record.length - written, at);
              if (!count) throw new Error('The saved log position is unavailable.');
              written += count;
            }
          });
        } finally {
          fs.closeSync(fd);
        }
      });
    // Output past the last boundary on record has no known place after the boundaries that an ended capture observed
    // and did not write, or after a queue record that stops partway or fails its checksum. The marker stays.
    const lostFile = this.file(id, 'capture-write.lost');
    const orderLost = () => marked(lostFile);
    const loseOrder = () => mark(lostFile, '');
    const queuedEnd = (state: SourceCaptureState, name: PendingSlice['name']) => {
      let offset = state.sources[name]?.offset ?? 0;
      for (const slice of state.pending ?? []) if (slice.name === name) offset = slice.offset;
      return Math.max(offset, state.records?.ends[name] ?? 0);
    };
    // Records past the saved end are boundaries that a capture wrote before a save that never happened, because the
    // capture ended or its save failed. They keep their file order ahead of later output, as far as `limit`.
    // A complete record that does not pass its channel's queued end is left from a queue that drained, and ends them.
    // A record that stops partway or fails its checksum ends them and leaves the order of later output unknown.
    const unsaved = (state: SourceCaptureState, limit = Infinity) => {
      const end = state.records?.end ?? 0;
      const stat = transient(() => fs.statSync(queueFile, { throwIfNoEntry: false }));
      const size = Math.min(stat?.size ?? 0, limit);
      const ends = { 'stdout.log': queuedEnd(state, 'stdout.log'), 'stderr.log': queuedEnd(state, 'stderr.log') };
      const slices: PendingSlice[] = [];
      // The first read takes one record, so a record left from a drained queue costs one record. Each later read doubles.
      for (let position = end, count = 1; position < size; count *= 2) {
        const records = readQueue(position, Math.min(count, Math.ceil((size - position) / QUEUE_RECORD_BYTES)));
        if (!records.length) {
          loseOrder();
          return slices;
        }
        for (const slice of records) {
          if (!slice) {
            loseOrder();
            return slices;
          }
          if (slice.offset <= ends[slice.name]) return slices;
          ends[slice.name] = slice.offset;
          slices.push(slice);
          position += QUEUE_RECORD_BYTES;
        }
      }
      return slices;
    };
    // Each boundary follows its own record in the queue file. A boundary in the last slice's channel extends that
    // slice, and other boundaries start a slice, while the checkpoint has room. Later records wait in the file.
    const enqueue = (state: SourceCaptureState, slice: PendingSlice) => {
      const pending = state.pending!;
      const records = (state.records ??= { read: 0, end: 0, ends: {} });
      const waiting = records.read < records.end;
      records.end += QUEUE_RECORD_BYTES;
      records.ends[slice.name] = slice.offset;
      if (waiting) return;
      const last = pending[pending.length - 1];
      if (pending.length > 1 && last.name === slice.name) last.offset = slice.offset;
      else if (pending.length < PENDING_SLICES) pending.push({ ...slice });
      else return;
      records.read = records.end;
    };
    // Queue file records move into the checkpoint in file order as its slices publish.
    const refill = (state: SourceCaptureState) => {
      const records = state.records;
      if (!records) return;
      const pending = (state.pending ??= []);
      const count = Math.min(PENDING_SLICES - pending.length, (records.end - records.read) / QUEUE_RECORD_BYTES);
      if (count <= 0) return;
      const slices = readQueue(records.read, count);
      if (slices.length < count) throw new Error('The saved log position is unavailable.');
      for (const slice of slices) {
        if (!slice) throw new Error('The saved log position is unavailable.');
        const last = pending[pending.length - 1];
        if (pending.length > 1 && last.name === slice.name) last.offset = slice.offset;
        else pending.push(slice);
      }
      records.read += count * QUEUE_RECORD_BYTES;
    };
    // Boundaries that a failed queue file write did not keep, in arrival order, and the position where they start.
    // The next deferral writes them first. Until then this capture keeps the write lock, so no other capture
    // publishes output that follows them.
    let held: PendingSlice[] = [];
    let heldAt = 0;
    const hold: LockHold = { keep: () => held.length > 0 };
    const capture = {
      // The route that initialization selected from the accepted checkpoint.
      get sourceFiles() {
        return true as const;
      },
      delivered: () => load().aliasBytes ?? 0,
      pendingSources: () => load().pending ?? [],
      // Output that arrives behind an unpublished slice joins its queue, so recovery keeps the arrival order of both channels.
      // Each limit queues at most `limit` bytes past the channel's queued end, and never past `end`.
      // All channels join in one checkpoint write.
      defer: (limits: readonly (readonly [name: 'stdout.log' | 'stderr.log', limit: number, end?: number])[]) =>
        this.lock(
          id,
          () => {
            const state = load();
            if (!state.pending) {
              if (!held.length) return;
              // The saved queue drained while the boundaries waited, so they start a new queue file.
              heldAt = 0;
              state.pending = [];
            }
            const stats = new Map<string, fs.BigIntStats>();
            const source = (name: PendingSlice['name']) => {
              let stat = stats.get(name);
              if (!stat) {
                const file = this.artifact(id, name);
                safePath(file);
                stat = fs.statSync(file, { bigint: true });
                const committed = state.sources[name];
                if (!stat.isFile() || (committed && committed.identity !== `${stat.dev}:${stat.ino}`))
                  throw new Error('The original worker output was replaced or truncated.');
                stats.set(name, stat);
              }
              return stat;
            };
            const boundaries = unsaved(state, held.length ? heldAt : Infinity);
            const written = boundaries.length;
            const ends = { 'stdout.log': queuedEnd(state, 'stdout.log'), 'stderr.log': queuedEnd(state, 'stderr.log') };
            for (const slice of boundaries) ends[slice.name] = slice.offset;
            let lookup: unknown;
            let lost = false;
            try {
              lost = orderLost();
            } catch (error) {
              lookup = error;
            }
            // Held boundaries past a lost boundary have no known place either.
            for (const slice of lost ? [] : held)
              if (slice.offset > ends[slice.name]) {
                boundaries.push(slice);
                ends[slice.name] = slice.offset;
              }
            for (const slice of boundaries) {
              const stat = source(slice.name);
              if (slice.identity !== `${stat.dev}:${stat.ino}`)
                throw new Error('The original worker output was replaced or truncated.');
            }
            // Output past a lost boundary joins no queue.
            for (const [name, limit, end = Infinity] of lost ? [] : limits) {
              if (limit <= 0) continue;
              const stat = source(name);
              const offset = Math.min(Number(stat.size), ends[name] + limit, end);
              if (offset > ends[name]) {
                boundaries.push({ name, offset, identity: `${stat.dev}:${stat.ino}` });
                ends[name] = offset;
              }
            }
            held = boundaries.slice(written);
            if (held.length) heldAt = (state.records?.end ?? 0) + written * QUEUE_RECORD_BYTES;
            // A lookup that fails leaves the order unknown. The new boundaries wait in `held` with the write lock, ahead
            // of later output, until a later lookup settles it.
            // oxlint-disable-next-line typescript/only-throw-error -- Rethrows the caught value unchanged.
            if (lookup) throw lookup;
            if (!boundaries.length) return;
            // The queue file names each boundary before the checkpoint does, so the next capture finds the boundaries
            // of a save that never happened.
            if (held.length) appendQueue(heldAt, held, !state.records && !written);
            held = [];
            for (const slice of boundaries) enqueue(state, slice);
            save(state);
          },
          'capture-write',
          hold,
          true,
        ),
      cursor: (name: CaptureSource): CaptureCursor => ({ ...(load().sources[name] ?? { offset: 0, identity: '' }) }),
      write: (bytes: Buffer, name?: CaptureSource, cursor?: CaptureCursor) =>
        this.lock(
          id,
          () => {
            const state = load();
            if (!name || name === 'native-source.log' || !cursor || bytes.length > aliasByteBudget)
              throw new Error('The requested log exceeds its byte allowance or has no output file.');
            const file = this.artifact(id, name);
            safePath(file);
            const stat = fs.statSync(file, { bigint: true });
            if (!stat.isFile() || `${stat.dev}:${stat.ino}` !== cursor.identity || stat.size < BigInt(cursor.offset))
              throw new Error('The original worker output was replaced or truncated.');
            const committed = state.sources[name];
            const start = cursor.offset - bytes.length;
            if (
              !Number.isSafeInteger(cursor.offset) ||
              start < 0 ||
              start > (committed?.offset ?? 0) ||
              (committed && committed.identity !== cursor.identity)
            )
              throw new Error('The original worker output position changed.');
            if (committed && cursor.offset <= committed.offset) {
              Object.assign(cursor, committed);
              return;
            }
            bytes = bytes.subarray(Math.max(0, (committed?.offset ?? 0) - start));
            const queue = (state.pending ??= []);
            const queued = queue.length > 0;
            if (queued) {
              if (queue[0].name !== name || cursor.offset > queue[0].offset) throw new CapturePublicationPending();
            } else {
              // Output outside the saved queue waits until a deferral writes the held boundaries.
              if (held.length) throw new CapturePublicationPending();
              if (orderLost()) throw new Error('The requested log is incomplete. Private output remains available.');
              // Save the slice's position before alias publication can fail.
              queue.push({ name, ...cursor });
              save(state);
            }
            // The next slices are read before alias publication, so a record that cannot be read leaves this slice
            // unpublished and the checkpoint unchanged.
            if (cursor.offset === queue[0].offset) {
              queue.shift();
              refill(state);
            }
            // Boundaries that another capture wrote and did not save follow the drained queue.
            if (queued && !queue.length) for (const slice of unsaved(state)) enqueue(state, slice);
            if (!queue.length) {
              delete state.pending;
              delete state.records;
            }
            let fd: number | null = null;
            try {
              fd = openAlias(state);
              if (fd !== null) {
                let written = 0;
                while (written < bytes.length) {
                  const count = fs.writeSync(fd, bytes, written, bytes.length - written, state.bytes + written);
                  if (!count) throw new Error('The requested log write is incomplete.');
                  written += count;
                }
                state.aliasBytes = state.bytes + written;
              } else state.alias = null;
            } catch (cause) {
              // The saved pending slice keeps its position ahead of later channel output.
              throw new CapturePublicationPending(cause);
            } finally {
              if (fd !== null) fs.closeSync(fd);
            }
            state.bytes += bytes.length;
            state.sources[name] = { ...cursor };
            save(state);
            // The checkpoint names no position in the queue file of a drained queue.
            if (queued && !state.pending)
              try {
                safePath(path.dirname(queueFile));
                fs.rmSync(queueFile, { force: true });
              } catch {
                /* A record left behind does not pass its channel's queued end, and the next queue truncates it. */
              }
          },
          'capture-write',
          hold,
        ),
      flushAlias: () => {
        const state = load();
        // A failed checkpoint can leave an alias tail that the next source slice will overwrite.
        if (!state.alias) return false;
        try {
          safePath(alias);
          if (equalIdentity(state.alias, identity(alias)) && fs.statSync(alias).size === (state.aliasBytes ?? 0))
            return false;
        } catch {
          /* The locked check below decides whether the alias remains available. */
        }
        return this.lock(
          id,
          () => {
            const current = load();
            let fd: number | null;
            try {
              fd = openAlias(current);
            } catch {
              // An alias that cannot be opened now, such as one denied or swapped for a link, keeps its tail for a retry.
              return true;
            }
            if (fd !== null) {
              try {
                fs.ftruncateSync(fd, current.aliasBytes ?? 0);
              } catch {
                // A mapped alias can retain an uncommitted tail until its reader releases the view.
                return true;
              } finally {
                fs.closeSync(fd);
              }
            } else if (current.alias) {
              current.alias = null;
              save(current);
            }
            return false;
          },
          'capture-write',
          hold,
        );
      },
      native: (_bytes: Buffer, _cursor?: CaptureCursor) => {
        throw new Error('This launch has no native log capture.');
      },
      // A capture that closes with boundaries it could not write marks the order of later output lost, and then
      // releases the write lock. If the marker write fails, the capture keeps the lock, and the capture that takes the
      // lock after this process ends writes the marker.
      close: () => {
        if (held.length)
          try {
            capture.defer([]);
          } catch {
            /* A failed queue file write keeps the boundaries held, and a failed save leaves them in the file. */
          }
        if (!hold.owner) return;
        try {
          if (held.length) {
            loseOrder();
            held = [];
          }
          this.release(id, 'capture-write', hold.owner, hold);
        } catch {
          /* A lock whose owner process ended admits the next capture. */
        }
      },
    };
    return capture;
  }
  capture(id: string, aliasByteBudget = CAPTURE_SLICE_BYTES, sourceFiles = false) {
    if (!Number.isSafeInteger(aliasByteBudget) || aliasByteBudget <= 0)
      throw new Error('The log byte allowance must be a positive integer.');
    const options = this.launch(id).standalone;
    if (!options?.logAlias) throw new Error('This launch has no requested log.');
    const alias = options.logAlias;
    safePath(path.dirname(alias));
    if (
      !options.logAliasParent ||
      !equalIdentity(options.logAliasParent, identity(fs.realpathSync.native(path.dirname(alias))))
    )
      throw new Error('The log folder was replaced.');
    const rawFile = this.artifact(id, 'worker.log');
    const checkpoint = this.file(id, 'capture.json');
    let state: CaptureState & { sourceFiles?: true } = fs.existsSync(checkpoint)
      ? JSON.parse(readChanging(checkpoint))
      : this.lock(
          id,
          (): CaptureState & { sourceFiles?: true } => {
            if (fs.existsSync(checkpoint)) return JSON.parse(readChanging(checkpoint));
            try {
              // A capture without an alias witness cannot claim its current pathname.
              const existing = fs.existsSync(rawFile);
              if (existing) safePath(rawFile);
              else exclusive(rawFile, '');
              let aliasIdentity: FileIdentity | null = null;
              if (!existing) {
                if (fs.existsSync(alias)) safePath(alias);
                const temporary = path.join(path.dirname(alias), `.arc-log-${randomUUID()}`);
                fs.writeFileSync(temporary, '', { flag: 'wx', mode: 0o600 });
                try {
                  fs.renameSync(temporary, alias);
                } catch (error) {
                  fs.unlinkSync(temporary);
                  throw error;
                }
                aliasIdentity = identity(alias);
              }
              const initial = {
                ...(sourceFiles && !options.background && !existing ? { sourceFiles: true as const } : {}),
                raw: identity(rawFile),
                alias: aliasIdentity,
                bytes: 0,
                sources: {},
              };
              writeFileAtomically(checkpoint, JSON.stringify(initial), this.replace, 0o600, false);
              return initial;
            } catch (error) {
              // Initialization can retain private output before its alias witness is saved.
              throw new Error('The requested log is unavailable. Private output remains available.', {
                cause: error,
              });
            }
          },
          'capture-write',
        );
    if (state.sourceFiles) return this.captureSourceFiles(id, aliasByteBudget, options);
    safePath(rawFile);
    if (!Number.isSafeInteger(state.bytes) || state.bytes < 0 || !equalIdentity(state.raw, identity(rawFile)))
      throw new Error('The captured worker output was replaced.');
    const raw = fs.openSync(rawFile, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const rawStat = fs.fstatSync(raw, { bigint: true });
      if (!rawStat.isFile() || !equalIdentity(state.raw, { dev: String(rawStat.dev), ino: String(rawStat.ino) }))
        throw new Error('The captured worker output was replaced.');
      if (rawStat.size < BigInt(state.bytes)) throw new Error('The captured worker output was truncated.');
    } catch (error) {
      fs.closeSync(raw);
      throw error;
    }
    const reload = () => {
      const current = JSON.parse(readChanging(checkpoint)) as CaptureState;
      safePath(rawFile);
      if (!equalIdentity(current.raw, identity(rawFile)) || !equalIdentity(state.raw, current.raw))
        throw new Error('The captured worker output was replaced.');
      if (!Number.isSafeInteger(current.bytes) || current.bytes < 0 || fs.fstatSync(raw).size < current.bytes)
        throw new Error('The captured worker output was truncated.');
      state = current;
    };
    const publishAlias = (end = options.background ? state.sources['native-source.log']?.offset : state.bytes) => {
      let source: number | undefined;
      try {
        safePath(alias);
        if (!state.alias || !equalIdentity(state.alias, identity(alias))) return;
        const descriptor = fs.openSync(alias, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          const stat = fs.fstatSync(descriptor, { bigint: true });
          if (!stat.isFile() || !equalIdentity(state.alias, { dev: String(stat.dev), ino: String(stat.ino) })) return;
          if (options.background) {
            const file = this.artifact(id, 'native.log');
            safePath(file);
            source = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
          }
          const input = source ?? raw;
          const captured = fs.fstatSync(input);
          end ??= captured.size;
          if (!captured.isFile() || captured.size < end) return;
          let offset = state.aliasBytes ?? 0;
          if (!Number.isSafeInteger(offset) || offset < 0 || offset > end || stat.size < BigInt(offset)) return;
          state.aliasBytes = offset;
          const passEnd = Math.min(end, offset + aliasByteBudget);
          const buffer = Buffer.alloc(Math.min(CAPTURE_SLICE_BYTES, passEnd - offset));
          while (offset < passEnd) {
            const count = fs.readSync(input, buffer, 0, Math.min(buffer.length, passEnd - offset), offset);
            if (!count) return;
            const written = fs.writeSync(descriptor, buffer, 0, count, offset);
            if (!written) return;
            offset += written;
            state.aliasBytes = offset;
          }
          if (offset === end) fs.ftruncateSync(descriptor, end);
        } finally {
          try {
            if (source !== undefined) fs.closeSync(source);
          } finally {
            fs.closeSync(descriptor);
          }
        }
      } catch {
        /* Private channel output remains available after an alias changes. */
      }
    };
    const aliasEnd = () =>
      options.background
        ? (state.sources['native-source.log']?.offset ??
          (fs.existsSync(this.artifact(id, 'native.log')) ? fs.statSync(this.artifact(id, 'native.log')).size : 0))
        : state.bytes;
    let flushed = false;
    const flushAlias = () => {
      if (flushed) {
        try {
          reload();
          const end = aliasEnd();
          const names = options.background ? (['native-source.log'] as const) : (['stdout.log', 'stderr.log'] as const);
          const complete = names.every((name) => {
            const file = this.artifact(id, name);
            const cursor = state.sources[name];
            if (!fs.existsSync(file)) return !cursor;
            safePath(file);
            const stat = fs.statSync(file, { bigint: true });
            return (
              stat.isFile() &&
              stat.size === BigInt(cursor?.offset ?? 0) &&
              (!cursor || cursor.identity === `${stat.dev}:${stat.ino}`)
            );
          });
          if (complete && fs.fstatSync(raw).size === state.bytes) {
            let nativeComplete = !options.background;
            if (options.background) {
              const native = this.artifact(id, 'native.log');
              safePath(native);
              const stat = fs.statSync(native);
              nativeComplete = stat.isFile() && stat.size === end;
            }
            if (nativeComplete) {
              if (!state.alias) return false;
              try {
                safePath(alias);
                if (!equalIdentity(state.alias, identity(alias))) return false;
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
                throw error;
              }
              if (state.aliasBytes === end && fs.statSync(alias).size === end) return false;
            }
          }
        } catch {
          /* Changed or unavailable files retain the locked repair path. */
        }
      }
      const pending = this.lock(
        id,
        () => {
          reload();
          fs.ftruncateSync(raw, state.bytes);
          const delivered = state.aliasBytes;
          publishAlias();
          if (state.aliasBytes !== delivered)
            writeFileAtomically(checkpoint, JSON.stringify(state), this.replace, 0o600, false);
          const end = aliasEnd();
          if (!state.alias || (state.aliasBytes ?? 0) >= end) return false;
          try {
            safePath(alias);
            return equalIdentity(state.alias, identity(alias));
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            return code === 'EPERM' || code === 'EACCES';
          }
        },
        'capture-write',
      );
      flushed = true;
      return pending;
    };
    try {
      flushAlias();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code !== 'EEXIST' &&
        code !== 'EPERM' &&
        !/Another process holds this dispatch write|dispatch write changed during recovery/.test(String(error))
      ) {
        fs.closeSync(raw);
        throw error;
      }
    }
    return {
      // The route that initialization selected from the accepted checkpoint.
      get sourceFiles() {
        return false as const;
      },
      flushAlias,
      pendingSources: () => [],
      defer: (_limits: readonly (readonly [name: 'stdout.log' | 'stderr.log', limit: number, end?: number])[]) => {},
      delivered: () => {
        reload();
        return state.aliasBytes ?? 0;
      },
      cursor: (name: CaptureSource): CaptureCursor =>
        (() => {
          reload();
          return { ...(state.sources[name] ?? { offset: 0, identity: '' }) };
        })(),
      write: (bytes: Buffer, name?: CaptureSource, cursor?: CaptureCursor) =>
        this.lock(
          id,
          () => {
            reload();
            if (name && cursor) {
              const committed = state.sources[name];
              const start = cursor.offset - bytes.length;
              if (committed) {
                if (committed.identity !== cursor.identity || start > committed.offset)
                  throw new Error('The original worker output position changed.');
                if (cursor.offset <= committed.offset) {
                  Object.assign(cursor, committed);
                  return;
                }
                bytes = bytes.subarray(Math.max(0, committed.offset - start));
              } else if (start !== 0) throw new Error('The original worker output position is unavailable.');
            }
            fs.writeSync(raw, bytes, 0, bytes.length, state.bytes);
            fs.ftruncateSync(raw, state.bytes + bytes.length);
            if (!options.background) publishAlias(state.bytes + bytes.length);
            const next = {
              ...state,
              bytes: state.bytes + bytes.length,
              sources: { ...state.sources, ...(name && cursor ? { [name]: { ...cursor } } : {}) },
            };
            writeFileAtomically(checkpoint, JSON.stringify(next), this.replace, 0o600, false);
            state = next;
          },
          'capture-write',
        ),
      native: (bytes: Buffer, cursor?: CaptureCursor) =>
        this.lock(
          id,
          () => {
            reload();
            const committed = state.sources['native-source.log'];
            if (cursor) {
              const start = cursor.offset - bytes.length;
              if (committed) {
                if (committed.identity !== cursor.identity || start > committed.offset)
                  throw new Error('The original native log position changed.');
                if (cursor.offset <= committed.offset) {
                  Object.assign(cursor, committed);
                  return;
                }
                bytes = bytes.subarray(Math.max(0, committed.offset - start));
              } else if (start !== 0) throw new Error('The original native log position is unavailable.');
            } else if (committed) return;
            const offset = cursor ? (committed?.offset ?? 0) : 0;
            const file = this.artifact(id, 'native.log');
            if (fs.existsSync(file)) safePath(file);
            const descriptor = fs.openSync(
              file,
              fs.constants.O_RDWR | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0),
              0o600,
            );
            try {
              if (!fs.fstatSync(descriptor).isFile() || fs.fstatSync(descriptor).size < offset)
                throw new Error('The captured native log was truncated.');
              fs.writeSync(descriptor, bytes, 0, bytes.length, offset);
              fs.ftruncateSync(descriptor, offset + bytes.length);
            } finally {
              fs.closeSync(descriptor);
            }
            if (!cursor) state.aliasBytes = 0;
            publishAlias(offset + bytes.length);
            const next = {
              ...state,
              sources: { ...state.sources, ...(cursor ? { 'native-source.log': { ...cursor } } : {}) },
            };
            writeFileAtomically(checkpoint, JSON.stringify(next), this.replace, 0o600, false);
            state = next;
          },
          'capture-write',
        ),
      close: () => fs.closeSync(raw),
    };
  }
  // True when the requested log is still the file that the capture wrote, and holds every byte of both channels. An
  // unpublished slice ends past the position of its channel, so its bytes count as missing.
  logDelivered(id: string): boolean {
    const alias = this.launch(id).standalone?.logAlias;
    const state = JSON.parse(read(this.file(id, 'capture.json'))) as SourceCaptureState;
    if (!alias || !state.sourceFiles || !state.alias) return false;
    safePath(alias);
    return (
      equalIdentity(state.alias, identity(alias)) &&
      fs.statSync(alias).size === state.bytes &&
      (['stdout.log', 'stderr.log'] as const).every(
        (name) => fs.statSync(this.file(id, name)).size === (state.sources[name]?.offset ?? 0),
      )
    );
  }

  observation(id: string, value?: StandaloneObservation): StandaloneObservation | null {
    const launch = this.launch(id);
    if (launch.transport !== 'standalone') return null;
    const file = this.file(id, 'observation.json');
    if (value) {
      const text = JSON.stringify(value);
      if (Buffer.byteLength(text) > JSON_BYTES) throw new Error('The worker observation exceeds its saved allowance.');
      this.checkStatusEnvelope(launch, value);
      this.lock(id, () => writeFileAtomically(file, text, this.replace, 0o600, false));
    }
    return fs.existsSync(file) ? JSON.parse(read(file)) : null;
  }
  scan(id: string, value?: unknown): unknown {
    if (this.launch(id).transport !== 'standalone') return null;
    const file = this.file(id, 'scan.json');
    // Base64 retains one pending frame. Completed evidence includes the report and two copies of its native message identity.
    const frameBytes = 49 * 1024 * 1024;
    const limit = 4 * Math.ceil(frameBytes / 3) + 2 * frameBytes + 6 * REPORT_BYTES + JSON_BYTES;
    if (value !== undefined) {
      const text = JSON.stringify(value);
      if (Buffer.byteLength(text) > limit) throw new Error('The saved output position exceeds its allowance.');
      this.lock(id, () => writeFileAtomically(file, text, this.replace, 0o600, false));
    }
    return fs.existsSync(file) ? JSON.parse(read(file, limit, true)) : null;
  }
  sourceBaseline(id: string, evidence?: StandaloneSourceBaseline): StandaloneSourceBaseline | null {
    if (this.launch(id).transport !== 'standalone') return null;
    const file = this.file(id, 'source-baseline.json');
    if (!evidence && !fs.existsSync(file)) {
      if (
        fs.existsSync(path.join(this.root, `${id}.source-baseline.json`)) ||
        fs.existsSync(path.join(this.root, `${id}.source-baseline.accepting.json`))
      )
        throw new Error('The original session source is unavailable.');
      return null;
    }
    if (!evidence && !fs.existsSync(path.join(this.root, `${id}.source-baseline.json`)))
      throw new Error('The original session source is unavailable.');
    const binding = evidence ? { launchId: id, ...evidence } : JSON.parse(read(file));
    if (
      binding.launchId !== id ||
      ![binding.root, binding.ancestor, binding.cwd].every(
        (value) => typeof value === 'string' && path.isAbsolute(value),
      ) ||
      !/^\d+:\d+$/.test(binding.directory) ||
      !['ready', 'unavailable'].includes(binding.state) ||
      (binding.state === 'ready' &&
        (!binding.binary ||
          binding.binary.file !== this.file(id, 'source-paths.bin') ||
          !/^\d+:\d+$/.test(binding.binary.identity) ||
          !Number.isSafeInteger(binding.binary.count) ||
          binding.binary.count < 0 ||
          binding.binary.bytes !== binding.binary.count * 32 ||
          !TOKEN.test(binding.binary.sha256))) ||
      Buffer.byteLength(JSON.stringify(binding)) > JSON_BYTES
    )
      throw new Error('The original session source is invalid.');
    this.bindIdentity(id, 'source-baseline', binding);
    this.bindIdentity(id, 'source-baseline-witness', {
      launchId: id,
      identity: identity(path.join(this.root, `${id}.source-baseline.json`)),
    });
    return binding;
  }
  sourceCandidate(id: string, evidence?: StandaloneStartup): StandaloneStartup | null {
    const file = this.file(id, 'source-candidate.json');
    if (!evidence && !fs.existsSync(file)) {
      if (
        fs.existsSync(path.join(this.root, `${id}.source-candidate.json`)) ||
        fs.existsSync(path.join(this.root, `${id}.source-candidate.accepting.json`))
      )
        throw new Error('The original session source is unavailable.');
      return null;
    }
    if (!evidence && !fs.existsSync(path.join(this.root, `${id}.source-candidate.json`)))
      throw new Error('The original session source is unavailable.');
    const binding = evidence ? { launchId: id, ...evidence } : JSON.parse(read(file));
    if (
      binding.launchId !== id ||
      ![binding.file, binding.ancestor, binding.cwd].every(
        (value) => typeof value === 'string' && path.isAbsolute(value),
      ) ||
      ![binding.identity, binding.directory].every((value) => typeof value === 'string' && /^\d+:\d+$/.test(value)) ||
      !TOKEN.test(binding.sha256) ||
      Buffer.byteLength(JSON.stringify(binding)) > JSON_BYTES ||
      !Number.isSafeInteger(binding.bytes) ||
      binding.bytes < 1 ||
      binding.bytes > 49 * 1024 * 1024
    )
      throw new Error('The original session source is invalid.');
    this.bindIdentity(id, 'source-candidate', binding);
    return binding;
  }
  startup(id: string, evidence?: StandaloneStartup): StandaloneStartup | null {
    if (this.launch(id).transport !== 'standalone') return null;
    const file = this.file(id, 'startup.json');
    if (
      !evidence &&
      !fs.existsSync(file) &&
      !fs.existsSync(path.join(this.root, `${id}.startup.json`)) &&
      !fs.existsSync(path.join(this.root, `${id}.startup.accepting.json`))
    ) {
      const accepted = this.file(id, 'accepted.json');
      if (
        fs.existsSync(accepted) ||
        fs.existsSync(path.join(this.root, `${id}.accepted.json`)) ||
        fs.existsSync(path.join(this.root, `${id}.accepting.json`))
      ) {
        const binding = JSON.parse(read(accepted));
        this.bindIdentity(id, 'accepted', binding);
        if (binding.startupRequired) throw new Error('The standalone session identity is invalid.');
      }
      return null;
    }
    const binding = evidence ? { launchId: id, ...evidence } : JSON.parse(read(file));
    if (
      binding.launchId !== id ||
      ![binding.file, binding.ancestor, binding.cwd].every(
        (value) => typeof value === 'string' && path.isAbsolute(value),
      ) ||
      ![binding.identity, binding.directory].every((value) => typeof value === 'string' && /^\d+:\d+$/.test(value)) ||
      !Number.isSafeInteger(binding.bytes) ||
      binding.bytes < 1 ||
      binding.bytes > 49 * 1024 * 1024 ||
      !TOKEN.test(binding.sha256)
    )
      throw new Error('The standalone session identity is invalid.');
    this.bindIdentity(id, 'startup', binding);
    return binding;
  }
  startupRefused(id: string, refuse = false): boolean {
    this.launch(id);
    if (
      !refuse &&
      !fs.existsSync(this.file(id, 'startup-refused.json')) &&
      !fs.existsSync(path.join(this.root, `${id}.startup-refused.json`)) &&
      !fs.existsSync(path.join(this.root, `${id}.startup-refused.accepting.json`))
    )
      return false;
    this.bindIdentity(id, 'startup-refused', { launchId: id });
    return true;
  }
  monitor(
    id: string,
    channel: 'monitor' | 'output-monitor' = 'monitor',
  ): { token: string; releaseNative: () => void; release: () => void; close: (eventId: string) => void } {
    if (this.launch(id).transport !== 'standalone') throw new Error('Hosted dispatch has no standalone monitor.');
    const file = this.file(id, `${channel}.json`);
    const token = randomUUID();
    const lock = channel === 'output-monitor' ? channel : 'write';
    this.lock(
      id,
      () => {
        if (fs.existsSync(file)) {
          const owner = JSON.parse(read(file));
          if (owner.phase === 'closed' && channel === 'monitor') throw new DispatchLaunchClosed();
          if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || !DISPATCH_ID.test(owner.token))
            throw new Error('The dispatch monitor identity is unavailable.');
          if (
            owner.phase !== undefined &&
            (owner.phase !== 'witness-pending' || owner.released !== true || channel !== 'monitor')
          )
            throw new Error('The dispatch monitor identity is unavailable.');
          if (!owner.released || owner.phase === 'witness-pending') {
            let dead = false;
            try {
              process.kill(owner.pid, 0);
            } catch (error) {
              dead = (error as NodeJS.ErrnoException).code === 'ESRCH';
            }
            if (!dead) throw new Error('Another process is observing this dispatch launch.');
          }
        }
        writeFileAtomically(file, JSON.stringify({ pid: process.pid, token }), this.replace, 0o600, false);
      },
      lock,
    );
    const release = (next?: 'witness-pending' | 'closed') => {
      if (next && channel !== 'monitor') throw new Error('This dispatch capture has no pending session source.');
      this.lock(
        id,
        () => {
          const owner = JSON.parse(read(file));
          // A close that failed after it saved its record stays closed.
          if (owner.phase === 'closed' && owner.token === token) return;
          if (owner.pid !== process.pid || owner.token !== token)
            throw new Error('The dispatch monitor owner changed.');
          // Without a process number, every monitor refuses the record.
          const native = next === 'closed' ? { token } : { pid: owner.pid, token };
          writeFileAtomically(
            file,
            JSON.stringify({ ...native, released: true, ...(next ? { phase: next } : {}) }),
            this.replace,
            0o600,
            false,
            undefined,
            next === 'closed',
          );
        },
        lock,
      );
    };
    return {
      token,
      releaseNative: () => release('witness-pending'),
      release: () => release(),
      // Saves what the closed launch still answers from to the disk, and then the closed record.
      close: (eventId: string) => {
        const { standalone } = this.launch(id);
        flushFile(path.join(this.root, `${id}.json`));
        for (const name of [
          'receipt.json',
          `${eventId}.md`,
          `${eventId}.json`,
          `${eventId}.anchor.json`,
          'state.json',
          'observation.json',
        ])
          flushFile(this.file(id, name));
        if (standalone?.logAlias) flushFile(standalone.logAlias);
        release('closed');
      },
    };
  }
  bind(
    id: string,
    binding: {
      provider: 'claude' | 'codex';
      sessionId: string;
      submissionId: number;
      nativeTurnId: string | null;
      startupRequired?: true;
    },
  ): void {
    this.launch(id);
    if (
      !DISPATCH_ID.test(binding.sessionId) ||
      !Number.isSafeInteger(binding.submissionId) ||
      binding.submissionId < 1 ||
      (binding.nativeTurnId !== null &&
        !(binding.provider === 'codex'
          ? typeof binding.nativeTurnId === 'string' &&
            binding.nativeTurnId.length > 0 &&
            binding.nativeTurnId.length <= 4096 &&
            !/[\u0000-\u001f]/.test(binding.nativeTurnId)
          : /^[1-9][0-9]*$/.test(binding.nativeTurnId)))
    )
      throw new Error('The dispatch worker identity is invalid.');
    this.bindIdentity(id, 'accepted', { launchId: id, ...binding });
  }
  background(id: string, backgroundId?: string): string | null {
    const launch = this.launch(id);
    const options = launch.standalone;
    if (launch.transport !== 'standalone' || options?.provider !== 'claude' || !options.background)
      throw new Error('This launch has no Claude background session.');
    const file = this.file(id, 'background.json');
    if (backgroundId === undefined && !fs.existsSync(file)) return null;
    const binding =
      backgroundId === undefined
        ? JSON.parse(read(file))
        : { launchId: id, provider: 'claude', cwd: options.cwd, backgroundId };
    if (
      binding.launchId !== id ||
      binding.provider !== 'claude' ||
      binding.cwd !== options.cwd ||
      typeof binding.backgroundId !== 'string' ||
      !/^(?:[a-f0-9]{8}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(binding.backgroundId)
    )
      throw new Error('The Claude background identity is invalid.');
    if (backgroundId === undefined && !fs.existsSync(path.join(this.root, `${id}.background.json`)))
      throw new Error('The Claude background identity is unavailable.');
    this.bindIdentity(id, 'background', binding);
    return binding.backgroundId;
  }
  standaloneSession(id: string, sessionId?: string): string | null {
    const launch = this.launch(id);
    const options = launch.standalone;
    if (launch.transport !== 'standalone' || !options) throw new Error('This launch has no standalone session.');
    const file = this.file(id, 'accepted.json');
    if (sessionId === undefined && !fs.existsSync(file)) return null;
    const startup = fs.existsSync(file) ? null : this.startup(id);
    const binding =
      sessionId === undefined
        ? JSON.parse(read(file))
        : {
            launchId: id,
            provider: options.provider,
            sessionId,
            submissionId: 1,
            nativeTurnId: null,
            ...((fs.existsSync(file) ? JSON.parse(read(file)).startupRequired : startup)
              ? { startupRequired: true as const }
              : {}),
          };
    if (
      binding.launchId !== id ||
      binding.provider !== options.provider ||
      binding.submissionId !== 1 ||
      binding.nativeTurnId !== null ||
      (options.sessionHint !== null && binding.sessionId !== options.sessionHint)
    )
      throw new Error('The standalone session identity is invalid.');
    if (sessionId === undefined && !fs.existsSync(path.join(this.root, `${id}.accepted.json`))) return null;
    this.bind(id, {
      provider: binding.provider,
      sessionId: binding.sessionId,
      submissionId: 1,
      nativeTurnId: null,
      ...(binding.startupRequired ? { startupRequired: true } : {}),
    });
    return binding.sessionId;
  }
  private bindIdentity(
    id: string,
    kind:
      | 'accepted'
      | 'background'
      | 'startup'
      | 'startup-refused'
      | 'source-baseline'
      | 'source-candidate'
      | 'source-baseline-witness',
    binding: unknown,
  ): void {
    const file = this.file(id, `${kind}.json`);
    const text = JSON.stringify(binding);
    const witnessFile = path.join(this.root, `${id}.${kind}.json`);
    const checkWitness = () => {
      if (!fs.existsSync(witnessFile)) return false;
      const witness = JSON.parse(read(witnessFile));
      if (
        witness.launchId !== id ||
        read(file) !== text ||
        witness.sha256 !== payloadSha256(text) ||
        !equalIdentity(witness.identity, identity(file))
      )
        throw new Error('The accepted dispatch turn cannot change.');
      return true;
    };
    if (checkWitness()) return;
    this.lock(id, () => {
      if (checkWitness()) return;
      const intentFile = path.join(this.root, `${id}.${kind === 'accepted' ? 'accepting' : `${kind}.accepting`}.json`);
      if (!fs.existsSync(intentFile)) {
        if (fs.existsSync(file)) throw new Error('The accepted dispatch turn has no retained identity.');
        const name = `${kind}.${randomUUID()}.pending`;
        const prepared = this.file(id, name);
        exclusive(prepared, text);
        exclusive(
          intentFile,
          JSON.stringify({ launchId: id, name, identity: identity(prepared), sha256: payloadSha256(text) }),
        );
      }
      const intent = JSON.parse(read(intentFile));
      if (
        intent.launchId !== id ||
        !new RegExp(`^${kind}[.][a-f0-9-]{36}[.]pending$`).test(intent.name) ||
        intent.sha256 !== payloadSha256(text)
      )
        throw new Error('The accepted dispatch turn cannot change.');
      const prepared = this.file(id, intent.name);
      if (!fs.existsSync(file)) {
        if (read(prepared) !== text || !equalIdentity(intent.identity, identity(prepared)))
          throw new Error('The accepted dispatch turn was replaced.');
        fs.linkSync(prepared, file);
      }
      if (read(file) !== text || !equalIdentity(intent.identity, identity(file)))
        throw new Error('The accepted dispatch turn was replaced.');
      // A reader without the lock parses the witness as soon as its name exists. The link gives the name to a complete
      // file and fails when the name exists.
      const complete = this.file(id, `${kind}.witness.${randomUUID()}.pending`);
      try {
        exclusive(complete, JSON.stringify({ launchId: id, identity: intent.identity, sha256: intent.sha256 }));
        fs.linkSync(complete, witnessFile);
      } finally {
        try {
          fs.unlinkSync(complete);
        } catch {
          /* No reader uses this name, so a file that stays changes no result. */
        }
      }
      if (fs.existsSync(prepared)) fs.unlinkSync(prepared);
    });
  }
  publish(
    id: string,
    input: Omit<DispatchEvent, 'launchId' | 'eventId' | 'assignment' | 'report'>,
    text: string | null,
  ): DispatchEvent {
    const launch = this.launch(id);
    if (text !== null && input.availability !== 'available')
      throw new Error('The dispatch response exceeds its saved report allowance.');
    if (text !== null && Buffer.byteLength(text) > REPORT_BYTES) {
      text = null;
      input = { ...input, availability: 'unavailable' };
    }
    return this.lock(id, () => {
      const state = this.state(id);
      if (state.events.length >= 256) {
        const archive = this.file(id, `state.${state.segment ?? 0}.json`);
        const serializedState = JSON.stringify(state);
        if (fs.existsSync(archive)) {
          if (read(archive, 4 * JSON_BYTES) !== serializedState)
            throw new Error('The retained dispatch events conflict.');
        } else exclusive(archive, serializedState);
        state.segment = (state.segment ?? 0) + 1;
        state.events = [];
      }
      const eventId = randomUUID();
      const reportFile = this.file(id, `${eventId}.md`);
      const report =
        text === null ? null : { path: reportFile, sha256: payloadSha256(text), bytes: Buffer.byteLength(text) };
      if (text !== null) exclusive(reportFile, text);
      const event: DispatchEvent = { ...input, launchId: id, eventId, assignment: 1, report };
      const serialized = JSON.stringify(event);
      if (Buffer.byteLength(serialized) > EVENT_BYTES) throw new Error('The dispatch event exceeds its allowance.');
      exclusive(this.file(id, `${eventId}.json`), serialized);
      const held = {
        id: eventId,
        sha256: payloadSha256(serialized),
        identity: identity(this.file(id, `${eventId}.json`)),
        reportIdentity: report ? identity(reportFile) : null,
      };
      state.events.push(held);
      exclusive(this.file(id, `${eventId}.anchor.json`), JSON.stringify(held));
      this.save(id, state);
      if (text !== null) {
        try {
          const source = this.file(id, 'current.md');
          if (fs.existsSync(source)) {
            const witness = JSON.parse(read(this.file(id, 'source.json')));
            if (!equalIdentity(witness, identity(source))) throw new Error('The dispatch report source was replaced.');
          }
          writeFileAtomically(source, text, this.replace, 0o600, false);
          this.saveSource(id, identity(source));
        } catch {
          /* The immutable event remains available. */
        }
      }
      if (launch.alias && text !== null) {
        // An alias never supplies authoritative report bytes.
        try {
          safePath(path.dirname(launch.alias));
          if (
            !launch.aliasParent ||
            !equalIdentity(launch.aliasParent, identity(fs.realpathSync.native(path.dirname(launch.alias))))
          )
            throw new Error('The report alias folder was replaced.');
          if (fs.existsSync(launch.alias)) safePath(launch.alias);
          writeFileAtomically(launch.alias, text, this.replace, 0o600, false);
        } catch {
          /* The private report remains readable. */
        }
      }
      return event;
    });
  }
  event(id: string, eventId: string): DispatchEvent {
    this.launch(id);
    validId(eventId);
    const anchor = this.file(id, `${eventId}.anchor.json`);
    const held = fs.existsSync(anchor)
      ? JSON.parse(read(anchor))
      : this.state(id).events.find((one) => one.id === eventId);
    const file = this.file(id, `${eventId}.json`);
    if (!held) throw new Error('The dispatch event is unknown.');
    const text = read(file);
    const event = JSON.parse(text) as DispatchEvent;
    if (
      event.launchId !== id ||
      event.eventId !== eventId ||
      payloadSha256(text) !== held.sha256 ||
      !equalIdentity(held.identity, identity(file))
    )
      throw new Error('The authoritative dispatch event was replaced.');
    if (event.report) {
      const expected = this.file(id, `${eventId}.md`);
      if (
        event.report.path !== expected ||
        !held.reportIdentity ||
        !equalIdentity(held.reportIdentity, identity(expected))
      )
        throw new Error('The authoritative dispatch report was replaced.');
    }
    return event;
  }
  result(id: string, eventId: string): unknown {
    const event = this.event(id, eventId);
    const text = event.report ? read(event.report.path, REPORT_BYTES) : null;
    if (
      text !== null &&
      (payloadSha256(text) !== event.report!.sha256 || Buffer.byteLength(text) !== event.report!.bytes)
    )
      throw new Error('The frozen dispatch report changed.');
    const consumption = this.consumption(id, eventId);
    delete consumption.token;
    const reply = { ...event, consumption, text: text !== null && text.length <= DISPATCH_TEXT_LIMIT ? text : null };
    if (Buffer.byteLength(JSON.stringify(reply)) > JSON_BYTES) reply.text = null;
    return reply;
  }
  status(
    id: string,
    cursor?: string,
    limit = 32,
  ): {
    launch: ReturnType<typeof statusLaunch>;
    version: 1;
    next: string | null;
    reportSource: string | null;
    observation?: StandaloneObservation | null;
    events: (Omit<DispatchEvent, 'nativeEnding'> & {
      consumption: Omit<EventState, 'disposition' | 'token'>;
      delivery: 'unavailable';
    })[];
  } {
    const launch = this.launch(id);
    const current = this.state(id);
    const start = cursor === undefined ? 0 : Number(cursor.slice(id.length + 1));
    const total = (current.segment ?? 0) * 256 + current.events.length;
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 128 ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      start > total ||
      (cursor !== undefined && cursor !== `${id}:${start}`)
    )
      throw new Error('The dispatch page is invalid.');
    const result: ReturnType<DispatchReceipts['status']> = {
      version: 1,
      launch: statusLaunch(launch),
      next: null,
      reportSource: fs.existsSync(this.file(id, 'current.md')) ? this.file(id, 'current.md') : null,
      events: [],
      ...(launch.transport === 'standalone' ? { observation: this.observation(id) } : {}),
    };
    let index = start;
    for (; index < total && result.events.length < limit; index++) {
      const segment = Math.floor(index / 256);
      const state = segment === (current.segment ?? 0) ? current : this.state(id, segment);
      const event = this.event(id, state.events[index % 256].id);
      const { token: _token, disposition: _disposition, ...consumption } = this.consumption(id, event.eventId);
      const { nativeEnding: _ending, ...listed } = event;
      result.events.push({ ...listed, consumption, delivery: 'unavailable' });
      result.next = index + 1 < total ? `${id}:${index + 1}` : null;
      if (Buffer.byteLength(JSON.stringify(result)) > STATUS_BYTES) {
        result.events.pop();
        if (!result.events.length) throw new Error('The dispatch event cannot fit its status page.');
        break;
      }
    }
    result.next = index < total ? `${id}:${index}` : null;
    if (Buffer.byteLength(JSON.stringify(result)) > STATUS_BYTES)
      throw new Error('The dispatch status exceeds its page allowance.');
    return result;
  }
  private checkStatusEnvelope(launch: DispatchLaunch, observation: StandaloneObservation | null): void {
    const metadata = {
      version: 1,
      launch: statusLaunch(launch),
      next: `${launch.launchId}:${Number.MAX_SAFE_INTEGER}`,
      reportSource: path.join(this.root, launch.launchId, 'current.md'),
      events: [],
      ...(launch.transport === 'standalone' ? { observation } : {}),
    };
    const listedState = {
      consumption: { owner: 'x'.repeat(128), dispositionSha256: 'f'.repeat(64) },
      delivery: 'unavailable',
    };
    if (
      Buffer.byteLength(JSON.stringify(metadata)) + EVENT_BYTES + Buffer.byteLength(JSON.stringify(listedState)) >
      STATUS_BYTES
    )
      throw new Error('The launch identity or worker observation exceeds the dispatch status allowance.');
  }
  latest(id: string): DispatchEvent | null {
    this.launch(id);
    const one = this.state(id).events.at(-1);
    return one ? this.event(id, one.id) : null;
  }
  claim(id: string, eventId: string, origin: string, owner: string): unknown {
    if (this.launch(id).origin !== origin || !OWNER.test(owner))
      throw new Error('The dispatch claim origin or owner is invalid.');
    return this.lock(id, () => {
      const event = this.event(id, eventId);
      const state = this.consumption(id, eventId);
      if (state.owner && state.owner !== owner) throw new Error('Another owner holds this dispatch event.');
      const status = state.disposition !== undefined ? 'consumed' : state.owner ? 'already-claimed' : 'claimed';
      if (!state.owner) {
        state.owner = owner;
        state.token = randomBytes(32).toString('hex');
        this.saveConsumption(id, eventId, state);
      }
      return { launchId: id, eventId, status, ...state, reportSha256: event.report?.sha256 ?? null };
    });
  }
  ack(id: string, eventId: string, origin: string, owner: string, token: string, disposition: string): unknown {
    if (
      this.launch(id).origin !== origin ||
      !OWNER.test(owner) ||
      !TOKEN.test(token) ||
      Buffer.byteLength(disposition) > 16 * 1024 ||
      Buffer.byteLength(JSON.stringify({ disposition })) > JSON_BYTES - 4096
    )
      throw new Error('The dispatch acknowledgment is invalid.');
    return this.lock(id, () => {
      const event = this.event(id, eventId);
      if (
        Buffer.byteLength(
          JSON.stringify({
            ...event,
            consumption: { disposition, owner, dispositionSha256: payloadSha256(disposition) },
            text: null,
          }),
        ) > JSON_BYTES
      )
        throw new Error('The dispatch acknowledgment exceeds its JSON allowance.');
      const state = this.consumption(id, eventId);
      const digest = payloadSha256(disposition);
      if (state.owner !== owner || state.token !== token)
        throw new Error('The dispatch claim token does not match this event.');
      if (state.dispositionSha256 && state.dispositionSha256 !== digest)
        throw new Error('This dispatch event has a different saved disposition.');
      const file = this.file(id, `${eventId}.disposition.md`);
      if (fs.existsSync(file)) {
        if (read(file, 16 * 1024) !== disposition) throw new Error('The saved dispatch disposition conflicts.');
      } else exclusive(file, disposition);
      state.disposition = disposition;
      state.dispositionSha256 = digest;
      this.saveConsumption(id, eventId, state);
      return { launchId: id, eventId, status: 'consumed', disposition };
    });
  }
  refresh(id: string): DispatchEvent | null {
    const last = this.latest(id);
    if (!last?.report) return null;
    const source = this.file(id, 'current.md');
    const witness = JSON.parse(read(this.file(id, 'source.json')));
    if (!equalIdentity(witness, identity(source))) throw new Error('The dispatch report source was replaced.');
    const text = read(source, REPORT_BYTES);
    if (payloadSha256(text) === last.report.sha256) return null;
    return this.publish(
      id,
      {
        outcome: last.outcome,
        availability: 'available',
        nativeEnding: last.nativeEnding,
        askId: null,
        ...(last.denials ? { denials: last.denials } : {}),
        ...(last.moreDenials ? { moreDenials: last.moreDenials } : {}),
      },
      text,
    );
  }
  private file(id: string, name: string): string {
    return path.join(this.root, id, name);
  }
  private saveSource(id: string, witness: FileIdentity): void {
    writeFileAtomically(this.file(id, 'source.json'), JSON.stringify(witness), this.replace, 0o600, false);
  }
  private state(
    id: string,
    segment?: number,
  ): {
    launchId: string;
    segment?: number;
    events: { id: string; sha256: string; identity: FileIdentity; reportIdentity: FileIdentity | null }[];
  } {
    const state = JSON.parse(
      read(this.file(id, segment === undefined ? 'state.json' : `state.${segment}.json`), 4 * JSON_BYTES),
    );
    if (state.launchId !== id || !Array.isArray(state.events) || state.events.length > 256)
      throw new Error('The dispatch state is invalid.');
    return state;
  }
  private save(id: string, state: unknown): void {
    writeFileAtomically(this.file(id, 'state.json'), JSON.stringify(state), this.replace, 0o600, false);
  }
  private consumption(id: string, eventId: string): EventState {
    const file = this.file(id, `${eventId}.consumption.json`);
    return fs.existsSync(file) ? JSON.parse(read(file)) : {};
  }
  private saveConsumption(id: string, eventId: string, state: EventState): void {
    writeFileAtomically(
      this.file(id, `${eventId}.consumption.json`),
      JSON.stringify(state),
      this.replace,
      0o600,
      false,
    );
  }
  // A caller that passes `hold` keeps the lock after `work` while `hold.keep()` is true, and reenters it on its next
  // call. Other callers find a live owner until a later call or `release` ends the hold.
  // A caller that passes `observes` names it in the owner record. A caller that takes the lock from such an owner
  // after that owner ended first writes `<name>.lost`, because the ended owner can have lost what it observed.
  private lock<T>(id: string, work: () => T, name = 'write', hold?: LockHold, observes = false): T {
    this.launch(id);
    const file = this.file(id, `${name}.lock`);
    const kept = hold?.owner;
    const temporary = kept ? null : this.file(id, `${name}.${process.pid}.${randomUUID()}.lock`);
    const owner =
      kept ??
      JSON.stringify({ pid: process.pid, token: randomUUID(), launchId: id, ...(observes ? { observes } : {}) });
    if (temporary) exclusive(temporary, owner);
    let acquired = Boolean(kept);
    let failure: { error: unknown } | undefined;
    let result: T | undefined;
    try {
      let target = file;
      if (kept) {
        /* This caller already holds the lock. */
      } else if (fs.existsSync(file)) {
        let current = file;
        for (let steps = 0; ; steps++) {
          const heldText = current === file ? readChanging(current) : read(current);
          const held = JSON.parse(heldText);
          if (held.launchId !== id || !Number.isSafeInteger(held.pid) || held.pid < 1 || !DISPATCH_ID.test(held.token))
            throw new Error('The dispatch write owner is unavailable.');
          if (steps >= 32) {
            // Retained successors keep stale readers safe when the bounded walk advances its head.
            writeFileAtomically(file, heldText, this.replace, 0o600, false);
            throw new Error('The dispatch write changed during recovery. Try again.');
          }
          const successor = this.file(id, `${name}.${held.token}.next.lock`);
          if (fs.existsSync(successor)) {
            current = successor;
            continue;
          }
          const released = this.file(id, `${name}.${held.token}.released`);
          if (fs.existsSync(released) && read(released) === heldText) {
            target = successor;
            break;
          }
          let dead = false;
          try {
            process.kill(held.pid, 0);
          } catch (error) {
            dead = (error as NodeJS.ErrnoException).code === 'ESRCH';
          }
          if (!dead) throw new Error('Another process holds this dispatch write.');
          if (held.observes === true) mark(this.file(id, `${name}.lost`), heldText);
          target = successor;
          break;
        }
      }
      if (temporary) {
        // Each immutable predecessor admits one successor, including concurrent dead-owner recovery.
        fs.linkSync(temporary, target);
        acquired = true;
        if (target !== file) writeFileAtomically(file, owner, this.replace, 0o600, false);
      }
      result = work();
    } catch (error) {
      failure = { error };
    }
    try {
      if (acquired && hold?.keep()) hold.owner = owner;
      else if (acquired) this.release(id, name, owner, hold);
      if (temporary) fs.unlinkSync(temporary);
    } catch (error) {
      if (failure)
        throw Object.assign(
          new AggregateError([failure.error, error], String(failure.error), { cause: failure.error }),
          {
            code: (failure.error as NodeJS.ErrnoException)?.code,
          },
        );
      throw error;
    }
    if (failure) throw failure.error;
    return result!;
  }
  private release(id: string, name: string, owner: string, hold?: LockHold) {
    exclusive(this.file(id, `${name}.${JSON.parse(owner).token}.released`), owner);
    if (hold) hold.owner = undefined;
  }
}
