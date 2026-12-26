// The stores of compressed rollout facts. One directory per store holds an `epoch` file, the lock `backfill.lock`,
// segments of one JSON line per revision, compacted shards and the manifests that name them. Only the worker writes.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { processIsRunning, temporaryWriterGone, writeFileAtomically } from './atomicfile';
import { CODEX_META_VERSION, createExclusive, releaseCodexOpeningsLock, takeCodexOpeningsLock } from './codexopenings';
import { openingRecordOf, readRolloutStat, ROLLOUT_NAME, type CodexSessionMeta } from './codex';
import { hashCompressedRollout, readCompressedFirstRecord, sameStat } from './compressedrollouts';
import type { DerivedTitleEntry } from './derivedcache';
import { METADATA_GENERATIONS } from './derivedcache';
import { holdsBareBedrockBasis, nameBareBedrockBasis } from './pricing';
import {
  keepHigherSpend,
  normalizeWorkspace,
  PROJECT_SPEND_PARSER_GENERATIONS,
  spendDisplayRecord,
  spendFileName,
  spendParserCurrent,
  type SpendDisplayRecord,
  type SpendFileIndex,
} from './projectspend';
import { parseRollingSpend } from './projectspendstate';

// Versions the required fields and derivation of a stored entry. Optional rolling detail can be absent.
export const COMPRESSED_FACTS_VERSION = 1;
export const COMPRESSED_FACTS_STORE = 'compressed-rollout-facts-v1';
export const COMPRESSED_OPENINGS_STORE = 'compressed-rollout-openings-v1';

export const STORE_LOCK = 'backfill.lock';
const EPOCH_FILE = 'epoch';
const SEGMENT_BYTES = 4 * 1024 * 1024;
const COMPACT_SEGMENTS = 32;
const COMPACT_INTERVAL_MS = 300_000;
const RENEW_MS = 10_000;
// After an abandonment the holder waits a random time in this range before it takes the lock again.
const RETRY_MIN_MS = 5_000;
const RETRY_SPREAD_MS = 25_000;
// A holder with no work left releases the lock after this time, so an idle window holds no lease.
const IDLE_RELEASE_MS = 20_000;
const READ_CHUNK = 64 * 1024;
// An entry above this many bytes drops its title entry. The row keeps a carried name and its cost.
export const COMPRESSED_ENTRY_TITLE_BYTES = 1024 * 1024;
// The worker posts at most this many bytes of entries in one batch, or one larger record.
export const COMPRESSED_BATCH_BYTES = 4 * 1024 * 1024;
const COMPRESSED_BATCH_INTERVAL_MS = 1_000;
// A worker step that prepares a list of names holds the worker for at most this long.
const NAME_SLICE_MS = 25;

// The facts of one compressed rollout. An entry with `adoptionFailed` or `nameOnly` holds no facts, and the backfill
// reads the names it marks first.
export interface CompressedFactEntry {
  file: string;
  // `canonicalPath` of the rollout without `.zst`.
  pairKey: string;
  factsVersion: number;
  codexMetaVersion: number;
  metadataGeneration: number;
  spendGeneration: number;
  // The physical size and modification time of the `.jsonl.zst`. A name-only record has neither.
  size?: number;
  mtimeMs?: number;
  hash?: string;
  threadId?: string | null;
  decodedLength?: number;
  skippedRecords?: number;
  undercount?: boolean;
  // True when the decode ended on a frame boundary. An adopted entry is complete, because its plain record was.
  complete?: boolean;
  adopted?: boolean;
  adoptionFailed?: boolean;
  nameOnly?: boolean;
  // The backfill could not decode this revision. `unreadableLaunch` names the launch that last tried it, and another
  // launch tries the file once.
  unreadable?: boolean;
  unreadableLaunch?: string;
  title?: DerivedTitleEntry;
  carriedName?: { label: string; fullLabel: string };
  opening?: CodexSessionMeta | null;
  spend?: SpendFileIndex;
}

// The form of an entry that the worker posts and the host keeps: every field of the entry, with a spend record that
// holds the display values of its reducer state in place of that state. The stores keep the full entry.
export type CompressedFactDisplay = Omit<CompressedFactEntry, 'spend'> & { spend?: SpendDisplayRecord };

// The display form of an entry. It never throws, so one malformed entry cannot lose the other entries of its batch.
export function compressedFactDisplay(entry: CompressedFactEntry): CompressedFactDisplay {
  const { spend, ...rest } = entry;
  return spend ? { ...rest, spend: spendDisplayRecord(spend) } : rest;
}

// Entries in display form and their sizes as JSON in UTF-8 bytes: `fullBytes` as the store lines hold them and
// `postedBytes` as the worker posts them.
export interface CompressedFactsPost {
  entries: CompressedFactDisplay[];
  fullBytes: number;
  postedBytes: number;
}

// The place of a line in a store: the epoch, holder token and sequence number of its file, and its byte offset there.
// The merge ranks two lines with equal rank fields by this place.
export interface CompressedStorePosition {
  epoch: number;
  token: string;
  seq: number;
  offset: number;
}

// One entry in display form, as the worker holds it until it posts it. `fullBytes` is the length of its store line
// without the line break, and `postedBytes` the length of the display entry as JSON. `position` is the place of its
// store line, when the reader or the writer knows it.
export interface CompressedPollItem {
  entry: CompressedFactDisplay;
  fullBytes: number;
  postedBytes: number;
  position?: CompressedStorePosition;
}

// What one poll read. `bytes` adds the complete lines that the poll consumed. `records` adds the lines among them that
// parse as entries of a readable version and that the follower does not reject as malformed.
export interface CompressedPollTally {
  bytes: number;
  records: number;
}

// The item of one entry. The caller passes the length of the stored line, so only the display entry serializes.
export function compressedPollItem(
  entry: CompressedFactEntry,
  fullBytes: number,
  position?: CompressedStorePosition,
): CompressedPollItem {
  const display = compressedFactDisplay(entry);
  const postedBytes = Buffer.byteLength(JSON.stringify(display));
  return position ? { entry: display, fullBytes, postedBytes, position } : { entry: display, fullBytes, postedBytes };
}

// The entries of the items and the sums of their sizes.
export function compressedFactsPost(items: readonly CompressedPollItem[]): CompressedFactsPost {
  let fullBytes = 0;
  let postedBytes = 0;
  for (const item of items) {
    fullBytes += item.fullBytes;
    postedBytes += item.postedBytes;
  }
  return { entries: items.map((item) => item.entry), fullBytes, postedBytes };
}

// The number of leading items that one batch takes: items up to `bytes` of the given size, or one larger item alone.
export function compressedBatchLength<Item>(
  items: Iterable<Item>,
  size: (item: Item) => number,
  bytes = COMPRESSED_BATCH_BYTES,
): number {
  let taken = 0;
  let total = 0;
  for (const item of items) {
    const length = size(item);
    if (taken && total + length > bytes) break;
    taken++;
    total += length;
  }
  return taken;
}

export interface CompressedStorePaths {
  facts: string;
  openings: string;
}

export interface CompressedAdoptionInput {
  twin: string;
  plain: string;
  plainMtimeMs: number;
  title?: DerivedTitleEntry;
  opening?: CodexSessionMeta | null;
  // The plain spend record, when it is complete. A record of an older generation holds figures to read again.
  spend?: SpendFileIndex;
}

export interface CompressedAdoptionResult {
  adopted: boolean;
  entry: CompressedFactEntry;
  // The stat of the twin that the header read and the hash covered.
  revision: ReturnType<typeof readRolloutStat>;
}

// The pair key of a twin: the canonical path of the rollout without `.zst`. The plain file can be gone, so the twin's
// directory supplies the physical path and a pair under a junction alias still meets the ledger's path. A caller with
// many names passes `directories`, which keeps each resolved directory.
export function compressedPairKey(twin: string, directories: Map<string, string> = new Map()): string {
  const directory = path.dirname(twin);
  let real = directories.get(directory);
  if (real === undefined) {
    try {
      real = fs.realpathSync.native(directory);
    } catch {
      // A directory that cannot be resolved keeps its name.
      real = directory;
    }
    directories.set(directory, real);
  }
  return normalizeWorkspace(path.join(real, path.basename(twin).replace(/\.zst$/, '')));
}

// The session id of a spend record, read by pair key from the openings that have a session id. The last opening of a
// pair key wins. A pair key ends in the file name. So a record whose `spendFileName` matches no opening answers null,
// and its directory stays unresolved. A null name of an opening turns this filter off, and a null name of a record
// passes it. `directories` keeps each directory that the lookup tried, under its own name when it cannot be resolved.
export function compressedSessionIdLookup(
  openings: Iterable<readonly [file: string, sessionId: string | null | undefined]>,
  directories: Map<string, string> = new Map(),
): (file: string) => string | null {
  const sessionIds = new Map<string, string>();
  const names = new Set<string>();
  let filterByName = true;
  for (const [file, sessionId] of openings) {
    if (!sessionId) continue;
    sessionIds.set(compressedPairKey(file, directories), sessionId);
    const name = spendFileName(file);
    if (name === null) filterByName = false;
    else names.add(name);
  }
  return (file) => {
    if (filterByName) {
      const name = spendFileName(file);
      if (name !== null && !names.has(name)) return null;
    }
    return sessionIds.get(compressedPairKey(file, directories)) ?? null;
  };
}

// The session a rollout belongs to: the id of its opening, or the id in its file name for an opening with none.
export function sessionKeyOf(file: string, opening: CodexSessionMeta | null | undefined): string | null {
  return opening?.sessionId ?? ROLLOUT_NAME.exec(path.basename(file).replace(/\.zst$/, ''))?.[1] ?? null;
}

// Take the facts of a plain rollout for its twin. The twin's first line must be an opening of the same thread, the
// times must be equal and the plain spend record must be complete and current. The twin's stat is one revision across
// the header read and the hash. Anything else discards the plain facts, and the entry marks the twin for the backfill.
export async function adoptCompressedTwin(
  input: CompressedAdoptionInput,
  hash: typeof hashCompressedRollout = hashCompressedRollout,
): Promise<CompressedAdoptionResult> {
  const stat = readRolloutStat(input.twin);
  let first: string | null = null;
  try {
    first = await readCompressedFirstRecord(input.twin, COMPRESSED_ENTRY_TITLE_BYTES);
  } catch {
    first = null;
  }
  const opening = openingRecordOf(first);
  const threadId = opening?.sessionId ?? null;
  const expected = sessionKeyOf(input.plain, input.opening);
  const failed = (): CompressedAdoptionResult => ({
    adopted: false,
    revision: stat,
    entry: {
      file: input.twin,
      pairKey: compressedPairKey(input.twin),
      ...compressedEntryVersions(),
      ...(stat ? { size: stat.size, mtimeMs: stat.mtimeMs } : {}),
      threadId,
      adoptionFailed: true,
    },
  });
  if (
    first === null ||
    !stat ||
    !threadId ||
    threadId !== expected ||
    stat.mtimeMs !== input.plainMtimeMs ||
    !input.spend ||
    input.spend.complete === false ||
    !spendParserCurrent(input.spend.parserKind, input.spend.parserGeneration)
  )
    return failed();
  const hashed = await hash(input.twin);
  if (!hashed || !sameStat(hashed.stat, stat) || !sameStat(readRolloutStat(input.twin), stat)) return failed();
  return {
    adopted: true,
    revision: stat,
    entry: {
      file: input.twin,
      pairKey: compressedPairKey(input.twin),
      ...compressedEntryVersions(),
      size: hashed.stat.size,
      mtimeMs: hashed.stat.mtimeMs,
      hash: hashed.hash,
      threadId,
      complete: true,
      adopted: true,
      skippedRecords: 0,
      undercount: false,
      ...(input.title ? { title: { ...input.title, size: hashed.stat.size, mtimeMs: hashed.stat.mtimeMs } } : {}),
      opening: input.opening ?? opening,
      spend: input.spend,
    },
  };
}

// The placing opening of an adopted entry for the machine store.
export function compressedOpeningEntry(entry: CompressedFactEntry): CompressedFactEntry {
  return {
    file: entry.file,
    pairKey: entry.pairKey,
    factsVersion: entry.factsVersion,
    codexMetaVersion: entry.codexMetaVersion,
    metadataGeneration: entry.metadataGeneration,
    spendGeneration: entry.spendGeneration,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    threadId: entry.threadId,
    opening: entry.opening,
  };
}

// Optional rolling detail does not count against the title limit.
export function boundedCompressedEntry(entry: CompressedFactEntry): CompressedFactEntry {
  if (!entry.title) return entry;
  const sized = entry.spend?.rolling ? { ...entry, spend: { ...entry.spend, rolling: undefined } } : entry;
  if (Buffer.byteLength(JSON.stringify(sized)) < COMPRESSED_ENTRY_TITLE_BYTES) return entry;
  const { title, ...rest } = entry;
  return { ...rest, carriedName: { label: title.label, fullLabel: title.fullLabel } };
}

// An entry as its store line holds it, and the UTF-8 length of that line with its line break. A line that the writer
// stored also carries its place in the store.
export interface CompressedStoredLine {
  entry: CompressedFactEntry;
  bytes: number;
  position?: CompressedStorePosition;
}

// The bounded entry, the line that the writer stores for it and the length of that line.
export function compressedStoreLine(entry: CompressedFactEntry): CompressedStoredLine & { line: string } {
  const bounded = boundedCompressedEntry(entry);
  const line = `${JSON.stringify(bounded)}\n`;
  return { entry: bounded, line, bytes: Buffer.byteLength(line) };
}

// A marked derivation never replaces a higher total. The entry keeps the higher spend record and takes the mark. The
// worker applies it to full entries and the host to display entries.
export function withKeptUndercount<Entry extends CompressedFactEntry | CompressedFactDisplay>(
  previous: Entry | undefined,
  next: Entry,
): Entry {
  if (!previous?.spend || !next.undercount || !next.spend) return next;
  const spend = keepHigherSpend(previous.spend, next.spend);
  if (spend !== previous.spend) return next;
  // A kept record that holds a bare Bedrock basis names its 1.1, so no load reads the rollout again for that basis.
  const text = JSON.stringify(spend);
  const named = holdsBareBedrockBasis(text) ? JSON.parse(nameBareBedrockBasis(text)) : spend;
  return { ...next, spend: named, undercount: true };
}

// The version stamps of a new entry, as of this build.
export function compressedEntryVersions(): Pick<
  CompressedFactEntry,
  'factsVersion' | 'codexMetaVersion' | 'metadataGeneration' | 'spendGeneration'
> {
  return {
    factsVersion: COMPRESSED_FACTS_VERSION,
    codexMetaVersion: CODEX_META_VERSION,
    metadataGeneration: METADATA_GENERATIONS.codex,
    spendGeneration: PROJECT_SPEND_PARSER_GENERATIONS.codex,
  };
}

// True when the entry's title entry has this build's title versions. The row shows a carried name otherwise.
export function compressedTitleCurrent(
  entry: Pick<CompressedFactEntry, 'factsVersion' | 'metadataGeneration'>,
): boolean {
  return entry.factsVersion === COMPRESSED_FACTS_VERSION && entry.metadataGeneration === METADATA_GENERATIONS.codex;
}

// An entry is current when its stat matches the file and each version matches this build.
export function compressedEntryCurrent(
  entry: CompressedFactEntry,
  stat: { size: number; mtimeMs: number } | null,
): boolean {
  return (
    !!stat &&
    entry.size === stat.size &&
    entry.mtimeMs === stat.mtimeMs &&
    entry.factsVersion === COMPRESSED_FACTS_VERSION &&
    entry.codexMetaVersion === CODEX_META_VERSION &&
    entry.metadataGeneration === METADATA_GENERATIONS.codex &&
    entry.spendGeneration === PROJECT_SPEND_PARSER_GENERATIONS.codex
  );
}

// A name that a store file carries, split into its parts. `seq` counts the files of one holder, so a name is unique.
const STORE_FILE = /^(segment|shard|manifest)-(\d+)-(.+)-(\d+)$/;
// `<target>.<token>.<time>.tmp`, with a token of `<pid>.<uuid>`.
const STORE_TEMPORARY = /^(.+)\.(\d+)\.([0-9a-f-]+)\.(\d+)\.tmp$/;

interface StoreName {
  name: string;
  kind: 'segment' | 'shard' | 'manifest';
  epoch: number;
  token: string;
  seq: number;
}

function storeName(name: string): StoreName | null {
  const parts = STORE_FILE.exec(name);
  return parts
    ? { name, kind: parts[1] as StoreName['kind'], epoch: Number(parts[2]), token: parts[3], seq: Number(parts[4]) }
    : null;
}

export interface StoreManifest {
  factsVersion: number;
  epoch: number;
  token: string;
  seq: number;
  shards: string[];
  inputs: string[];
}

function parseManifest(text: string): StoreManifest | null {
  try {
    const value = JSON.parse(text) as Partial<StoreManifest>;
    return typeof value.factsVersion === 'number' &&
      Array.isArray(value.shards) &&
      Array.isArray(value.inputs) &&
      typeof value.epoch === 'number' &&
      typeof value.token === 'string' &&
      typeof value.seq === 'number'
      ? (value as StoreManifest)
      : null;
  } catch {
    return null;
  }
}

function readManifest(directory: string, name: string, onUnreadable?: (name: string) => void): StoreManifest | null {
  try {
    return parseManifest(fs.readFileSync(path.join(directory, name), 'utf8'));
  } catch {
    onUnreadable?.(name);
    return null;
  }
}

// One read of the fact lines of a file. The callback gets each complete line and its byte offset, so a caller holds one
// line at a time. A trailing line without a line break is skipped. A file that cannot be read throws.
// `start` skips the bytes that an earlier read already gave. The result counts the bytes read.
function eachLine(
  file: string,
  line: (text: Buffer, offset: number) => boolean | void,
  open: (file: string) => number = openForRead,
  start = 0,
): number {
  const fd = open(file);
  let total = 0;
  try {
    const chunk = Buffer.allocUnsafe(READ_CHUNK);
    let held: Buffer = Buffer.alloc(0);
    let heldAt = start;
    let position = start;
    while (true) {
      const read = fs.readSync(fd, chunk, 0, READ_CHUNK, position);
      if (read === 0) return total;
      total += read;
      const bytes = Buffer.concat([held, chunk.subarray(0, read)]);
      position += read;
      let from = 0;
      for (let end = bytes.indexOf(0x0a, from); end >= 0; end = bytes.indexOf(0x0a, from)) {
        if (line(bytes.subarray(from, end), heldAt + from) === false) return total;
        from = end + 1;
      }
      held = bytes.subarray(from);
      heldAt += from;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function openForRead(file: string): number {
  return fs.openSync(file, 'r');
}

// A reader skips a file that it cannot read, because a compaction can retire any file at any time.
function eachReadableLine(file: string, line: (text: Buffer, offset: number) => boolean | void): void {
  try {
    eachLine(file, line);
  } catch {
    // The file is gone or cannot be read.
  }
}

function parseEntry(text: string): CompressedFactEntry | null {
  try {
    const value = JSON.parse(text) as Partial<CompressedFactEntry>;
    // Spend with a bare Bedrock basis matches no generation, so the backfill reads the rollout again.
    if (holdsBareBedrockBasis(text)) value.spendGeneration = 0;
    return typeof value.file === 'string' && typeof value.factsVersion === 'number' && typeof value.pairKey === 'string'
      ? (value as CompressedFactEntry)
      : null;
  } catch {
    return null;
  }
}

// A newer build's file stays untouched. An older version is a stale candidate that still carries names and spend.
function readableFactsVersion(version: number | null): boolean {
  return version === null || version <= COMPRESSED_FACTS_VERSION;
}

// The physical stat that ranks an entry against its rollout, in the precision that adoption stores.
export function compressedPhysicalStat(file: string): { size: number; mtimeMs: number } | null {
  return readRolloutStat(file);
}

// The fact version of a store file, from its first complete line. Null when the file holds no complete line.
function fileFactsVersion(file: string): number | null {
  let version: number | null = null;
  eachReadableLine(file, (line) => {
    const entry = parseEntry(line.toString('utf8'));
    version = entry ? entry.factsVersion : null;
    return false;
  });
  return version;
}

// The fields of an entry that the merge ranks, kept apart from the entry so a compaction holds no entry body.
interface RankFields {
  file: string;
  pairKey: string;
  factsVersion: number;
  size?: number;
  mtimeMs?: number;
  decodedLength?: number;
  adoptionFailed?: boolean;
  nameOnly?: boolean;
}

function rankFields(entry: RankFields): RankFields {
  return {
    file: entry.file,
    pairKey: entry.pairKey,
    factsVersion: entry.factsVersion,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    decodedLength: entry.decodedLength,
    adoptionFailed: entry.adoptionFailed,
    nameOnly: entry.nameOnly,
  };
}

// An entry without its title entry and spend record. The worker keeps it to plan the backfill, and the host sends it to
// a new worker, so that worker reads no store bytes it already answered.
export type CompressedEntrySeed = Omit<CompressedFactEntry, 'title' | 'spend' | 'carriedName'>;

export function compressedEntrySeed(entry: CompressedFactEntry | CompressedFactDisplay): CompressedEntrySeed {
  const { title: _title, spend: _spend, carriedName: _carried, ...seed } = entry;
  return seed;
}

export interface CompressedLoadResume {
  consumed: [string, number][];
  entries: CompressedEntrySeed[];
  // The names the store holds with no facts, which the offsets cover and the host holds only as paths.
  nameOnly?: string[];
}

// The rank fields of a line and its place in the store. `seq` orders a holder's files in the order it wrote them.
export interface CompressedRankedLine extends CompressedStorePosition {
  entry: RankFields;
}

interface RankedEntry extends CompressedRankedLine {
  // The file that holds the line.
  input: string;
}

// Greater when `left` ranks first. Current fact version first, then an equal stat, then greater mtimeMs and size, then
// an entry with a decoded length, an entry with facts, the higher epoch, the greater holder token and the later line.
export function compareRankedEntries(
  left: CompressedRankedLine,
  right: CompressedRankedLine,
  stat: { size: number; mtimeMs: number } | null,
): number {
  const fields = compareRankFields(left.entry, right.entry, stat);
  if (fields) return fields;
  if (left.epoch !== right.epoch) return left.epoch - right.epoch;
  if (left.token !== right.token) return left.token > right.token ? 1 : -1;
  return left.seq - right.seq || left.offset - right.offset;
}

// The part of the merge ranking that reads the fields of the entries and not their place in the store.
function compareRankFields(a: RankFields, b: RankFields, stat: { size: number; mtimeMs: number } | null): number {
  const version =
    Number(a.factsVersion === COMPRESSED_FACTS_VERSION) - Number(b.factsVersion === COMPRESSED_FACTS_VERSION);
  if (version) return version;
  const equal = (entry: RankFields) => (!!stat && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs ? 1 : 0);
  const statRank = equal(a) - equal(b);
  if (statRank) return statRank;
  const mtime = (a.mtimeMs ?? -1) - (b.mtimeMs ?? -1);
  if (mtime) return mtime;
  const size = (a.size ?? -1) - (b.size ?? -1);
  if (size) return size;
  const decoded = Number(a.decodedLength !== undefined) - Number(b.decodedLength !== undefined);
  if (decoded) return decoded;
  const withFacts = (entry: RankFields) => (entry.adoptionFailed || entry.nameOnly ? 0 : 1);
  // An `unreadable` entry with no facts carries `nameOnly`, so this rank also orders it below an entry with facts.
  return withFacts(a) - withFacts(b);
}

interface StoreView {
  // The fact-version files that a reader merges, in reading order.
  inputs: StoreName[];
  manifests: StoreName[];
  valid: StoreManifest[];
  current: StoreManifest | null;
  retired: Set<string>;
}

// An absent store is empty. Any other failure tells the caller that the read did not see the store.
function listDirectory(directory: string, onUnreadable?: (name: string) => void): string[] {
  try {
    return fs.readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onUnreadable?.(directory);
    return [];
  }
}

// The files that this build can read: its own fact version and older ones. A manifest is valid when all its shards are present. A reader ignores a shard
// that no valid manifest names and skips an input that one names.
function storeView(directory: string, names: readonly string[], onUnreadable?: (name: string) => void): StoreView {
  const present = new Set(names);
  const parsed = names.flatMap((name) => {
    const stored = storeName(name);
    return stored ? [stored] : [];
  });
  const manifests = parsed.filter((stored) => stored.kind === 'manifest');
  const valid: StoreManifest[] = [];
  for (const stored of manifests) {
    const manifest = readManifest(directory, stored.name, onUnreadable);
    if (manifest && readableFactsVersion(manifest.factsVersion) && manifest.shards.every((shard) => present.has(shard)))
      valid.push(manifest);
  }
  valid.sort((left, right) => left.epoch - right.epoch || left.seq - right.seq);
  const current = valid.at(-1) ?? null;
  const named = new Set(valid.flatMap((manifest) => manifest.shards));
  const retired = new Set(valid.flatMap((manifest) => manifest.inputs));
  const inputs = parsed.filter(
    (stored) =>
      (stored.kind === 'segment' || (stored.kind === 'shard' && named.has(stored.name))) && !retired.has(stored.name),
  );
  return { inputs, manifests, valid, current, retired };
}

export interface CompressedStoreRead {
  entries: Map<string, CompressedFactEntry>;
  names: readonly string[];
}

// Merge the store's files into one entry per path. A file or line of a newer fact version is skipped, and an older one
// is a stale candidate.
export function readCompressedStore(
  directory: string,
  statOf: (file: string) => { size: number; mtimeMs: number } | null = () => null,
  onUnreadable?: (name: string) => void,
): CompressedStoreRead {
  const steps = storeReadSteps(directory, statOf, onUnreadable);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

// The same read with a yield after each file, so no step holds the worker past one file of at most 4 MiB and one entry.
export async function readCompressedStoreInSteps(
  directory: string,
  statOf: (file: string) => { size: number; mtimeMs: number } | null,
  yieldStep: () => Promise<void> = yieldToEvents,
  onUnreadable?: (name: string) => void,
): Promise<CompressedStoreRead> {
  const steps = storeReadSteps(directory, statOf, onUnreadable);
  let step = steps.next();
  while (!step.done) {
    await yieldStep();
    step = steps.next();
  }
  return step.value;
}

function yieldToEvents(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function* storeReadSteps(
  directory: string,
  statOf: (file: string) => { size: number; mtimeMs: number } | null,
  onUnreadable?: (name: string) => void,
): Generator<void, CompressedStoreRead, void> {
  const names = listDirectory(directory, onUnreadable);
  const view = storeView(directory, names, onUnreadable);
  const best = new Map<string, { ranked: RankedEntry; entry: CompressedFactEntry }>();
  for (const input of view.inputs) {
    if (!readableFactsVersion(fileFactsVersion(path.join(directory, input.name)))) continue;
    const readLine = (line: Buffer, offset: number) => {
      const entry = parseEntry(line.toString('utf8'));
      if (!entry || !readableFactsVersion(entry.factsVersion)) return;
      const ranked: RankedEntry = {
        entry: rankFields(entry),
        epoch: input.epoch,
        token: input.token,
        input: input.name,
        offset,
        seq: input.seq,
      };
      const held = best.get(entry.file);
      if (!held || compareRankedEntries(ranked, held.ranked, statOf(entry.file)) > 0)
        best.set(entry.file, { ranked, entry });
    };
    try {
      eachLine(path.join(directory, input.name), readLine);
    } catch {
      // A compaction can retire any file at any time.
      onUnreadable?.(input.name);
    }
    yield;
  }
  const entries = new Map<string, CompressedFactEntry>();
  let cheap = 0;
  for (const [file, { entry }] of best) {
    best.delete(file);
    entries.set(file, validateCompressedSpend(entry));
    if (entry.spend || ++cheap === 128) {
      yield;
      cheap = 0;
    }
  }
  return { entries, names };
}

function validateCompressedSpend(entry: CompressedFactEntry): CompressedFactEntry {
  if (entry.spend?.rolling === undefined) return entry;
  const { spend, ...rest } = entry;
  const { rolling: timing, ...saved } = spend;
  const rolling = parseRollingSpend(timing);
  return { ...rest, spend: rolling ? { ...saved, rolling } : saved };
}

// The line that starts at `offset`, or null when it has no line break. A file that cannot be read throws.
function readLineAt(file: string, offset: number, open: (file: string) => number): string | null {
  const fd = open(file);
  try {
    const parts: Buffer[] = [];
    const chunk = Buffer.allocUnsafe(READ_CHUNK);
    let position = offset;
    while (true) {
      const read = fs.readSync(fd, chunk, 0, READ_CHUNK, position);
      if (read === 0) return null;
      const end = chunk.subarray(0, read).indexOf(0x0a);
      if (end >= 0) {
        parts.push(Buffer.from(chunk.subarray(0, end)));
        return Buffer.concat(parts).toString('utf8');
      }
      parts.push(Buffer.from(chunk.subarray(0, read)));
      position += read;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function readEpoch(directory: string): { e: number; token: string } | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(directory, EPOCH_FILE), 'utf8')) as {
      e?: unknown;
      token?: unknown;
    };
    return typeof parsed.e === 'number' && typeof parsed.token === 'string'
      ? { e: parsed.e, token: parsed.token }
      : null;
  } catch {
    return null;
  }
}

function readLockText(lock: string): string | null | 'missing' {
  try {
    return fs.readFileSync(lock, 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : null;
  }
}

// Every field of an entry that a reader can see change. A later file that repeats these values is not new for a host.
function compressedEntryMark(entry: CompressedEntrySeed): string {
  return [
    entry.size,
    entry.mtimeMs,
    entry.hash,
    entry.factsVersion,
    entry.codexMetaVersion,
    entry.metadataGeneration,
    entry.spendGeneration,
    entry.decodedLength,
    entry.complete,
    entry.adopted,
    entry.adoptionFailed,
    entry.nameOnly,
    entry.undercount,
    entry.unreadable,
    entry.unreadableLaunch,
  ].join('|');
}

export function compressedEntrySame(left: CompressedEntrySeed, right: CompressedEntrySeed): boolean {
  return compressedEntryMark(left) === compressedEntryMark(right);
}

// Reads one store as it changes. The first poll reads every file. Each later poll lists the store and reads only the
// bytes appended since, so another window's entry arrives without a restart.
export class CompressedStoreFollower {
  private readonly consumed = new Map<string, number>();
  private readonly best = new Map<string, { ranked: RankedEntry; mark: string }>();
  private readonly seeds = new Map<string, CompressedEntrySeed>();
  // The bytes every poll read so far, without the version probe of a new file.
  bytesRead = 0;

  constructor(
    readonly directory: string,
    private readonly statOf: typeof compressedPhysicalStat = compressedPhysicalStat,
    private readonly yieldStep: () => Promise<void> = yieldToEvents,
  ) {}

  // A new worker starts from what the host holds, so its first poll reads only the bytes appended since the last reply.
  // A seed ranks below any line that ties it, because a later line wins a tie.
  seed(resume: CompressedLoadResume): void {
    for (const [name, end] of resume.consumed) this.consumed.set(name, end);
    const nameSeeds = (resume.nameOnly ?? []).map((file): CompressedEntrySeed => ({
      file,
      pairKey: '',
      ...compressedEntryVersions(),
      nameOnly: true,
    }));
    for (const seed of [...nameSeeds, ...resume.entries]) {
      this.best.set(seed.file, {
        ranked: { entry: rankFields(seed), epoch: -1, token: '', input: '', offset: -1, seq: -1 },
        mark: compressedEntryMark(seed),
      });
      this.seeds.set(seed.file, seed);
    }
  }

  // The byte offset that every poll reached in each store file.
  offsets(): [string, number][] {
    return [...this.consumed];
  }

  // The newest entry of each path that a poll or the seed gave, without its title entry and spend record.
  known(): ReadonlyMap<string, CompressedEntrySeed> {
    return this.seeds;
  }

  // The entries that are new or changed since the last poll, in display form. The follower keeps no full entry after
  // the read of its line. `tally` adds what this poll reads, also when another poll of the follower runs in its yields.
  async poll(tally?: CompressedPollTally): Promise<CompressedPollItem[]> {
    const names = listDirectory(this.directory);
    const view = storeView(this.directory, names);
    const present = new Set(names);
    for (const name of this.consumed.keys()) if (!present.has(name)) this.consumed.delete(name);
    const changed = new Map<string, CompressedPollItem>();
    for (const input of view.inputs) {
      if (this.readInput(input, changed, tally)) await this.yieldStep();
    }
    return [...changed.values()];
  }

  // True when the input had new bytes. The tally gets the bytes up to the offset that the read reached, also when the
  // read throws, so it never holds a record without its bytes.
  private readInput(input: StoreName, changed: Map<string, CompressedPollItem>, tally?: CompressedPollTally): boolean {
    const file = path.join(this.directory, input.name);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return false;
    }
    let consumed = this.consumed.get(input.name);
    if (consumed === undefined) {
      if (!readableFactsVersion(fileFactsVersion(file))) {
        this.consumed.set(input.name, size);
        return false;
      }
      consumed = 0;
    }
    if (size <= consumed) return false;
    let end = consumed;
    let records = 0;
    try {
      this.bytesRead += eachLine(
        file,
        (line, offset) => {
          end = offset + line.length + 1;
          const entry = parseEntry(line.toString('utf8'));
          if (!entry || !readableFactsVersion(entry.factsVersion)) return;
          if (this.rank(entry, line.length, input, offset, changed)) records++;
        },
        openForRead,
        consumed,
      );
    } catch {
      // The file went away. The next listing no longer names it.
    }
    this.consumed.set(input.name, end);
    if (tally) {
      tally.bytes += end - consumed;
      tally.records += records;
    }
    return true;
  }

  // A winning line with a new mark becomes a poll item before the follower records its mark and seed. `fullBytes` is
  // the length of the line without its line break. False for a line that counts as malformed.
  private rank(
    entry: CompressedFactEntry,
    fullBytes: number,
    input: StoreName,
    offset: number,
    changed: Map<string, CompressedPollItem>,
  ): boolean {
    const ranked: RankedEntry = {
      entry: rankFields(entry),
      epoch: input.epoch,
      token: input.token,
      input: input.name,
      offset,
      seq: input.seq,
    };
    const held = this.best.get(entry.file);
    if (held && compareRankedEntries(ranked, held.ranked, this.statOf(entry.file)) <= 0) return true;
    const mark = compressedEntryMark(entry);
    const position = { epoch: input.epoch, token: input.token, seq: input.seq, offset };
    let item: CompressedPollItem | null = null;
    if (held?.mark !== mark) {
      try {
        item = compressedPollItem(validateCompressedSpend(entry), fullBytes, position);
      } catch (error) {
        // A line nested too deep to serialize counts as malformed. Any other error leaves the read.
        if (tooDeepToSerialize(error)) return false;
        throw error;
      }
    }
    this.best.set(entry.file, { ranked, mark });
    this.seeds.set(entry.file, compressedEntrySeed(entry));
    if (item) changed.set(entry.file, item);
    else {
      // A copy of the pending mark that ranks higher gives the pending item its place, so the fence ranks the copy
      // that the follower ranks.
      const pending = changed.get(entry.file);
      if (pending) pending.position = position;
    }
    return true;
  }
}

// True for the error that JSON.stringify throws on a value nested deeper than the call stack.
function tooDeepToSerialize(error: unknown): boolean {
  return error instanceof RangeError && error.message.includes('call stack');
}

// The items from index `start` on, without a copy of the array.
function* itemsFrom<Item>(items: readonly Item[], start: number): Generator<Item> {
  for (let at = start; at < items.length; at++) yield items[at];
}

// Post items as batches of at most 4 MiB of posted JSON, or one larger item alone, at most one batch per second. The
// last batch stays for the reply. `keep` runs right before each post and before the reply, and an item it refuses
// leaves its batch.
export async function postCompressedBatches(
  items: readonly CompressedPollItem[],
  signal: AbortSignal,
  post: (batch: CompressedFactsPost) => void,
  wait: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
  keep: (item: CompressedPollItem) => boolean = () => true,
): Promise<CompressedFactsPost> {
  const batches: CompressedPollItem[][] = [];
  for (let at = 0; at < items.length;) {
    const length = compressedBatchLength(itemsFrom(items, at), (item) => item.postedBytes);
    batches.push(items.slice(at, at + length));
    at += length;
  }
  for (let at = 0; at < batches.length - 1 && !signal.aborted; at++) {
    const kept = batches[at].filter(keep);
    if (kept.length) post(compressedFactsPost(kept));
    await wait(COMPRESSED_BATCH_INTERVAL_MS);
  }
  const last = batches.at(-1);
  return compressedFactsPost(signal.aborted || !last ? [] : last.filter(keep));
}

export interface CompressedStoreOptions {
  now?: () => number;
  schedule?: (milliseconds: number, run: () => void) => () => void;
  retryDelay?: () => number;
  yieldStep?: () => Promise<void>;
  // True when the rollout path still exists.
  exists?: (file: string) => boolean;
  statOf?: (file: string) => { size: number; mtimeMs: number } | null;
  // Called with the byte count of every store file write.
  wrote?: (bytes: number) => void;
  segmentBytes?: number;
  compactSegments?: number;
  // A hook that throws at a named step, for tests of a crash at that step.
  fault?: (point: string) => void;
  // Opens a compaction input for reading.
  openInput?: (file: string) => number;
  // True when the named segment file still exists.
  segmentPresent?: (file: string) => boolean;
}

// A compaction input could not be read. The compaction ends and retires nothing.
class CompactionInputError extends Error {}

interface OpenSegment {
  name: string;
  fd: number;
  bytes: number;
}

// One writer of a store. It queues entries, holds the lease while it works, and never loses a queued entry to a lost
// lease: an entry leaves the queue only after its line is written and flushed. The holder reports each entry as durable
// only then, so a caller keeps its source until the report.
export class CompressedStoreHolder {
  private readonly lock: string;
  private readonly now: () => number;
  private readonly schedule: (milliseconds: number, run: () => void) => () => void;
  private readonly retryDelay: () => number;
  private readonly yieldStep: () => Promise<void>;
  private readonly exists: (file: string) => boolean;
  private readonly statOf: (file: string) => { size: number; mtimeMs: number } | null;
  private readonly wrote: (bytes: number) => void;
  private readonly faultHook: (point: string) => void;
  // True after the fault hook of a test threw, so the holder stops as a crashed holder does.
  private faulted = false;
  private readonly openInput: (file: string) => number;
  private readonly segmentPresent: (file: string) => boolean;
  private readonly segmentBytes: number;
  private readonly compactSegments: number;

  private readonly queue: CompressedFactEntry[] = [];
  private readonly flushed = new WeakSet<CompressedFactEntry>();
  private readonly revisionTests = new WeakMap<CompressedFactEntry, () => boolean>();
  private readonly storedListeners = new WeakMap<CompressedFactEntry, (stored: CompressedStoredLine) => void>();
  private readonly withdrawn = new WeakSet<CompressedFactEntry>();
  private waiters: { entries: readonly CompressedFactEntry[]; settle: (durable: boolean) => void }[] = [];
  private token: string | null = null;
  private epoch: { e: number; token: string } | null = null;
  private seq = 0;
  private open: OpenSegment | null = null;
  private closedSegments = 0;
  private lastCompaction = 0;
  // A compaction that could not read an input waits for this time before the next one.
  private compactionRetryAt = 0;
  private running: Promise<void> | null = null;
  private cancelRenewal: (() => void) | null = null;
  private cancelRetry: (() => void) | null = null;
  private cancelIdle: (() => void) | null = null;
  private disposed = false;

  constructor(
    readonly directory: string,
    options: CompressedStoreOptions = {},
  ) {
    this.lock = path.join(directory, STORE_LOCK);
    this.now = options.now ?? Date.now;
    this.schedule =
      options.schedule ??
      ((milliseconds, run) => {
        const timer = setTimeout(run, milliseconds);
        timer.unref();
        return () => clearTimeout(timer);
      });
    this.retryDelay = options.retryDelay ?? (() => RETRY_MIN_MS + Math.random() * RETRY_SPREAD_MS);
    this.yieldStep = options.yieldStep ?? yieldToEvents;
    this.exists = options.exists ?? fs.existsSync;
    this.statOf = options.statOf ?? compressedPhysicalStat;
    this.wrote = options.wrote ?? (() => {});
    this.faultHook = options.fault ?? (() => {});
    this.openInput = options.openInput ?? openForRead;
    this.segmentPresent = options.segmentPresent ?? fs.existsSync;
    this.lastCompaction = this.now();
    this.segmentBytes = options.segmentBytes ?? SEGMENT_BYTES;
    this.compactSegments = options.compactSegments ?? COMPACT_SEGMENTS;
  }

  private fault(point: string): void {
    try {
      this.faultHook(point);
    } catch (error) {
      this.faulted = true;
      throw error;
    }
  }

  // True while this holder owns the lease.
  get held(): boolean {
    return this.token !== null;
  }

  get pending(): number {
    return this.queue.length;
  }

  // Queue entries and work them off. The returned promise settles when this run of the queue ends, with one value per
  // entry: true when its line is on disk. A false value leaves the entry queued, and `durable` reports its end.
  // `revisionHolds` runs at the write. A false answer withdraws the entry, and nothing writes its line. `stored` receives
  // each entry as its line holds it, once that line is on disk.
  append(
    entries: readonly CompressedFactEntry[],
    revisionHolds?: () => boolean,
    stored?: (stored: CompressedStoredLine) => void,
  ): Promise<boolean[]> {
    if (revisionHolds) for (const entry of entries) this.revisionTests.set(entry, revisionHolds);
    if (stored) for (const entry of entries) this.storedListeners.set(entry, stored);
    this.queue.push(...entries);
    return this.work().then(() => entries.map((entry) => this.flushed.has(entry)));
  }

  // True when every entry reaches the disk, or false when one is withdrawn or the holder is disposed first.
  durable(entries: readonly CompressedFactEntry[]): Promise<boolean> {
    if (entries.every((entry) => this.flushed.has(entry))) return Promise.resolve(true);
    if (entries.some((entry) => this.withdrawn.has(entry))) return Promise.resolve(false);
    if (this.disposed) return Promise.resolve(false);
    return new Promise((settle) => this.waiters.push({ entries, settle }));
  }

  // True when the entry's revision changed before its write.
  withdrew(entry: CompressedFactEntry): boolean {
    return this.withdrawn.has(entry);
  }

  // Run the queue until it is empty. A failed lease leaves the queue in place and retries after the jitter delay.
  work(): Promise<void> {
    return this.exclusive(() => this.run());
  }

  // One body at a time holds the writes of this holder.
  private exclusive(body: () => Promise<void>): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.running ??= body().then(
      () => {
        this.running = null;
        // An entry that arrives after the last test of the queue starts its own run.
        if (this.queue.length && !this.disposed && !this.cancelRetry) void this.work();
      },
      (error: unknown) => {
        this.running = null;
        // A store error ends this lease. It never reaches the worker, and the queue retries after the jitter delay.
        if (this.faulted) throw error;
        this.abandon();
      },
    );
    return this.running;
  }

  private async run(): Promise<void> {
    while (this.queue.length && !this.disposed) {
      this.cancelIdle?.();
      this.cancelIdle = null;
      if (!this.token && !(await this.takeLease())) {
        this.retryLater();
        return;
      }
      while (this.queue.length && this.token) {
        if (!this.publishBatch()) return;
        if (this.closedSegments >= this.compactSegments && this.compactionAllowed()) await this.compact(false);
        await this.yieldStep();
      }
      if (!this.token) return;
    }
    this.armIdleRelease();
  }

  private compactionAllowed(): boolean {
    return this.now() >= this.compactionRetryAt;
  }

  // The timed compaction waits for the appends to stop, because each one rewrites the whole store. While appends keep
  // arriving, the closed segment limit alone starts a compaction.
  private timedCompactionDue(): boolean {
    return (
      this.closedSegments > 0 &&
      this.now() - this.lastCompaction >= COMPACT_INTERVAL_MS &&
      this.compactionAllowed() &&
      this.segmentsOutweighShards(storeView(this.directory, listDirectory(this.directory)))
    );
  }

  // True when no shard exists or the closed segments hold at least as many bytes as the shards, so a compaction that
  // the segment limit did not force writes at most twice the bytes of the closed segments.
  private segmentsOutweighShards(view: StoreView): boolean {
    let segments = 0;
    let shards = 0;
    for (const stored of view.inputs) {
      if (stored.name === this.open?.name || !this.ownVersion(stored.name)) continue;
      const bytes = this.storedBytes(stored.name);
      if (stored.kind === 'shard') shards += bytes;
      else segments += bytes;
    }
    return shards === 0 || segments >= shards;
  }

  // A file that a compaction already retired holds no bytes.
  private storedBytes(name: string): number {
    try {
      return fs.statSync(path.join(this.directory, name)).size;
    } catch {
      return 0;
    }
  }

  // An append that arrives during the compaction keeps the lease for its own run.
  private async compactWhileIdle(): Promise<void> {
    await this.yieldStep();
    if (this.queue.length) return;
    await this.compact(false);
    if (this.token && !this.queue.length) this.abandonToken();
  }

  private armIdleRelease(): void {
    if (this.token && !this.disposed && !this.cancelIdle)
      this.cancelIdle = this.schedule(IDLE_RELEASE_MS, () => this.releaseIfIdle());
  }

  // Step 2 to step 4 of the abandonment sequence, and the recovery of a takeover.
  private async takeLease(): Promise<boolean> {
    fs.mkdirSync(this.directory, { recursive: true });
    const token = takeCodexOpeningsLock(this.lock, this.now());
    if (token === null) return false;
    const kept = readEpoch(this.directory);
    this.token = token;
    this.fault('takeover:after-lock');
    if (!this.fenceEpoch(kept)) return false;
    this.startRenewal();
    await this.recover();
    return this.token !== null;
  }

  private abandonToken(): void {
    const token = this.token;
    this.closeSegment();
    this.cancelRenewal?.();
    this.cancelRenewal = null;
    this.token = null;
    this.epoch = null;
    if (token) {
      try {
        releaseCodexOpeningsLock(this.lock, token);
      } catch {
        // A lock that cannot be read is left for the stale takeover.
      }
    }
  }

  // Step 4: write `epoch` above the kept value and every epoch in file names, or abandon when `epoch` moved.
  private fenceEpoch(kept: { e: number; token: string } | null): boolean {
    const now = readEpoch(this.directory);
    if ((now?.e ?? 0) !== (kept?.e ?? 0) || now?.token !== kept?.token) {
      this.abandon();
      return false;
    }
    const parsed = listDirectory(this.directory).flatMap((name) => {
      const stored = storeName(name);
      return stored ? [stored.epoch] : [];
    });
    const e = Math.max(kept?.e ?? 0, ...parsed) + 1;
    const value = { e, token: this.token! };
    this.writeAtomically(path.join(this.directory, EPOCH_FILE), JSON.stringify(value));
    this.epoch = value;
    this.seq = 0;
    return true;
  }

  // `durable` syncs a file that must survive a crash, because its inputs are deleted after it.
  private writeAtomically(target: string, text: string, durable = false): void {
    writeFileAtomically(target, text, fs.renameSync, undefined, false, this.token!, durable);
    this.wrote(Buffer.byteLength(text));
  }

  private nextName(kind: 'segment' | 'shard' | 'manifest'): string {
    return `${kind}-${this.epoch!.e}-${this.token}-${this.seq++}`;
  }

  // A check reads the lease token and `epoch`. A failure abandons.
  private check(): boolean {
    const held = this.token;
    if (!held || !this.epoch) return false;
    // A paused holder can remove the live lock once, so a missing lock follows the renewal rule.
    let lock = readLockText(this.lock);
    if (lock === 'missing' && createExclusive(this.lock, held)) lock = held;
    if (lock !== held) {
      this.abandon();
      return false;
    }
    const epoch = readEpoch(this.directory);
    if (epoch?.e !== this.epoch.e || epoch.token !== this.epoch.token) {
      this.abandon();
      return false;
    }
    return true;
  }

  // Every 10 s the holder reads the lock, compares the token and touches the mtime. Another token abandons. A missing
  // lock is created again, and a failed creation abandons.
  private startRenewal(): void {
    this.cancelRenewal?.();
    const tick = () => {
      this.cancelRenewal = this.schedule(RENEW_MS, tick);
      try {
        this.renew();
      } catch {
        this.abandon();
      }
    };
    this.cancelRenewal = this.schedule(RENEW_MS, tick);
  }

  // One renewal. Public for tests that drive the clock.
  renew(): boolean {
    if (!this.token) return false;
    const text = readLockText(this.lock);
    if (text === 'missing') {
      if (!createExclusive(this.lock, this.token)) {
        this.abandon();
        return false;
      }
      return this.renewalEpochHolds();
    }
    if (text !== this.token) {
      this.abandon();
      return false;
    }
    if (!this.renewalEpochHolds()) return false;
    const at = new Date(this.now());
    fs.utimesSync(this.lock, at, at);
    return true;
  }

  // An overwritten epoch ends the lease within one renewal, even with an unchanged lock.
  private renewalEpochHolds(): boolean {
    const epoch = readEpoch(this.directory);
    if (epoch?.e === this.epoch?.e && epoch?.token === this.epoch?.token) return true;
    this.abandon();
    return false;
  }

  // Step 1: stop, close the open segment, release the lock on a token match, then retry while work remains.
  private abandon(): void {
    this.abandonToken();
    this.cancelIdle?.();
    this.cancelIdle = null;
    if (this.queue.length) this.retryLater();
  }

  private retryLater(): void {
    if (this.cancelRetry || this.disposed) return;
    this.cancelRetry = this.schedule(this.retryDelay(), () => {
      this.cancelRetry = null;
      void this.work();
    });
  }

  private closeSegment(): void {
    if (!this.open) return;
    try {
      fs.closeSync(this.open.fd);
    } catch {
      // The holder keeps no descriptor after an error.
    }
    this.open = null;
    this.closedSegments++;
  }

  private publishBatch(): boolean {
    let bytes = 0;
    let taken = 0;
    let oversized = false;
    const lines: string[] = [];
    const stored: CompressedStoredLine[] = [];
    while (taken < this.queue.length && bytes < this.segmentBytes) {
      const entry = this.queue[taken];
      if (this.revisionTests.get(entry)?.() === false) {
        this.queue.splice(taken, 1);
        this.withdrawn.add(entry);
        this.settleWaiters();
        continue;
      }
      const { line, ...written } = compressedStoreLine(entry);
      // A record above 4 MiB gets a segment file of its own.
      if (written.bytes > this.segmentBytes) {
        if (taken) break;
        oversized = true;
        lines.push(line);
        stored.push(written);
        bytes = written.bytes;
        taken = 1;
        break;
      }
      lines.push(line);
      stored.push(written);
      bytes += written.bytes;
      taken++;
    }
    if (!taken) return true;
    if (!this.check()) return false;
    this.fault('segment:checked');
    if (oversized) this.closeSegment();
    const segment = this.open ?? this.openSegment();
    // Each line reports its place in the segment, so the backfill can rank it against a line that a poll read.
    const named = storeName(segment.name)!;
    let offset = segment.bytes;
    for (const written of stored) {
      written.position = { epoch: named.epoch, token: named.token, seq: named.seq, offset };
      offset += written.bytes;
    }
    fs.writeSync(segment.fd, lines.join(''));
    fs.fsyncSync(segment.fd);
    segment.bytes += bytes;
    this.wrote(bytes);
    this.fault('segment:flushed');
    if (!this.flushReachedStore(segment)) return false;
    for (const [at, flushed] of this.queue.splice(0, taken).entries()) {
      this.flushed.add(flushed);
      this.storedListeners.get(flushed)?.(stored[at]);
    }
    this.settleWaiters();
    if (oversized || segment.bytes >= this.segmentBytes) this.closeSegment();
    return true;
  }

  // A holder paused since its publish check can write through the descriptor of a segment that a new holder compacted
  // and deleted. Its line is then in no store file, so the entries stay queued.
  private flushReachedStore(segment: OpenSegment): boolean {
    if (!this.check()) return false;
    if (this.segmentPresent(path.join(this.directory, segment.name))) return true;
    this.abandon();
    return false;
  }

  private settleWaiters(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const waiter of waiting) {
      if (waiter.entries.every((entry) => this.flushed.has(entry))) waiter.settle(true);
      else if (waiter.entries.some((entry) => this.withdrawn.has(entry))) waiter.settle(false);
      else this.waiters.push(waiter);
    }
  }

  private openSegment(): OpenSegment {
    const name = this.nextName('segment');
    const fd = fs.openSync(path.join(this.directory, name), 'a');
    this.open = { name, fd, bytes: 0 };
    return this.open;
  }

  // Recovery at a takeover, before the holder writes any shard, segment or manifest.
  private async recover(): Promise<void> {
    const names = listDirectory(this.directory);
    const view = storeView(this.directory, names);
    this.fault('recovery:start');
    // A holder paused since its listing deletes nothing, because the listing no longer describes the store.
    if (!this.check()) return;
    const current = view.current;
    const keepShards = new Set(current?.shards ?? []);
    for (const stored of view.manifests) {
      if (current && stored.name === this.manifestName(current)) continue;
      const manifest = readManifest(this.directory, stored.name);
      // A newer manifest belongs to a newer build.
      if (manifest && !readableFactsVersion(manifest.factsVersion)) continue;
      this.remove(stored.name);
    }
    if (current) for (const input of current.inputs) this.remove(input);
    for (const name of names) {
      const stored = storeName(name);
      if (stored?.kind === 'shard' && !keepShards.has(name) && this.ownVersion(name)) this.remove(name);
      const temporary = STORE_TEMPORARY.exec(name);
      if (temporary) {
        const pid = Number(temporary[2]);
        const token = `${temporary[2]}.${temporary[3]}`;
        const writtenAt = Number(temporary[4]);
        if (token !== this.token || temporaryWriterGone(pid, writtenAt, this.now(), processIsRunning))
          this.remove(name);
      }
    }
    this.fault('recovery:deleted');
    // Other holders' segments count as closed.
    const after = storeView(this.directory, listDirectory(this.directory));
    this.closedSegments = after.inputs.filter(
      (stored) => stored.kind === 'segment' && this.ownVersion(stored.name),
    ).length;
    if (
      this.closedSegments >= this.compactSegments ||
      after.valid.length > 1 ||
      (this.closedSegments && this.compactionDue(after) && this.segmentsOutweighShards(after))
    ) {
      await this.compact(true);
    }
  }

  // The newest manifest's time tells when any holder compacted last.
  private compactionDue(view: StoreView): boolean {
    if (!view.current) return true;
    try {
      const stat = fs.statSync(path.join(this.directory, this.manifestName(view.current)));
      return this.now() - stat.mtimeMs >= COMPACT_INTERVAL_MS;
    } catch {
      return true;
    }
  }

  private manifestName(manifest: StoreManifest): string {
    return `manifest-${manifest.epoch}-${manifest.token}-${manifest.seq}`;
  }

  private ownVersion(name: string): boolean {
    return readableFactsVersion(fileFactsVersion(path.join(this.directory, name)));
  }

  private remove(name: string): void {
    try {
      fs.rmSync(path.join(this.directory, name), { force: true });
    } catch {
      // A file that cannot be removed stays until the next holder.
    }
  }

  private async compact(recovery: boolean): Promise<void> {
    if (!this.token) return;
    this.closeSegment();
    this.fault('compact:start');
    const names = listDirectory(this.directory);
    const view = storeView(this.directory, names);
    const inputs = view.inputs.filter((stored) => this.ownVersion(stored.name));
    if (!inputs.length) return;
    const shards: string[] = [];
    try {
      await this.compactInputs(view, inputs, shards, recovery);
    } catch (error) {
      if (!(error instanceof CompactionInputError)) throw error;
      // The inputs stay, so every entry stays readable. The shards of this attempt go, and the next attempt waits.
      for (const name of shards) this.remove(name);
      this.compactionRetryAt = this.now() + COMPACT_INTERVAL_MS;
    }
  }

  private readInputLines(input: string, line: (text: Buffer, offset: number) => boolean | void): void {
    try {
      eachLine(path.join(this.directory, input), line, this.openInput);
    } catch (error) {
      throw new CompactionInputError(input, { cause: error });
    }
  }

  private readInputLine(input: string, offset: number): string {
    let text: string | null;
    try {
      text = readLineAt(path.join(this.directory, input), offset, this.openInput);
    } catch (error) {
      throw new CompactionInputError(input, { cause: error });
    }
    if (text === null) throw new CompactionInputError(input);
    return text;
  }

  private async compactInputs(
    view: StoreView,
    inputs: readonly StoreName[],
    shards: string[],
    recovery: boolean,
  ): Promise<void> {
    const best = new Map<string, RankedEntry>();
    for (const input of inputs) {
      this.readInputLines(input.name, (line, offset) => {
        const entry = parseEntry(line.toString('utf8'));
        if (!entry || !readableFactsVersion(entry.factsVersion)) return;
        const ranked: RankedEntry = {
          entry: rankFields(entry),
          epoch: input.epoch,
          token: input.token,
          input: input.name,
          offset,
          seq: input.seq,
        };
        const held = best.get(entry.file);
        if (!held || compareRankedEntries(ranked, held, this.statOf(entry.file)) > 0) best.set(entry.file, ranked);
      });
      await this.yieldStep();
    }
    const kept = [...best.values()]
      .filter(({ entry }) => this.exists(entry.file) || this.exists(entry.file.replace(/\.zst$/, '')))
      .sort((left, right) =>
        left.entry.pairKey < right.entry.pairKey ? -1 : left.entry.pairKey > right.entry.pairKey ? 1 : 0,
      );
    let text = '';
    let bytes = 0;
    const flush = () => {
      if (!text) return true;
      if (!this.check()) return false;
      const name = this.nextName('shard');
      this.writeAtomically(path.join(this.directory, name), text, true);
      shards.push(name);
      this.fault('compact:shard-written');
      text = '';
      bytes = 0;
      return true;
    };
    for (const ranked of kept) {
      const line = `${this.readInputLine(ranked.input, ranked.offset)}\n`;
      text += line;
      bytes += Buffer.byteLength(line);
      if (bytes >= this.segmentBytes) {
        if (!flush()) return;
        await this.yieldStep();
        if (!this.token) return;
      }
    }
    if (!flush()) return;
    if (!this.check()) return;
    this.fault('compact:before-manifest');
    const manifest: StoreManifest = {
      factsVersion: COMPRESSED_FACTS_VERSION,
      epoch: this.epoch!.e,
      token: this.token!,
      seq: this.seq++,
      shards,
      inputs: inputs.map((stored) => stored.name),
    };
    this.writeAtomically(path.join(this.directory, this.manifestName(manifest)), JSON.stringify(manifest), true);
    this.fault('compact:manifest-saved');
    // A holder paused since its last check retires nothing, because a new holder can have removed the shards it named.
    if (!this.check() || !shards.every((shard) => fs.existsSync(path.join(this.directory, shard)))) return;
    for (const input of inputs) this.remove(input.name);
    this.fault('compact:inputs-deleted');
    for (const stored of view.manifests)
      if (stored.name !== this.manifestName(manifest) && this.ownVersionManifest(stored.name)) this.remove(stored.name);
    this.closedSegments = 0;
    this.lastCompaction = this.now();
    this.fault(recovery ? 'recovery:compacted' : 'compact:done');
  }

  private ownVersionManifest(name: string): boolean {
    const manifest = readManifest(this.directory, name);
    return !manifest || readableFactsVersion(manifest.factsVersion);
  }

  private releaseIfIdle(): void {
    this.cancelIdle = null;
    if (!this.token) return;
    if (this.queue.length || this.running) {
      this.armIdleRelease();
      return;
    }
    if (this.timedCompactionDue()) {
      void this.exclusive(() => this.compactWhileIdle());
      return;
    }
    this.abandonToken();
  }

  // Close the segment and release the lock at worker exit or dispose.
  dispose(): void {
    this.disposed = true;
    this.cancelRetry?.();
    this.cancelIdle?.();
    this.cancelRetry = null;
    this.cancelIdle = null;
    this.abandonToken();
    const waiting = this.waiters;
    this.waiters = [];
    for (const waiter of waiting) waiter.settle(false);
  }
}

// Each list from the host is the complete set. A name that the store holds in any form needs no second record, because
// the backfill tests a stored entry for currency. Nothing here decodes a rollout.
export async function recordCompressedNames(
  list: readonly string[],
  holder: CompressedStoreHolder,
  options: {
    now?: () => number;
    yieldStep?: () => Promise<void>;
    statOf?: typeof compressedPhysicalStat;
    // The paths the store holds, when a follower already read it.
    known?: ReadonlyMap<string, unknown>;
  } = {},
): Promise<void> {
  const now = options.now ?? performance.now.bind(performance);
  const yieldStep = options.yieldStep ?? yieldToEvents;
  const stored =
    options.known ??
    (await readCompressedStoreInSteps(holder.directory, options.statOf ?? compressedPhysicalStat, yieldStep)).entries;
  const directories = new Map<string, string>();
  const records: CompressedFactEntry[] = [];
  let sliceStarted = now();
  for (const file of list) {
    if (!stored.has(file))
      records.push({
        file,
        pairKey: compressedPairKey(file, directories),
        ...compressedEntryVersions(),
        nameOnly: true,
      });
    if (now() - sliceStarted >= NAME_SLICE_MS) {
      await yieldStep();
      sliceStarted = now();
    }
  }
  if (records.length) await holder.append(records);
}

// Adopt a twin and record the entry. The result is durable only after the entry's line is on disk, or false when the
// holder is disposed first, so the host keeps the plain path until the entry can no longer be lost. `stored` holds the
// entry and the line length that the writer stored. An entry can wait
// for the lease, so its write first compares the twin with the validated stat. A different stat restarts the adoption.
export async function recordCompressedAdoption(
  adoption: CompressedAdoptionInput,
  facts: CompressedStoreHolder,
  openings: CompressedStoreHolder,
): Promise<CompressedAdoptionResult & { durable: boolean; stored?: CompressedStoredLine }> {
  for (;;) {
    const result = await adoptCompressedTwin(adoption);
    const revisionHolds = result.adopted ? () => sameStat(readRolloutStat(adoption.twin), result.revision) : undefined;
    let stored: CompressedStoredLine | undefined;
    const [written] = await facts.append([result.entry], revisionHolds, (line) => (stored = line));
    const durable = written || (await facts.durable([result.entry]));
    if (!durable && facts.withdrew(result.entry)) continue;
    let openingDurable = true;
    if (durable && result.adopted && result.entry.opening) {
      // A false answer keeps the plain path retained, so a later walk adopts again and writes the opening.
      const opening = compressedOpeningEntry(result.entry);
      const [written] = await openings.append([opening]);
      openingDurable = written || (await openings.durable([opening]));
    }
    return { ...result, durable: durable && openingDurable, ...(stored ? { stored } : {}) };
  }
}
