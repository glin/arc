// The sessions that a transcript can claim, found in its bytes, and the file that saves them for later cost reports.
// The same file saves the sessions that each launch record names.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { retryingReplace, writeFileAtomically } from './atomicfile';
import type { StatedLaunchRow } from './dispatchreceipts';
import { meterRead } from './readmeter';
import { cacheRoot } from './store';

const CLAIMS_VERSION = 1;
const SEARCH_BYTES = 1024 * 1024;
// The most transcripts that one search reads at a time. Each read holds one buffer.
const SEARCH_READS = 8;
// A transcript whose change time is younger than this can change again without a new time.
const SETTLED_MS = 2_000;

const CLAIM_KEY = /(?:session|thread)_id|backgrounded/gi;
const LONGEST_KEY = 'backgrounded'.length;
// What stands between a key and its ID, then the ID, then the quote that ends it. Each separator has one way to match, so
// a long run costs linear time.
const CLAIM_RUN = /^(?:\\(?:u[0-9a-f]{4}|[nrtf]?)|[\s":\x80-\xff])*(?:([0-9a-f-]+)(\\*"?))?/i;
const RUN_BYTES = 4096;
// The bytes at the end of a chunk that can hold the start of an escape.
const PARTIAL_ESCAPE = '\\u0000'.length;
// A letter, a digit, a hyphen, an underscore, a colon, a quote, a backslash or a space as a JSON escape. It can hide a key
// or an ID.
const ESCAPED_TEXT = /\\u00(?:2[02d]|3[0-9a]|[46][1-9a-f]|5[0-9acf]|7[0-9a])/i;
// An unfinished run, its key and a partial escape.
const CARRY_BYTES = RUN_BYTES + LONGEST_KEY + PARTIAL_ESCAPE;

// Lowercase session IDs or ID prefixes. Null marks a transcript whose bytes can hide a claim.
type ClaimTokens = string[] | null;
interface ClaimRow {
  revision: string;
  tokens: ClaimTokens;
}

// Adds each possible claim in `text` to `tokens`. Returns the position from which the next chunk repeats the text, or null
// when the text can hide a claim. Without `last`, a run that reaches the end of the text waits for the next chunk.
function searchChunk(text: string, last: boolean, tokens: Set<string>): number | null {
  if (ESCAPED_TEXT.test(text)) return null;
  for (const key of text.matchAll(CLAIM_KEY)) {
    const from = key.index + key[0].length;
    const [run, id, quote] = CLAIM_RUN.exec(text.slice(from, from + RUN_BYTES))!;
    if (run.length > RUN_BYTES - PARTIAL_ESCAPE) return null;
    if (!last && text.length - from - run.length < PARTIAL_ESCAPE) return key.index;
    if (!id) continue;
    if (key[0].length === LONGEST_KEY) {
      if (id.length >= 8) tokens.add(id.slice(0, 8).toLowerCase());
    } else if (quote.endsWith('"')) tokens.add(id.toLowerCase());
  }
  return Math.max(0, text.length - (LONGEST_KEY - 1));
}

// The device, inode, size, modification time and change time of a file, or null when the file system gives no inode or
// change time.
function transcriptRevision(stat: fs.BigIntStats): string | null {
  return stat.ino && stat.ctimeNs ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
const isText = (value: unknown): value is string => typeof value === 'string';
const isClaimRow = (row: unknown): row is ClaimRow =>
  isRecord(row) &&
  isText(row.revision) &&
  (row.tokens === null || (Array.isArray(row.tokens) && row.tokens.every(isText)));
const isLaunchRow = (row: unknown): row is StatedLaunchRow =>
  isRecord(row) &&
  isText(row.revision) &&
  isText(row.requester) &&
  isText(row.child) &&
  (row.cwd === null || isText(row.cwd));

function savedRows<T>(value: unknown, valid: (row: unknown) => row is T): Map<string, T> {
  const rows = new Map<string, T>();
  if (isRecord(value)) for (const [key, row] of Object.entries(value)) if (valid(row)) rows.set(key, row);
  return rows;
}

function retain(rows: Map<string, unknown>, keys: ReadonlySet<string>): void {
  for (const key of rows.keys()) if (!keys.has(key)) rows.delete(key);
}

// The saved claims of one cost report. Concurrent reports each replace the file, and a lost row costs one search.
export class CostClaims {
  private readonly file = path.join(cacheRoot(), 'cost-claims.json');
  private readonly transcripts: Map<string, ClaimRow>;
  readonly launches: Map<string, StatedLaunchRow>;
  private readonly saved: string;

  constructor() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // A missing or damaged file gives no rows.
    }
    const held = isRecord(parsed) && parsed.version === CLAIMS_VERSION ? parsed : {};
    this.transcripts = savedRows(held.transcripts, isClaimRow);
    this.launches = savedRows(held.launches, isLaunchRow);
    this.saved = this.text();
  }

  // Row order follows the maps, so unchanged rows give an equal text.
  private text(): string {
    return JSON.stringify({
      version: CLAIMS_VERSION,
      transcripts: Object.fromEntries(this.transcripts),
      launches: Object.fromEntries(this.launches),
    });
  }

  save(): void {
    try {
      const text = this.text();
      if (text !== this.saved) writeFileAtomically(this.file, text, retryingReplace(), 0o600);
    } catch {
      // The next report searches again.
    }
  }

  // Drops the row of each transcript that `catalog` lacks.
  retainTranscripts(catalog: ReadonlySet<string>): void {
    retain(this.transcripts, catalog);
  }

  // Drops the row of each launch that `store` lacks.
  retainLaunches(store: ReadonlySet<string>): void {
    retain(this.launches, store);
  }

  // Returns the files whose bytes can hold a claim on a session of `children`, and the files that a search could not read
  // in full. Only a file without a current row is opened.
  async possibleClaimants(
    files: readonly string[],
    children: Iterable<string>,
    signal?: AbortSignal,
  ): Promise<Set<string>> {
    const prefixes = new Set<string>();
    for (const child of children)
      for (let length = 1; length <= child.length; length++) prefixes.add(child.slice(0, length).toLowerCase());
    const found = new Set<string>();
    let next = 0;
    // An abort ends each reader after its current read, so every file is closed before the search settles.
    const take = () => (signal?.aborted ? undefined : files[next++]);
    const reader = async () => {
      let buffer: Buffer | undefined;
      for (let file = take(); file !== undefined; file = take()) {
        try {
          const tokens = await this.tokens(
            file,
            () => (buffer ??= Buffer.allocUnsafe(CARRY_BYTES + SEARCH_BYTES)),
            signal,
          );
          if (!tokens || tokens.some((token) => prefixes.has(token))) found.add(file);
        } catch {
          found.add(file);
        }
      }
    };
    await Promise.all(Array.from({ length: SEARCH_READS }, reader));
    signal?.throwIfAborted();
    return found;
  }

  private async tokens(file: string, room: () => Buffer, signal?: AbortSignal): Promise<ClaimTokens> {
    const before = await fs.promises.stat(file, { bigint: true });
    const revision = transcriptRevision(before);
    const row = this.transcripts.get(file);
    if (row && row.revision === revision) return row.tokens;
    const settled = BigInt(Date.now()) - before.ctimeMs >= SETTLED_MS;
    const found = new Set<string>();
    let hidden = false;
    let through = 0;
    const handle = await fs.promises.open(file, 'r');
    try {
      const buffer = room();
      for (let kept = 0, last = false; !last && !hidden;) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(buffer, kept, SEARCH_BYTES, through);
        meterRead(file, bytesRead);
        through += bytesRead;
        last = !bytesRead;
        const length = kept + bytesRead;
        const from = searchChunk(buffer.toString('latin1', 0, length), last, found);
        if (from === null) hidden = true;
        else {
          buffer.copyWithin(0, from, length);
          kept = length - from;
        }
      }
    } finally {
      await handle.close();
    }
    const tokens = hidden ? null : [...found];
    if (tokens && through < before.size) throw new Error(`Cannot read transcript: ${file}`);
    if (settled && revision && transcriptRevision(await fs.promises.stat(file, { bigint: true })) === revision)
      this.transcripts.set(file, { revision, tokens });
    return tokens;
  }
}
