import { publicPricingValidUntil } from './pricing';
import { validClaudeTaskCompletions } from './transcript';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { boundedCommitRepositories, type VerifiedCommitRepository } from './commitrepositories';
import { readTextWithSize, writeFileAtomically, type Replacement } from './atomicfile';
import { storedCodexMetas } from './codexopenings';
import { compatibleDiscovery, validDiscoveryCheckpoint } from './progressiveworker';
import {
  replacedTranscript,
  resolveSessionName,
  storedSessionName,
  type SessionName,
  type SessionNameSource,
} from './sessionnames';
import { codexSessionsRoot, type CodexSessionMeta } from './codex';
import type { SessionSpendSource } from './projectspend';
import {
  agentRunOfScan,
  agentRunScanCurrent,
  isCacheLifetime,
  isUsageInferenceClass,
  MAX_CLAUDE_CHILD_REFERENCES_PER_FILE,
  normalizeFsPath,
  savedOpeningCurrent,
  sameSessionRevision,
  fileIdentityValue,
  supportedFileIdentity,
  isInside,
  projectsRoot,
  validRelationshipEvidence,
  sessionOutcomeOf,
  sessionStatFactsOf,
  type AgentKind,
  type RelationshipRejection,
  type SavedClaudeOpening,
  type AgentRunScan,
  type ClaudeChildSessionFile,
  type ClaudeChildSessionReference,
  type FileRevision,
  type HumanPromptScan,
  type SessionFile,
  type SessionRead,
  type SessionStatFacts,
  type BackgroundCommand,
  type TurnOutcome,
  type TurnStarts,
  type TurnUsage,
  type UsageCounts,
} from './transcript';

export interface DerivedTitleEntry {
  // Head-window evidence releases a command's provisional fallback name.
  withdrawnPrompt?: boolean;
  mtimeMs: number;
  size: number;
  label: string;
  fullLabel: string;
  activityMs: number | null;
  agentRun: boolean | null;
  outcome: TurnOutcome | null;
  // Background commands found by a tail read without a typed prompt.
  // `outcome` can still hold the lifetime outcome of that turn.
  backgroundCommands?: BackgroundCommand[];
  stats: SessionStatFacts | null;
  // Displays earlier facts while no turn of the current stats has positive context usage.
  heldStats?: SessionStatFacts;
  // The transcript revision whose read found `heldStats`.
  heldRevision?: Pick<FileRevision, 'mtimeMs' | 'size'>;
  expandedStatsRead?: boolean;
  metadataWindow?: { whole: boolean; windowBytes: number; exhausted?: boolean; exhaustedRule?: number };
  sourceIdentity?: Pick<FileRevision, 'dev' | 'ino'>;
  starts?: TurnStarts;
  // The turn starts that a read of an earlier revision of the same file returned. The refresh that carried them drops them
  // when it ends. The derived cache does not save them.
  heldStarts?: TurnStarts;
  foldedLabel?: string;
  agentRunScan?: AgentRunScan;
  // Claude name source. A lower-ranked source cannot replace a held name.
  nameSource?: SessionNameSource;
  // Claude name record offset. The later record wins within one rank.
  nameAt?: number;
  // First-record fingerprint used to detect transcript replacement.
  headKey?: string;
  startProof?: StartProof;
}

// What the reads behind an entry prove about its revision. A start reuses an entry only with all three members.
// Raise the rules for a changed meaning of a member. The loader drops a proof of other rules.
export const START_PROOF_RULES = 1;
export interface StartProof {
  rules: number;
  // The metadata read ended, and the repeated-record map reached each record that it judged.
  metadata?: true;
  // The same for the turn-start read.
  starts?: true;
  // `agentRun: false` is an answer of the transcript. It is not an unknown answer and does not rest on a malformed
  // line.
  verdict?: true;
}

// Claude metadata tail budget. Agent-run classification needs the file start.
// Session list enrichment scans larger top-level sessions. Child transcripts need no scan.
export const CLAUDE_METADATA_TAIL_BYTES = 256 * 1024;

// Requests whole-file agent-run classification for large top-level Claude sessions.
// The parent Agent call identifies a child transcript as an agent run without another scan.
export function needsAgentRunScan(session: { agent: string; size: number; childTranscript?: boolean }): boolean {
  return session.agent === 'claude' && session.size > CLAUDE_METADATA_TAIL_BYTES && session.childTranscript !== true;
}

// Charges a restarted scan from byte zero. A restarted scan that found a person costs its earlier read size at most.
export function agentRunScanUnread(
  session: Pick<SessionFile, 'agent' | 'size' | 'mtimeMs' | 'dev' | 'ino' | 'childTranscript'>,
  scan: AgentRunScan | undefined,
): number {
  if (!needsAgentRunScan(session)) {
    return 0;
  }
  if (!supportedFileIdentity(session)) {
    return scan?.person ? 0 : session.size - (scan && scan.bytes <= session.size ? scan.bytes : 0);
  }
  if (scan && agentRunScanCurrent(scan, session)) {
    return scan.person ? 0 : session.size - scan.bytes;
  }
  return scan?.person ? Math.min(scan.bytes, session.size) : session.size;
}

// Reports whether the agent-run answer of a session waits for its scan to reach the end of the file.
export function agentRunScanPending(
  session: { agent: string; size: number; childTranscript?: boolean },
  scan: AgentRunScan | undefined,
): boolean {
  return needsAgentRunScan(session) && !scan?.person && scan?.bytes !== session.size && scan?.end !== session.size;
}

function withoutAgentRunScanSource(scan: AgentRunScan): AgentRunScan {
  const { source: _source, ...rest } = scan;
  return rest;
}

// Carries the scan cursor into a changed revision.
// Only growth without detected replacement preserves an agent-run answer.
// The scan determines that answer when present. A person classification never carries a run answer.
// Without a scan, a Claude session crossing the tail budget retains its prior run classification.
// A session that needs no scan receives the new metadata entry without a carried cursor.
export function carryAgentRunScan(
  previous: DerivedTitleEntry | undefined,
  next: DerivedTitleEntry,
  session?: { agent: string; size: number; childTranscript?: boolean },
): DerivedTitleEntry {
  if (session && !needsAgentRunScan(session)) {
    return next;
  }
  if (!previous) {
    return next;
  }
  const grew = next.size >= previous.size && !replacedTranscript(previous, next);
  if (previous.agentRunScan) {
    const scan = previous.agentRunScan;
    const keepsRun = grew && !scan.person && agentRunOfScan(scan, scan.end ?? scan.bytes);
    const revision = { size: next.size, mtimeMs: next.mtimeMs, ...next.sourceIdentity };
    return {
      ...next,
      agentRunScan:
        scan.source &&
        (!agentRunScanCurrent(scan, revision) ||
          (previous.size >= 0 &&
            !savedOpeningCurrent(
              { size: previous.size, mtimeMs: previous.mtimeMs, ...previous.sourceIdentity },
              revision,
            )) ||
          replacedTranscript(previous, next))
          ? withoutAgentRunScanSource(scan)
          : scan,
      ...(keepsRun ? { agentRun: true } : {}),
    };
  }
  const crossedWindow = session?.agent === 'claude' && next.size > CLAUDE_METADATA_TAIL_BYTES;
  return grew && crossedWindow && previous.agentRun ? { ...next, agentRun: true } : next;
}

// Reports whether the newest stat turn has positive context usage.
// A tail without a prompt supplies no stats. A new turn has no usage before its first response.
// Metadata recovery reads this, so a turn that waits for its first response asks for the wide read beside a measured turn.
export function statsHaveContext(stats: SessionStatFacts | null): boolean {
  const newest = newestStatTurn(stats);
  if (!newest) {
    return false;
  }
  return typeof newest.contextTokens === 'number' && newest.contextTokens > 0;
}

function newestStatTurn(stats: SessionStatFacts | null) {
  if (!stats?.turns.length) {
    return null;
  }
  return stats.turns.reduce((latest, turn) => (turn.startedAt > latest.startedAt ? turn : latest));
}

// Returns the newest stat turn with positive context usage, or null when no turn has any.
// Facts with such a turn supply the session list figures. The turn can be older than one that waits for its first response.
function measuredStatTurn(stats: SessionStatFacts | null) {
  let measured: SessionStatFacts['turns'][number] | null = null;
  for (const turn of stats?.turns ?? []) {
    if (turn.contextTokens > 0 && (!measured || turn.startedAt > measured.startedAt)) {
      measured = turn;
    }
  }
  return measured;
}

function released(entry: DerivedTitleEntry): DerivedTitleEntry {
  if (entry.heldStats === undefined && entry.heldRevision === undefined) {
    return entry;
  }
  const out = { ...entry };
  delete out.heldStats;
  delete out.heldRevision;
  return out;
}

// Carries context facts across incomplete reads to keep the session list figures visible.
// `stats` stays unchanged so missing facts still request recovery.
// A turn with positive context usage, a complete negative read, shrinkage, or detected replacement releases held facts.
// The held facts are those of the newest read with such a turn, including the compactions that read found.
export function carryDerivedTitleFacts(
  previous: DerivedTitleEntry | undefined,
  next: DerivedTitleEntry,
  session?: { agent: string; size: number; childTranscript?: boolean },
): DerivedTitleEntry {
  const carried = carryTurnStarts(previous, carryAgentRunScan(previous, carrySessionName(previous, next), session));
  if (measuredStatTurn(next.stats)) {
    return released(carried);
  }
  if (next.stats === null && next.expandedStatsRead === true) {
    return released(carried);
  }
  if (!previous || next.size < previous.size || replacedMetadataSource(previous, next)) {
    return released(carried);
  }
  if (previous.stats && measuredStatTurn(previous.stats)) {
    return {
      ...carried,
      heldStats: previous.stats,
      heldRevision: { mtimeMs: previous.mtimeMs, size: previous.size },
    };
  }
  if (!previous.heldStats) {
    return released(carried);
  }
  const out: DerivedTitleEntry = { ...carried, heldStats: previous.heldStats };
  delete out.heldRevision;
  return previous.heldRevision ? { ...out, heldRevision: previous.heldRevision } : out;
}

// Carries the turn starts that a read of the earlier revision returned as held starts while the file grows. An entry with its
// own starts, a first read, a file that kept its size or shrank, and a replaced source carry none. Both entries need the same
// known device and inode. Both need the same head key, or, as for a Codex rollout, no head key and the same full label that
// is not empty. A Codex metadata read takes that label from the first prompt at the head of the file.
function carryTurnStarts(previous: DerivedTitleEntry | undefined, next: DerivedTitleEntry): DerivedTitleEntry {
  const held = previous?.starts;
  if (
    !previous ||
    !held ||
    next.starts !== undefined ||
    next.size <= previous.size ||
    !sameKnownSource(previous, next) ||
    replacedTranscript(previous, next) ||
    !keptHead(previous, next)
  ) {
    return withoutHeldStarts(next);
  }
  return { ...next, heldStarts: held };
}

function sameKnownSource(previous: DerivedTitleEntry, next: DerivedTitleEntry): boolean {
  const before = previous.sourceIdentity;
  const after = next.sourceIdentity;
  return before?.dev != null && before.ino != null && before.dev === after?.dev && before.ino === after.ino;
}

// Reports whether both entries hold the same head key, or hold no head key and the same full label that is not empty.
function keptHead(previous: DerivedTitleEntry, next: DerivedTitleEntry): boolean {
  if (previous.headKey !== undefined || next.headKey !== undefined) return previous.headKey === next.headKey;
  return !!previous.fullLabel && previous.fullLabel === next.fullLabel;
}

export function withoutHeldStarts(entry: DerivedTitleEntry): DerivedTitleEntry {
  if (entry.heldStarts === undefined) return entry;
  const out = { ...entry };
  delete out.heldStarts;
  return out;
}

// The turn starts that the session list draws for an entry.
export function shownTurnStarts(entry: DerivedTitleEntry): TurnStarts | undefined {
  return entry.starts ?? entry.heldStarts;
}

// `metadataWindow`, `expandedStatsRead` and `startProof` reach no card, figure, loading mark or search entry that a
// render draws. A session page reads `metadataWindow` when a client asks for the page, so a render does not carry it.
// The other fields of the list count only through what their readers draw: `starts` and `heldStarts` through
// `shownTurnStarts`, and `agentRunScan` through `agentRunScanPending`. Every other field counts as drawn.
const UNDRAWN_TITLE_FIELDS = [
  'metadataWindow',
  'expandedStatsRead',
  'starts',
  'heldStarts',
  'agentRunScan',
  'startProof',
] as const;

// The facts of an entry that the session list draws, as text. Two entries with equal text draw the same session list.
export function shownTitleFacts(
  entry: DerivedTitleEntry,
  session: { agent: string; size: number; childTranscript?: boolean },
): string {
  const drawn: Record<string, unknown> = { ...entry };
  for (const field of UNDRAWN_TITLE_FIELDS) delete drawn[field];
  drawn.drawnStarts = shownTurnStarts(entry) ?? null;
  drawn.agentRunScanPending = agentRunScanPending(session, entry.agentRunScan);
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(drawn)
        .sort()
        .map((field) => [field, drawn[field]]),
    ),
  );
}

// Carries the Claude session name through `resolveSessionName`.
// Withdrawal releases prompt names. Shrinkage or a changed first record releases every name.
function carrySessionName(previous: DerivedTitleEntry | undefined, next: DerivedTitleEntry): DerivedTitleEntry {
  const stored = storedSessionName(previous);
  const held = next.withdrawnPrompt && stored?.source === 'prompt' ? null : stored;
  if (!previous || !held || replacedTranscript(previous, next)) {
    return next;
  }
  const name = resolveSessionName(held, storedSessionName(next));
  return name ? withSessionName(next, name) : next;
}

// Updates the Claude session name and any existing folded search label.
export function withSessionName(entry: DerivedTitleEntry, name: SessionName): DerivedTitleEntry {
  if (
    name.source === entry.nameSource &&
    name.label === entry.label &&
    name.fullLabel === entry.fullLabel &&
    name.at === entry.nameAt
  ) {
    return entry;
  }
  const rest = { ...entry };
  delete rest.nameAt;
  return {
    ...rest,
    label: name.label,
    fullLabel: name.fullLabel,
    nameSource: name.source,
    ...(name.at === undefined ? {} : { nameAt: name.at }),
    ...(entry.foldedLabel === undefined ? {} : { foldedLabel: name.label.toLocaleLowerCase() }),
  };
}

// Returns current session facts, or held facts when no current turn has positive context usage.
export function derivedTitleStats(entry: DerivedTitleEntry): SessionStatFacts | null {
  if (entry.heldStats && !measuredStatTurn(entry.stats)) {
    return entry.heldStats;
  }
  return entry.stats;
}

// Preserves held cache metadata while no current turn has positive context usage.
// A current failure or a compaction after the request of the newest measured held turn takes precedence.
export function derivedTitleCacheStats(entry: DerivedTitleEntry): SessionStatFacts | null {
  const current = entry.stats;
  const held = entry.heldStats;
  if (!current || !held || measuredStatTurn(current)) {
    return derivedTitleStats(entry);
  }
  if (newestStatTurn(current)?.error) {
    return current;
  }
  const heldRequestAt = measuredStatTurn(held)?.contextRequest?.at;
  if (heldRequestAt !== undefined && current.compactions.some((compaction) => compaction.at > heldRequestAt)) {
    return current;
  }
  return held;
}

// Reports whether the entry's own read supplies its cache facts.
// A current turn with positive context usage, a current failure, or a current compaction count.
// Held facts and a tail without context do not.
export function derivedTitleCacheCurrent(entry: DerivedTitleEntry): boolean {
  const current = entry.stats;
  if (!current) {
    return false;
  }
  if (measuredStatTurn(current) || newestStatTurn(current)?.error) {
    return true;
  }
  if (!entry.heldStats) {
    return current.compactions.length > 0;
  }
  return derivedTitleCacheStats(entry) === current;
}

// Returns the transcript revision whose read found the entry's cache facts.
// Current facts rest on the entry's own revision and held facts on `heldRevision`.
// Returns null when no read supplies current or held facts, or when held facts carry no revision.
export function derivedTitleCacheRevision(entry: DerivedTitleEntry): Pick<FileRevision, 'mtimeMs' | 'size'> | null {
  if (derivedTitleCacheCurrent(entry)) {
    return { mtimeMs: entry.mtimeMs, size: entry.size };
  }
  const held = entry.heldStats;
  return held && derivedTitleCacheStats(entry) === held ? (entry.heldRevision ?? null) : null;
}

// Caches figures by session id and facts-object identity.
// The `current` predicate rejects figures affected by changing external inputs, such as the clock.
// The `derive` callback prices at its supplied time. Callers replace changed facts with a new object.
// `read` gives a new output when a figure moves, and the same output when every listed session keeps its figure.
// `patch` changes the output in place. Session list keys compare the output identity and each entry's identity.
// Removed sessions lose their figures.
export class SessionFactFigures<F, V> {
  private held = new Map<string, { facts: F; value: V }>();
  private value: Readonly<Record<string, V>> = {};
  private pricedAt = Date.now();
  private pricingUntil = publicPricingValidUntil(this.pricedAt);
  private pricingInvalidated = false;

  read(
    sessions: readonly (readonly [sessionId: string, facts: F])[],
    derive: (facts: F, sessionId: string, quotedAt: number) => V,
    current: (value: V) => boolean = () => true,
  ): Readonly<Record<string, V>> {
    const now = Date.now();
    const pricingMoved = now < this.pricedAt || now >= this.pricingUntil;
    if (pricingMoved) {
      this.held.clear();
      this.pricingInvalidated = true;
      this.pricedAt = now;
      this.pricingUntil = publicPricingValidUntil(now);
    }
    const next = new Map<string, { facts: F; value: V }>();
    let moved = this.pricingInvalidated;
    for (const [sessionId, facts] of sessions) {
      const previous = this.held.get(sessionId);
      if (previous && previous.facts === facts && current(previous.value)) {
        next.set(sessionId, previous);
        continue;
      }
      moved = true;
      next.set(sessionId, { facts, value: derive(facts, sessionId, now) });
    }
    // Unchanged entries come from the held map, so equal sizes also mean equal membership.
    if (moved || next.size !== this.held.size) {
      this.value = Object.fromEntries([...next].map(([sessionId, entry]) => [sessionId, entry.value]));
    }
    this.held = next;
    this.pricingInvalidated = false;
    return this.value;
  }

  // Reads the figure of one session as `read` reads each session, and patches the output when the figure moves.
  readOne(
    sessionId: string,
    facts: F,
    derive: (facts: F, sessionId: string, quotedAt: number) => V,
    current: (value: V) => boolean = () => true,
  ): Readonly<Record<string, V>> {
    const now = Date.now();
    if (now < this.pricedAt || now >= this.pricingUntil) {
      this.held.clear();
      this.pricingInvalidated = true;
      this.pricedAt = now;
      this.pricingUntil = publicPricingValidUntil(now);
    }
    const previous = this.held.get(sessionId);
    if (previous && previous.facts === facts && current(previous.value)) return this.value;
    return this.patch(sessionId, { facts, derive: (quotedAt) => derive(facts, sessionId, quotedAt) }, now);
  }

  // Derives one figure after sampling its pricing interval, or drops it with null. The output keeps its identity.
  // Session list keys detect replaced entries and changed membership. The caller requests publication after patching.
  patch(
    sessionId: string,
    entry: { facts: F; derive: (quotedAt: number) => V } | null,
    now = Date.now(),
  ): Readonly<Record<string, V>> {
    if (now < this.pricedAt || now >= this.pricingUntil) {
      this.held.clear();
      this.pricingInvalidated = true;
      this.pricedAt = now;
      this.pricingUntil = publicPricingValidUntil(now);
    }
    const value = this.value as Record<string, V>;
    if (entry) {
      const derived = { facts: entry.facts, value: entry.derive(now) };
      this.held.set(sessionId, derived);
      value[sessionId] = derived.value;
    } else {
      this.held.delete(sessionId);
      delete value[sessionId];
    }
    return this.value;
  }
}

// Reports whether a stat has the size, write time, device and inode of an entry. Device and inode compare as text,
// because a saved entry and a listing can hold them as different types.
export function sameEntryRevision(
  entry: DerivedTitleEntry,
  stat: Pick<SessionFile, 'size' | 'mtimeMs' | 'dev' | 'ino'> | null | undefined,
): boolean {
  const held = entry.sourceIdentity;
  return (
    !!stat &&
    !!held &&
    sameSessionRevision(entry, stat) &&
    String(held.dev) === String(stat.dev) &&
    String(held.ino) === String(stat.ino)
  );
}

// Sets or removes the named members of the start proof. The other members stay.
export function withStartProof(
  entry: DerivedTitleEntry,
  members: Partial<Record<'metadata' | 'starts' | 'verdict', boolean>>,
): DerivedTitleEntry {
  const { startProof, ...rest } = entry;
  const proof: StartProof = { ...startProof, rules: START_PROOF_RULES };
  for (const member of ['metadata', 'starts', 'verdict'] as const) {
    if (members[member] === true) proof[member] = true;
    else if (members[member] === false) delete proof[member];
  }
  return proof.metadata || proof.starts || proof.verdict ? { ...rest, startProof: proof } : rest;
}

// Reports whether a scan answers from the transcript that the entry is not an agent run. The scan must have read the
// revision of the entry, up to a sign of a person or to the end of the file. A malformed line is not an answer.
function scanAnswersPerson(entry: DerivedTitleEntry, scan: AgentRunScan): boolean {
  return (
    sameEntryRevision(entry, scan.source) &&
    !scan.malformed &&
    !agentRunOfScan(scan, entry.size) &&
    (scan.person || scan.bytes === entry.size || scan.end === entry.size)
  );
}

// Reports whether a start can reuse a saved negative agent-run answer and the other facts of its entry without a read.
export function provedAtStart(entry: DerivedTitleEntry): boolean {
  const proof = entry.startProof;
  return (
    entry.agentRun === false &&
    !!proof?.metadata &&
    !!proof.starts &&
    !!proof.verdict &&
    entry.foldedLabel !== undefined &&
    railEnrichmentNeeds(entry, entry) === null &&
    !metadataRecoveryExhausted(entry) &&
    !!entry.sourceIdentity &&
    supportedFileIdentity(entry.sourceIdentity)
  );
}

// Reports whether a proved negative agent-run answer agrees with the listing.
export function provedForListing(entry: DerivedTitleEntry, session: SessionFile): boolean {
  return session.childTranscript !== true && session.agentRun !== true && sameEntryRevision(entry, session);
}

// Clears a saved negative agent-run answer without a proof, because the saved value also stands for an unknown answer.
// The missing folded label makes the next metadata pass read the file.
export function withoutAgentRunAnswer(entry: DerivedTitleEntry): DerivedTitleEntry {
  return { ...entry, agentRun: null, foldedLabel: undefined };
}

// Stores session list enrichment and uses scan results to set `agentRun`. `startsRevision` is the revision that a
// complete turn-start read took. It proves the turn starts of an entry of the same revision.
// Without a scan, it keeps the metadata answer. `agentRunAnswer` in turnrail.ts independently identifies child transcripts as agent runs.
export function withRailEnrichment(
  entry: DerivedTitleEntry,
  starts: TurnStarts,
  scan: AgentRunScan | undefined,
  startsRevision?: Pick<SessionFile, 'size' | 'mtimeMs' | 'dev' | 'ino'> | null,
): DerivedTitleEntry {
  const own = withStartProof(withoutHeldStarts(entry), {
    starts: sameEntryRevision(entry, startsRevision),
    ...(scan ? { verdict: scanAnswersPerson(entry, scan) } : {}),
  });
  if (scan) {
    return { ...own, starts, agentRunScan: scan, agentRun: agentRunOfScan(scan, entry.size) };
  }
  const next: DerivedTitleEntry = { ...own, starts };
  delete next.agentRunScan;
  return next;
}

// The revision whose turn starts an entry proves, or null.
export function provedStartsRevision(
  entry: DerivedTitleEntry,
): Pick<SessionFile, 'size' | 'mtimeMs' | 'dev' | 'ino'> | null {
  return entry.startProof?.starts ? { size: entry.size, mtimeMs: entry.mtimeMs, ...entry.sourceIdentity } : null;
}

// Drops scans for sessions that no longer need them.
// Size changes and child-transcript classification cannot leave a stale cursor overriding metadata.
export function scanForRailEnrichment(
  session: { agent: string; size: number; childTranscript?: boolean },
  scan: AgentRunScan | undefined,
): AgentRunScan | undefined {
  return needsAgentRunScan(session) ? scan : undefined;
}

// Checks matching device and inode identifiers and a nondecreasing size.
export function onlyGrew(before: FileRevision | null, after: FileRevision | null): boolean {
  return !!before && !!after && before.dev === after.dev && before.ino === after.ino && after.size >= before.size;
}

// Retains a starts scan when device and inode match and size does not shrink.
export function scanKeptThroughGrowth(
  value: { kind: string; agentRunScan?: AgentRunScan },
  before: FileRevision | null,
  after: FileRevision | null,
): AgentRunScan | undefined {
  return value.kind === 'starts' && onlyGrew(before, after) ? value.agentRunScan : undefined;
}

// Advances a stale scan cursor without replacing newer starts.
// A conflicting revision removes the scan's source. A scan with a source takes precedence over one without.
// A new person classification also clears `agentRun` so a carried run answer cannot survive it.
// Returns null when the entry keeps its current cursor.
export function withAgentRunScanProgress(
  entry: DerivedTitleEntry,
  scan: AgentRunScan,
  ...observed: (FileRevision | null)[]
): DerivedTitleEntry | null {
  const revision = { size: entry.size, mtimeMs: entry.mtimeMs, ...entry.sourceIdentity };
  const current = (candidate: AgentRunScan) =>
    !candidate.source ||
    (agentRunScanCurrent(candidate, revision) &&
      observed.every((stat) => !stat || agentRunScanCurrent(candidate, stat)));
  if (!current(scan)) scan = withoutAgentRunScanSource(scan);
  const earlier = entry.agentRunScan;
  const held = earlier && !current(earlier) ? withoutAgentRunScanSource(earlier) : earlier;
  const kept = held && !(scan.source && !held.source) && (held.person || held.bytes >= scan.bytes);
  if (scan.bytes > entry.size || kept) {
    return held !== earlier ? { ...entry, agentRunScan: held } : null;
  }
  return { ...entry, agentRunScan: scan, ...(scan.person ? { agentRun: false } : {}) };
}

export interface DerivedCache {
  commitRepositories?: VerifiedCommitRepository[];
  reuse?: {
    reason: string;
    storedGeneration?: unknown;
    rejectedRelationships?: number;
    relationshipRejected?: Record<string, number>;
    rejectedTitles?: number;
    acceptedRelationships?: number;
    format?: number;
    source?: string;
    checkpoint?: string;
  };
  relationshipRejections?: Map<string, RelationshipRejection>;
  migrationPending?: boolean;
  discovery?: import('./progressiveworker').DiscoveryCheckpoint;
  // Legacy workspace Codex opening rows seed a missing shared `codex-openings.json`.
  // Workspace saves omit these rows.
  codexMetas: Map<string, CodexSessionMeta>;
  titles: Map<string, DerivedTitleEntry>;
  claudeChildReferences: Map<string, ClaudeChildReferenceCacheEntry>;
  // Names carried across a metadata generation change until a metadata read supplies a title entry.
  carriedNames: Map<string, CarriedName>;
  links?: SavedDiscoveryLinks;
  // The file held a link set that failed validation, so `links` is absent for that reason.
  linksMalformed?: boolean;
  // Complete prompt scans of Claude transcripts by file, each at the revision it read. See `savedPromptScanOf`.
  promptScans?: Map<string, HumanPromptScan>;
  // The openings that earlier launches read for Claude transcripts. See `savedOpeningCurrent`.
  claudeOpenings?: SavedClaudeOpenings;
  // Rollouts with an adoption of their compressed twin not yet settled, as plain path to twin path. The title and
  // opening of such a rollout stay across a restart.
  unsettledAdoptions?: Map<string, string>;
}

// The merged links and child rows of the last complete discovery reply that settled membership. A later start publishes its
// first catalog from them while discovery stays pending.
export interface SavedDiscoveryLinks {
  // `Date.now()` when the reply settled. No age check reads it, so a set of any age can publish.
  savedAt: number;
  // The repository roots of the reply, as JSON.
  scope: string;
  // `discoveryCompatibility` of the relationship parser version that produced the links.
  compatibility: string;
  // The device and inode of the receipt store directory that the reply's receipt scan read. Empty when the store was missing.
  receiptStore: string;
  references: ClaudeChildSessionReference[];
  children: ClaudeChildSessionFile[];
}
// A larger link set is not saved.
export const MAX_SAVED_DISCOVERY_LINKS = 65_536;

export type SavedLinksRefusal = 'missing' | 'malformed' | 'scope' | 'incompatible';
// Why a saved link set cannot publish a first catalog, before the walked rows are compared with it. Age never refuses a set.
export function savedLinksRefusal(
  saved: SavedDiscoveryLinks | undefined,
  malformed: boolean,
  scope: string,
  compatibility: string,
): SavedLinksRefusal | null {
  if (!saved) return malformed ? 'malformed' : 'missing';
  if (saved.scope !== scope) return 'scope';
  if (saved.compatibility !== compatibility) return 'incompatible';
  return null;
}

// The spend sources of each session at the last complete discovery reply that settled membership, with the size,
// modification time, device and inode that each source file had when the host accepted that reply. A later start draws the
// turn count and cost of an unchanged session from the spend index with them until its first complete reply. They live in
// `SAVED_SPEND_SOURCES_FILE` beside the derived cache file, which the host writes only after such a reply.
export interface SavedSpendSources {
  version: number;
  // The repository roots of the reply, as JSON.
  scope: string;
  // `discoveryCompatibility` of the relationship parser version that found the sources.
  compatibility: string;
  sources: SessionSpendSource[];
  files: SavedSpendFile[];
}
export interface SavedSpendFile {
  file: string;
  size: number;
  mtimeMs: number;
  dev: number | string;
  ino: number | string;
}
// Bump when the fields of a saved spend source, or the rules that build the sources, change. A set of another version is
// refused.
export const SAVED_SPEND_SOURCES_VERSION = 1;
// A larger source set is not saved.
export const MAX_SAVED_SPEND_SOURCES = 65_536;

export type SavedSpendSourcesRefusal = 'missing' | 'malformed' | 'scope' | 'incompatible';
// Why a saved source set cannot draw row figures, before its files are compared with the walk.
export function savedSpendSourcesRefusal(
  saved: SavedSpendSources | undefined,
  refused: 'malformed' | 'incompatible' | undefined,
  scope: string,
  compatibility: string,
): SavedSpendSourcesRefusal | null {
  if (!saved) return refused ?? 'missing';
  if (saved.scope !== scope) return 'scope';
  if (saved.compatibility !== compatibility) return 'incompatible';
  return null;
}

// The stats that a settled source list saves for its files. `listed` holds rows with a stat of each file, and a later row of
// a file replaces an earlier one. A source file without a listed row with a device and inode saves no stats.
export function savedSpendFilesOf(
  sources: readonly SessionSpendSource[],
  listed: Iterable<
    Pick<FileRevision, 'size' | 'mtimeMs'> & { file: string; dev?: number | string; ino?: number | string }
  >,
  key: (file: string) => string,
): SavedSpendFile[] {
  const stats = new Map<string, SavedSpendFile>();
  for (const { file, size, mtimeMs, dev, ino } of listed)
    if (dev !== undefined && ino !== undefined && fileIdentityValue(dev) && fileIdentityValue(ino))
      stats.set(key(file), { file, size, mtimeMs, dev, ino });
  const files = new Map<string, SavedSpendFile>();
  for (const source of sources) {
    const at = key(source.file);
    const stat = stats.get(at);
    if (stat) files.set(at, { ...stat, file: source.file });
  }
  return [...files.values()];
}

// Whether two lists of saved file stats hold the same values in the same order.
export function sameSavedSpendFiles(left: readonly SavedSpendFile[], right: readonly SavedSpendFile[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (file, at) =>
        file.file === right[at].file &&
        file.size === right[at].size &&
        file.mtimeMs === right[at].mtimeMs &&
        String(file.dev) === String(right[at].dev) &&
        String(file.ino) === String(right[at].ino),
    )
  );
}

// The saved form of a settled source list with the stats of its files.
export function savedSpendSourcesOf(
  scope: string,
  compatibility: string,
  sources: readonly SessionSpendSource[],
  files: readonly SavedSpendFile[],
): SavedSpendSources {
  return { version: SAVED_SPEND_SOURCES_VERSION, scope, compatibility, sources: [...sources], files: [...files] };
}

// The saved sources of each session whose source files kept their identity, and the count of sessions that lost them. A
// source file that the walk lists keeps its identity when its saved size, modification time, device and inode equal the
// walk's stat, and its spend index record has the same size and modification time. A record that names the device and inode
// of its file must name those of the walk's stat. A source file that the walk does not list keeps its saved source, so its
// spend index record counts as it stands. `children` names each child file that the walk lists, with the file of its parent
// and, for a Claude child, its folder. A child file that the saved set does not hold takes the saved sources from every
// session that holds its parent's file or a file in its folder. Claude keeps the transcripts of every depth of one session in
// one folder, so the folder reaches the parent of a nested child. `key` gives the walk's key of a file.
export function admittedSpendSources(
  saved: SavedSpendSources,
  key: (file: string) => string,
  listed: ReadonlyMap<
    string,
    Pick<FileRevision, 'size' | 'mtimeMs'> & { dev?: number | string; ino?: number | string }
  >,
  recorded: (file: string) => { size: number; mtimeMs: number; sourceIdentity?: string } | undefined,
  children: Iterable<readonly [child: string, parent: string | undefined, folder?: string]> = [],
): { sources: SessionSpendSource[]; changed: number } {
  const identities = new Map(saved.files.map((file) => [key(file.file), file]));
  const held = new Set(saved.sources.map((source) => key(source.file)));
  const grown = new Set<string>();
  const grownFolders = new Set<string>();
  for (const [child, parent, folder] of children) {
    if (held.has(key(child))) continue;
    if (parent !== undefined) grown.add(key(parent));
    if (folder !== undefined) grownFolders.add(key(folder));
  }
  const kept = new Map<string, boolean>();
  const unchanged = (file: string): boolean => {
    const at = key(file);
    let answer = kept.get(at);
    if (answer !== undefined) return answer;
    const stat = listed.get(at);
    const identity = identities.get(at);
    const record = stat && recorded(file);
    answer =
      !grown.has(at) &&
      !(grownFolders.size && grownFolders.has(key(path.dirname(file)))) &&
      (!stat ||
        (!!identity &&
          !!record &&
          fileIdentityValue(stat.dev) &&
          fileIdentityValue(stat.ino) &&
          String(stat.dev) === String(identity.dev) &&
          String(stat.ino) === String(identity.ino) &&
          stat.size === identity.size &&
          stat.mtimeMs === identity.mtimeMs &&
          record.size === stat.size &&
          record.mtimeMs === stat.mtimeMs &&
          (record.sourceIdentity === undefined || record.sourceIdentity === `${stat.dev}:${stat.ino}`)));
    kept.set(at, answer);
    return answer;
  };
  const refused = new Set<string>();
  for (const source of saved.sources) if (!unchanged(source.file)) refused.add(source.sessionId);
  return { sources: saved.sources.filter((source) => !refused.has(source.sessionId)), changed: refused.size };
}

function savedSpendSource(value: unknown): value is SessionSpendSource {
  return (
    record(value) &&
    nonEmptyText(value.sessionId) &&
    fileName(value.file) &&
    (value.primary === undefined || typeof value.primary === 'boolean') &&
    (value.nativeParentFile === undefined || fileName(value.nativeParentFile)) &&
    (value.dispatchedFrom === undefined || nonEmptyText(value.dispatchedFrom)) &&
    (value.dispatchedVia === undefined || nonEmptyText(value.dispatchedVia)) &&
    (value.dispatchedPrimary === undefined || value.dispatchedPrimary === true)
  );
}

function savedSpendFile(value: unknown): value is SavedSpendFile {
  return (
    record(value) &&
    fileName(value.file) &&
    Number.isSafeInteger(value.size) &&
    (value.size as number) >= 0 &&
    finite(value.mtimeMs) &&
    fileIdentityValue(value.dev) &&
    fileIdentityValue(value.ino)
  );
}

export const SAVED_SPEND_SOURCES_FILE = 'saved-spend-sources.json';

export interface LoadedSpendSources {
  sources?: SavedSpendSources;
  // The file held a set of another version, or text that is not a valid set, such as a write cut off midway.
  refused?: 'malformed' | 'incompatible';
}

// The saved set in `file`. A missing or unreadable file holds no set. `readTextWithSize` passes the size of the file
// to `read`.
export function loadSavedSpendSources(file: string, read?: (bytes: number) => void): LoadedSpendSources {
  let content: string;
  try {
    content = readTextWithSize(file, read);
  } catch {
    return {};
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { refused: 'malformed' };
  }
  if (record(value) && value.version !== SAVED_SPEND_SOURCES_VERSION) return { refused: 'incompatible' };
  return record(value) &&
    text(value.scope) &&
    text(value.compatibility) &&
    Array.isArray(value.sources) &&
    Array.isArray(value.files) &&
    value.sources.length <= MAX_SAVED_SPEND_SOURCES &&
    value.files.length <= MAX_SAVED_SPEND_SOURCES &&
    value.sources.every(savedSpendSource) &&
    value.files.every(savedSpendFile)
    ? { sources: value as unknown as SavedSpendSources }
    : { refused: 'malformed' };
}

// Replaces `file` atomically with the set. A set past `MAX_SAVED_SPEND_SOURCES` is not saved, and the file is removed, so the
// next start holds no set.
export function saveSavedSpendSources(
  file: string,
  saved: SavedSpendSources,
  replace: (temporary: string, target: string) => void = fs.renameSync,
): void {
  if (saved.sources.length > MAX_SAVED_SPEND_SOURCES || saved.files.length > MAX_SAVED_SPEND_SOURCES) {
    fs.rmSync(file, { force: true });
    return;
  }
  writeFileAtomically(file, JSON.stringify(saved), replace);
}

export interface CarriedName {
  label: string;
  fullLabel: string;
}

// Versions the prompt rules of saved prompt scans. A saved scan of another version is not loaded. Bump it when a change
// in transcript.ts can change what a complete scan finds. These functions decide that answer, with the patterns and
// constants they read: `humanPromptScanSteps`, `completeLineSteps`, `scanPromptLines`, `promptScanLists`,
// `claudePromptScanLineMayMatter`, `claudeSessionLineMayAffectRead`, `skipsOrdinaryToolResult`, `claudeRequestMarked`,
// `typedPromptOf`, `promptContentOf`, `attachmentLabelOf`, `cleanPrompt`, `extractPrompt`, `localCommandOutputOnly`, `textOf`, `stamp`, `promptPair`,
// `claudeRecordId`, `claudeCompactPrompt`, `advancePromptPair`, `readerQueuedAsk`, `isReaderQueued`, `claudeLocalAnswer`,
// `claudeCompactAnswer`, `claudeModelWorks`, `claudeModelAnswered`, `failedATurn`, `interruptedATurn` and
// `claudeProcessEndedAt`. The derived cache tests hash their source and fail when the hash moves without a bump.
// Prompt rules hash at version 2: a588113fe55dfe9c.
export const PROMPT_SCAN_RULES_VERSION = 2;
// The derived cache keeps the saved prompt scans of the most recently modified files up to this count.
export const MAX_SAVED_PROMPT_SCANS = 10_000;

// The saved form of a complete prompt scan, or null when the scan cannot be saved. A saved scan holds whether it found a
// prompt, its complete-line cursor, and the size, modification time, device and inode of the file it read. A scan that
// is unfinished, holds a pending line, or read a file without a device and inode is not saved. A scan that found no
// prompt and holds a command is not saved, because a later compaction can restore a withdrawn command. A scan that found
// a prompt is final, so it is saved without its command. A complete scan that found no prompt reached the end of its file.
export function savedPromptScanOf(scan: HumanPromptScan): HumanPromptScan | null {
  const source = scan.source;
  if (scan.complete !== true || scan.pending || (scan.command && !scan.found) || !source) return null;
  if (!fileIdentityValue(source.dev) || !fileIdentityValue(source.ino)) return null;
  if (!Number.isSafeInteger(source.size) || source.size < 0 || !Number.isFinite(source.mtimeMs)) return null;
  if (!Number.isSafeInteger(scan.bytes) || scan.bytes < 0 || scan.bytes > source.size) return null;
  if (!scan.found && scan.bytes !== source.size) return null;
  return {
    bytes: scan.bytes,
    found: scan.found,
    complete: true,
    source: { size: source.size, mtimeMs: source.mtimeMs, dev: source.dev, ino: source.ino },
  };
}

interface StoredPromptScan {
  file: string;
  found: boolean;
  bytes: number;
  size: number;
  mtimeMs: number;
  dev: number | string;
  ino: number | string;
}

interface StoredPromptScans {
  rulesVersion: number;
  scans: StoredPromptScan[];
}

// The saved scans of a stored cache. Scans of another rules version, and rows that are not a complete scan, load nothing.
function storedPromptScans(value: unknown): Map<string, HumanPromptScan> {
  const scans = new Map<string, HumanPromptScan>();
  if (!record(value) || value.rulesVersion !== PROMPT_SCAN_RULES_VERSION || !Array.isArray(value.scans)) return scans;
  for (const row of value.scans) {
    if (!record(row) || !fileName(row.file) || typeof row.found !== 'boolean') continue;
    const scan = savedPromptScanOf({
      bytes: row.bytes as number,
      found: row.found,
      complete: true,
      source: {
        size: row.size as number,
        mtimeMs: row.mtimeMs as number,
        dev: row.dev as number | string,
        ino: row.ino as number | string,
      },
    });
    if (scan) scans.set(row.file, scan);
  }
  return new Map(limitPromptScans(scans));
}

// The scans of the most recently modified files, up to `MAX_SAVED_PROMPT_SCANS`.
function limitPromptScans(scans: ReadonlyMap<string, HumanPromptScan>): [string, HumanPromptScan][] {
  return [...scans]
    .sort(([a, left], [b, right]) => right.source!.mtimeMs - left.source!.mtimeMs || a.localeCompare(b))
    .slice(0, MAX_SAVED_PROMPT_SCANS);
}

// The saved openings of Claude transcripts, by file, for the first walk of a launch. An opening holds only a nonempty
// working directory, so a transcript whose opening names none reads again.
export interface SavedClaudeOpenings {
  parents: ReadonlyMap<string, SavedClaudeOpening>;
  children: ReadonlyMap<string, SavedClaudeOpening>;
}

// Versions the rules that read a working directory from a Claude transcript's opening. Saved openings of another version do
// not load. Bump it when `scanSessionCwd` or `cwdFromDescriptor` in transcript.ts can change the directory that they find.
export const CLAUDE_OPENINGS_RULES_VERSION = 1;
// The derived cache keeps the saved openings of the most recently modified files up to this count, for parents and for
// children separately.
export const MAX_SAVED_CLAUDE_OPENINGS = 10_000;

interface StoredClaudeOpening extends SavedClaudeOpening {
  file: string;
}

interface StoredClaudeOpenings {
  rulesVersion: number;
  parents: StoredClaudeOpening[];
  children: StoredClaudeOpening[];
}

function savedClaudeOpening(value: unknown): value is SavedClaudeOpening {
  return (
    record(value) &&
    nonEmptyText(value.cwd) &&
    Number.isSafeInteger(value.size) &&
    (value.size as number) >= 0 &&
    finite(value.mtimeMs) &&
    (value.dev === undefined || fileIdentityValue(value.dev)) &&
    (value.ino === undefined || fileIdentityValue(value.ino))
  );
}

// The valid openings, newest first, up to `MAX_SAVED_CLAUDE_OPENINGS`.
function limitClaudeOpenings(openings: Iterable<[string, SavedClaudeOpening]>): [string, SavedClaudeOpening][] {
  return [...openings]
    .filter(([, opening]) => savedClaudeOpening(opening))
    .sort(([a, left], [b, right]) => right.mtimeMs - left.mtimeMs || a.localeCompare(b))
    .slice(0, MAX_SAVED_CLAUDE_OPENINGS);
}

function loadedClaudeOpenings(rows: unknown): ReadonlyMap<string, SavedClaudeOpening> {
  const openings: [string, SavedClaudeOpening][] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!record(row) || !fileName(row.file) || !savedClaudeOpening(row)) continue;
    const { file, ...opening } = row as unknown as StoredClaudeOpening;
    openings.push([file, opening]);
  }
  return new Map(limitClaudeOpenings(openings));
}

// A cache file of another rules version, or one without saved openings, loads none.
function storedClaudeOpenings(value: unknown): SavedClaudeOpenings {
  const current = record(value) && value.rulesVersion === CLAUDE_OPENINGS_RULES_VERSION;
  return {
    parents: loadedClaudeOpenings(current ? value.parents : undefined),
    children: loadedClaudeOpenings(current ? value.children : undefined),
  };
}

function storedClaudeOpeningRows(openings: ReadonlyMap<string, SavedClaudeOpening>): StoredClaudeOpening[] {
  return limitClaudeOpenings(openings)
    .map(([file, opening]) => ({ file, ...opening }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

export const CLAUDE_CHILD_REFERENCE_PARSER_VERSION = 27;
export const MAX_CLAUDE_CHILD_REFERENCE_FILES = 10_000;
export const MAX_CODEX_DISPATCH_CURSOR_BYTES = 64 * 1024 * 1024;
export { MAX_CLAUDE_CHILD_REFERENCES_PER_FILE };
// Bump when Claude or Codex dispatched spend reading changes what it derives. A mismatch drops the saved
// facts and keeps their rows.
export const DISPATCH_FACTS_VERSION = 13;
export const MAX_SAVED_DISPATCH_FACTS_BYTES = 16 * 1024 * 1024;

// A dispatched session's settled spend facts at one file revision and spend tree.
export interface SavedDispatchFacts {
  version: number;
  revision: import('./transcript').FileRevision;
  tree: string;
  sourceGeneration?: number;
  codexDependencies?: string[];
  activity?: DispatchActivityRead;
  facts: import('./progressiveworker').DispatchSessionFacts;
}

// The activity read behind settled Claude dispatched facts. `covered` is true when the repeated-record map
// covered the file as the read ran. `artifactsComplete` holds the spend read's own value before the activity
// read marked the facts unfinished.
export interface DispatchActivityRead {
  covered: boolean;
  artifactsComplete: boolean | null;
}

export interface ClaudeChildReferenceCacheEntry {
  sourceGeneration?: number;
  sequence?: number;
  parserVersion: number;
  source?: 'claude' | 'codex';
  complete?: boolean;
  visitedEof?: boolean;
  cursor?: import('./codex').CodexDispatchCursor;
  claudeCursor?: import('./transcript').ClaudeRelationshipCursor;
  evidence?: import('./transcript').RelationshipEvidence;
  resetReason?: string;
  pendingReferences?: ClaudeChildSessionReference[];
  relationshipComplete?: boolean;
  appliedCut?: number;
  validatedRevision?: import('./transcript').FileRevision;
  // The head this source's file named when discovery resolved it as a Claude child, kept so a new worker skips the read.
  head?: import('./transcript').ClaudeChildHead;
  // The spend facts of this source's file when it was a settled dispatched session, kept so a new worker skips the read.
  dispatch?: SavedDispatchFacts;
  mtimeMs: number;
  size: number;
  dev: number | string;
  ino: number | string;
  sessionId: string;
  childTranscript: boolean;
  references: ClaudeChildSessionReference[];
}

interface StoredTitle {
  file: string;
  agent: AgentKind;
  entry: DerivedTitleEntry;
}
interface StoredChildReferences {
  file: string;
  entry: ClaudeChildReferenceCacheEntry;
}
interface StoredCarriedName extends CarriedName {
  file: string;
}
interface StoredCache {
  commitRepositories?: VerifiedCommitRepository[];
  discovery?: import('./progressiveworker').DiscoveryCheckpoint;
  formatVersion: 2;
  metadataGenerations: MetadataGenerations;
  titles: StoredTitle[];
  claudeChildReferences: StoredChildReferences[];
  carriedNames: StoredCarriedName[];
  unsettledAdoptions?: [string, string][];
  links?: SavedDiscoveryLinks;
  promptScans?: StoredPromptScans;
  claudeOpenings?: StoredClaudeOpenings;
}

export type MetadataGenerations = Readonly<Record<AgentKind, number>>;

// Versions stored metadata for each agent. A mismatch drops that agent's entries and carries their names until metadata replaces them.
// Bump an agent's generation for stored field changes or changed derivation rules of its sessions, including agent-run classification in transcript.ts and codex.ts.
// Bump the Claude generation for each change of its title, status, context, turn-start, agent-run and repeated-record
// rules. A restart does not repair a missed bump, because a start reuses the proved entries of unchanged files without
// a read.
// Bump both generations for a change that alters both agents' facts.
// Unchanged files otherwise retain valid-looking stale facts indefinitely.
// The initial metadata budget, `INITIAL_RAIL_READ_BYTES`, spreads large workspace rebuilds across refreshes.
// Targeted invalidation avoids a full rebuild when affected entries are identifiable at load.
// Codex opening rows use `CODEX_META_VERSION` from codexopenings.ts and survive these generation changes.
export const METADATA_GENERATIONS: MetadataGenerations = { claude: 82, codex: 76 };

// The agent generations that each shared `metadataVersion` of `derived-session-cache-v1.json` matches.
// Each pair names the agent generation of the stored facts.
// An absent pair matches no generation. A later bump of one agent's generation stops importing that agent's entries.
export const V1_METADATA_GENERATIONS: Readonly<Record<number, Partial<MetadataGenerations>>> = {
  70: { claude: 71 },
  71: { claude: 71, codex: 71 },
  72: { claude: 72, codex: 72 },
};

// The agent whose source root holds a file. A file inside neither root, or inside both, has no agent.
export function sourceAgentOf(file: string): AgentKind | null {
  const claude = isInside(file, [projectsRoot()]);
  const codex = isInside(file, [codexSessionsRoot()]);
  return claude === codex ? null : claude ? 'claude' : 'codex';
}

export class DerivedCacheCheckpointState {
  private generation = 0;
  private savedGeneration = 0;
  private urgentGeneration = 0;
  private limitedGeneration = 0;

  constructor(private savedAt: number) {}

  get dirty(): boolean {
    return this.generation !== this.savedGeneration;
  }

  markChanged(priority: boolean | 'limited' = false): void {
    this.generation += 1;
    if (priority === true) {
      this.urgentGeneration = this.generation;
    } else if (priority === 'limited') {
      this.limitedGeneration = this.generation;
    }
  }

  nextDelay(now: number, interval: number, limitedInterval: number): number | null {
    if (!this.dirty) {
      return null;
    }
    if (this.urgentGeneration > this.savedGeneration) {
      return 0;
    }
    const checkpointInterval = this.limitedGeneration > this.savedGeneration ? limitedInterval : interval;
    return Math.min(checkpointInterval, Math.max(0, this.savedAt + checkpointInterval - now));
  }

  markSaved(at: number): void {
    this.savedGeneration = this.generation;
    this.savedAt = at;
  }
}

export function enrichDerivedTitleEntry(entry: DerivedTitleEntry, read: SessionRead): DerivedTitleEntry {
  if (entry.metadataWindow?.exhausted) {
    const { exhaustedRule: _rule, ...window } = entry.metadataWindow;
    entry = { ...entry, metadataWindow: { ...window, exhausted: false } };
  }
  if (entry.stats !== null && entry.outcome !== null) {
    return entry;
  }
  const stats = entry.stats ?? sessionStatFactsOf(read);
  const outcome = entry.outcome ?? sessionOutcomeOf(read);
  if (stats === entry.stats && outcome === entry.outcome) {
    return entry;
  }
  return { ...entry, stats, outcome };
}

// The metadata recovery rule an exhausted entry was read under. An entry exhausted under an earlier rule is read again.
export const METADATA_EXHAUSTED_RULE = 2;

export function metadataRecoveryExhausted(entry: DerivedTitleEntry): boolean {
  return entry.metadataWindow?.exhausted === true && entry.metadataWindow.exhaustedRule === METADATA_EXHAUSTED_RULE;
}

export function derivedTitleNeedsRailFacts(entry: DerivedTitleEntry): boolean {
  return (
    (unresolvedMetadata(entry) && entry.expandedStatsRead !== true && !metadataRecoveryExhausted(entry)) ||
    entry.starts === undefined ||
    entry.foldedLabel === undefined
  );
}

export function railEnrichmentNeeds(
  entry: DerivedTitleEntry,
  session: Pick<SessionFile, 'mtimeMs' | 'size'>,
): { starts: boolean; metadata: boolean; recovery?: boolean } | null {
  if (!sameSessionRevision(entry, session)) {
    return null;
  }
  const starts = entry.starts === undefined;
  const metadata = unresolvedMetadata(entry) && entry.expandedStatsRead !== true && entry.metadataWindow === undefined;
  const recovery =
    unresolvedMetadata(entry) &&
    entry.expandedStatsRead !== true &&
    entry.metadataWindow?.whole === false &&
    !metadataRecoveryExhausted(entry);
  return starts || metadata || recovery ? { starts, metadata, ...(recovery ? { recovery: true } : {}) } : null;
}

export function unresolvedMetadata(entry: DerivedTitleEntry): boolean {
  return entry.stats === null || !statsHaveContext(entry.stats) || entry.outcome === null;
}

function replacedMetadataSource(previous: DerivedTitleEntry, next: DerivedTitleEntry): boolean {
  return (
    !!previous.sourceIdentity &&
    !!next.sourceIdentity &&
    (previous.sourceIdentity.dev !== next.sourceIdentity.dev || previous.sourceIdentity.ino !== next.sourceIdentity.ino)
  );
}

export function withMetadataCoverage(
  entry: DerivedTitleEntry,
  coverage: import('./transcript').MetadataCoverage,
): DerivedTitleEntry {
  return { ...entry, metadataWindow: coverage, ...(coverage.whole ? { expandedStatsRead: true } : {}) };
}

function empty(): DerivedCache {
  return { codexMetas: new Map(), titles: new Map(), claudeChildReferences: new Map(), carriedNames: new Map() };
}

// Carries only a nonempty label and a text full label from a stored row.
function carriedName(value: unknown): CarriedName | null {
  return record(value) && text(value.label) && value.label.length > 0 && text(value.fullLabel)
    ? { label: value.label, fullLabel: value.fullLabel }
    : null;
}

function carryNames(
  into: Map<string, CarriedName>,
  rows: unknown,
  nameOf: (row: Record<string, unknown>) => unknown,
): void {
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!record(row) || !fileName(row.file)) {
      continue;
    }
    const name = carriedName(nameOf(row));
    if (name) {
      into.set(row.file, name);
    }
  }
}

function metadataGenerations(value: unknown): value is MetadataGenerations {
  return (
    record(value) &&
    [value.claude, value.codex].every((generation) => Number.isInteger(generation) && (generation as number) >= 0)
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string';
}
function nonEmptyText(value: unknown): value is string {
  return text(value) && value.length > 0;
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function nullableFinite(value: unknown): value is number | null {
  return value === null || finite(value);
}

function closedChild(value: unknown): boolean {
  return nonEmptyText(value) || (record(value) && nonEmptyText(value.id) && finite(value.closedAt));
}

function backgroundCommand(value: unknown): boolean {
  return record(value) && nonEmptyText(value.id) && finite(value.startedAt);
}

function outcome(value: unknown): value is TurnOutcome | null {
  if (value === null) {
    return true;
  }
  return (
    record(value) &&
    typeof value.finished === 'boolean' &&
    typeof value.error === 'boolean' &&
    typeof value.interrupted === 'boolean' &&
    finite(value.endedAt) &&
    (!Object.prototype.hasOwnProperty.call(value, 'processEndedAt') || finite(value.processEndedAt)) &&
    (!Object.prototype.hasOwnProperty.call(value, 'openChildren') ||
      (Array.isArray(value.openChildren) && value.openChildren.every(nonEmptyText))) &&
    (!Object.prototype.hasOwnProperty.call(value, 'closedChildren') ||
      (Array.isArray(value.closedChildren) && value.closedChildren.every(closedChild))) &&
    (!Object.prototype.hasOwnProperty.call(value, 'taskCompletions') ||
      validClaudeTaskCompletions(value.taskCompletions)) &&
    (!Object.prototype.hasOwnProperty.call(value, 'backgroundCommands') ||
      (Array.isArray(value.backgroundCommands) && value.backgroundCommands.every(backgroundCommand)))
  );
}

function turnStarts(value: unknown): value is TurnStarts {
  return (
    record(value) &&
    Array.isArray(value.starts) &&
    value.starts.every(finite) &&
    typeof value.whole === 'boolean' &&
    (value.scheduled === undefined || (Array.isArray(value.scheduled) && value.scheduled.every(finite)))
  );
}

function nonNegative(value: unknown): value is number {
  return finite(value) && value >= 0;
}

function contextRequest(value: unknown): boolean {
  return (
    value === null ||
    (record(value) &&
      finite(value.at) &&
      (value.effort === undefined || value.effort === null || nonEmptyText(value.effort)) &&
      (value.bedrock === undefined || typeof value.bedrock === 'boolean') &&
      (value.claudeCodeVersion === undefined ||
        value.claudeCodeVersion === null ||
        nonEmptyText(value.claudeCodeVersion)) &&
      (value.lifetime === null || isCacheLifetime(value.lifetime)) &&
      isUsageInferenceClass(value.inferenceClass) &&
      (value.serviceTier === null || nonEmptyText(value.serviceTier)) &&
      typeof value.readBack === 'boolean' &&
      nonNegative(value.outputTokens))
  );
}

function usageCounts(value: unknown): value is UsageCounts {
  if (!record(value)) {
    return false;
  }
  const required = ['input', 'cacheWrite1h', 'cacheWrite5m', 'cacheRead', 'output', 'thinking'];
  return (
    required.every((key) => nonNegative(value[key])) &&
    (value.requests === undefined || nonNegative(value.requests)) &&
    (value.cacheWrite30m === undefined || nonNegative(value.cacheWrite30m))
  );
}

function usage(value: unknown): value is TurnUsage {
  if (!record(value)) {
    return false;
  }
  const usageRecord = value;
  if (!usageCounts(usageRecord)) {
    return false;
  }
  if (usageRecord.byContextBand === undefined) {
    return true;
  }
  const bands = usageRecord.byContextBand;
  if (!record(bands)) {
    return false;
  }
  const parts: UsageCounts[] = [];
  for (const band of ['short', 'long']) {
    const part = bands[band];
    if (part === undefined) {
      continue;
    }
    if (!usageCounts(part)) {
      return false;
    }
    parts.push(part);
  }
  if (!parts.length) {
    return false;
  }
  const total = parts.reduce(
    (sum, part) => ({
      requests: (sum.requests ?? 0) + (part.requests ?? 0),
      input: sum.input + part.input,
      cacheWrite1h: sum.cacheWrite1h + part.cacheWrite1h,
      cacheWrite5m: sum.cacheWrite5m + part.cacheWrite5m,
      cacheWrite30m: (sum.cacheWrite30m ?? 0) + (part.cacheWrite30m ?? 0),
      cacheRead: sum.cacheRead + part.cacheRead,
      output: sum.output + part.output,
      thinking: sum.thinking + part.thinking,
    }),
    {
      requests: 0,
      input: 0,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheWrite30m: 0,
      cacheRead: 0,
      output: 0,
      thinking: 0,
    },
  );
  return (
    (total.requests ?? 0) === (value.requests ?? 0) &&
    total.input === value.input &&
    total.cacheWrite1h === value.cacheWrite1h &&
    total.cacheWrite5m === value.cacheWrite5m &&
    (total.cacheWrite30m ?? 0) === (value.cacheWrite30m ?? 0) &&
    total.cacheRead === value.cacheRead &&
    total.output === value.output &&
    total.thinking === value.thinking
  );
}

// Tool kinds of a usage part. A kind's usage is its even part of its requests, so it can be fractional.
function usageTools(value: unknown): boolean {
  return (
    record(value) &&
    Number.isInteger(value.requests) &&
    Number(value.requests) >= 0 &&
    record(value.kinds) &&
    Object.values(value.kinds).every(
      (kind) =>
        record(kind) &&
        Number.isInteger(kind.requests) &&
        Number(kind.requests) >= 0 &&
        Number(kind.requests) <= Number(value.requests) &&
        usageCounts(kind.usage) &&
        ((kind.usage as TurnUsage).byContextBand === undefined ||
          (record((kind.usage as TurnUsage).byContextBand) &&
            Object.values((kind.usage as TurnUsage).byContextBand!).every(usageCounts))),
    )
  );
}

function usageParts(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  return (
    Array.isArray(value) &&
    value.every(
      (part) =>
        record(part) &&
        (part.model === null || nonEmptyText(part.model)) &&
        (part.provider === null || nonEmptyText(part.provider)) &&
        nullableFinite(part.contextWindow) &&
        (part.contextBand === null || part.contextBand === 'short' || part.contextBand === 'long') &&
        isUsageInferenceClass(part.inferenceClass) &&
        (part.bedrockProfile === undefined || nonEmptyText(part.bedrockProfile)) &&
        (part.serviceTier === null || nonEmptyText(part.serviceTier)) &&
        (part.unclassifiedCacheWrite === undefined || nonNegative(part.unclassifiedCacheWrite)) &&
        (part.incomplete === undefined || typeof part.incomplete === 'boolean') &&
        (part.requestCountExact === undefined || part.requestCountExact === false) &&
        (part.linkedInvocationId === undefined ||
          part.linkedInvocationId === null ||
          nonEmptyText(part.linkedInvocationId)) &&
        (part.waits === undefined ||
          (record(part.waits) &&
            Number.isInteger(part.waits.requests) &&
            Number(part.waits.requests) > 0 &&
            Number.isInteger(part.waits.timedOut) &&
            Number(part.waits.timedOut) >= 0 &&
            Number(part.waits.timedOut) <= Number(part.waits.requests) &&
            (part.waits.tools === undefined ||
              (record(part.waits.tools) &&
                Object.values(part.waits.tools).every((count) => Number.isInteger(count) && Number(count) > 0))) &&
            usage(part.waits.usage))) &&
        (part.tools === undefined || usageTools(part.tools)) &&
        usage(part.usage),
    )
  );
}

function stats(value: unknown): value is SessionStatFacts | null {
  if (value === null) {
    return true;
  }
  if (!record(value) || !Array.isArray(value.turns) || !Array.isArray(value.compactions)) {
    return false;
  }
  return (
    (value.denialReasons === undefined ||
      (Array.isArray(value.denialReasons) &&
        value.denialReasons.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every(nonEmptyText)))) &&
    value.turns.every(
      (turn) =>
        record(turn) &&
        finite(turn.startedAt) &&
        finite(turn.endedAt) &&
        typeof turn.finished === 'boolean' &&
        typeof turn.error === 'boolean' &&
        (turn.model === null || nonEmptyText(turn.model)) &&
        (turn.effort === undefined || turn.effort === null || nonEmptyText(turn.effort)) &&
        (turn.provider === null || nonEmptyText(turn.provider)) &&
        usage(turn.usage) &&
        usageParts(turn.usageParts) &&
        nonNegative(turn.contextTokens) &&
        nullableFinite(turn.contextWindow) &&
        contextRequest(turn.contextRequest) &&
        typeof turn.childSpendPartial === 'boolean',
    ) &&
    value.compactions.every(
      (compaction) =>
        record(compaction) &&
        finite(compaction.at) &&
        nonNegative(compaction.contextAfter) &&
        (compaction.retainedContext === undefined ||
          (record(compaction.retainedContext) &&
            nonNegative(compaction.retainedContext.tokens) &&
            nullableFinite(compaction.retainedContext.window))) &&
        text(compaction.trigger) &&
        (compaction.model === null || nonEmptyText(compaction.model)),
    )
  );
}

function titleEntry(value: unknown): value is DerivedTitleEntry {
  return (
    record(value) &&
    finite(value.mtimeMs) &&
    finite(value.size) &&
    text(value.label) &&
    text(value.fullLabel) &&
    nullableFinite(value.activityMs) &&
    typeof value.agentRun === 'boolean' &&
    outcome(value.outcome) &&
    (value.backgroundCommands === undefined ||
      (Array.isArray(value.backgroundCommands) && value.backgroundCommands.every(backgroundCommand))) &&
    stats(value.stats) &&
    (value.heldStats === undefined || stats(value.heldStats)) &&
    (value.heldRevision === undefined ||
      (value.heldStats !== undefined &&
        record(value.heldRevision) &&
        finite(value.heldRevision.mtimeMs) &&
        nonNegative(value.heldRevision.size))) &&
    (value.expandedStatsRead === undefined || typeof value.expandedStatsRead === 'boolean') &&
    (value.metadataWindow === undefined ||
      (record(value.metadataWindow) &&
        typeof value.metadataWindow.whole === 'boolean' &&
        nonNegative(value.metadataWindow.windowBytes) &&
        (value.metadataWindow.exhausted === undefined || typeof value.metadataWindow.exhausted === 'boolean') &&
        (value.metadataWindow.exhaustedRule === undefined || nonNegative(value.metadataWindow.exhaustedRule)))) &&
    (value.sourceIdentity === undefined ||
      (record(value.sourceIdentity) &&
        (finite(value.sourceIdentity.dev) ||
          (typeof value.sourceIdentity.dev === 'string' && /^(0|[1-9][0-9]*)$/.test(value.sourceIdentity.dev))) &&
        (finite(value.sourceIdentity.ino) ||
          (typeof value.sourceIdentity.ino === 'string' && /^[1-9][0-9]*$/.test(value.sourceIdentity.ino))))) &&
    (value.starts === undefined || turnStarts(value.starts)) &&
    (value.foldedLabel === undefined || text(value.foldedLabel)) &&
    (value.agentRunScan === undefined || agentRunScan(value.agentRunScan)) &&
    (value.nameSource === undefined ||
      value.nameSource === 'custom' ||
      value.nameSource === 'generated' ||
      value.nameSource === 'prompt') &&
    (value.nameAt === undefined || (typeof value.nameAt === 'number' && Number.isFinite(value.nameAt))) &&
    (value.headKey === undefined || typeof value.headKey === 'string') &&
    (value.withdrawnPrompt === undefined || typeof value.withdrawnPrompt === 'boolean')
  );
}

function startProof(value: unknown): value is StartProof {
  return (
    record(value) &&
    value.rules === START_PROOF_RULES &&
    [value.metadata, value.starts, value.verdict].every((member) => member === undefined || member === true)
  );
}

function agentRunScan(value: unknown): value is AgentRunScan {
  return (
    record(value) &&
    nonNegative(value.bytes) &&
    Number.isInteger(value.bytes) &&
    nonNegative(value.prompts) &&
    Number.isInteger(value.prompts) &&
    typeof value.finished === 'boolean' &&
    typeof value.person === 'boolean' &&
    typeof value.unattended === 'boolean' &&
    typeof value.changedFile === 'boolean' &&
    typeof value.deniedTool === 'boolean' &&
    typeof value.command === 'boolean' &&
    typeof value.bridgeSession === 'boolean' &&
    typeof value.bg === 'boolean' &&
    (value.end === undefined || (nonNegative(value.end) && Number.isInteger(value.end))) &&
    (value.source === undefined ||
      (record(value.source) &&
        nonNegative(value.source.size) &&
        finite(value.source.mtimeMs) &&
        supportedFileIdentity(value.source))) &&
    (value.malformed === undefined || value.malformed === true) &&
    (value.entrypoint === undefined || value.entrypoint === 'sdk' || value.entrypoint === 'other')
  );
}

function fileName(value: unknown): value is string {
  return text(value) && value.length > 0;
}

function childReference(value: unknown, parentSessionId: string): value is ClaudeChildSessionReference {
  if (
    !record(value) ||
    value.parentSessionId !== parentSessionId ||
    !nonEmptyText(value.sessionId) ||
    !/^[A-Za-z0-9-]+$/.test(value.sessionId) ||
    !Array.isArray(value.toolUseIds) ||
    !value.toolUseIds.every(nonEmptyText)
  ) {
    return false;
  }
  if (value.kind === 'subagent') {
    return fileName(value.file);
  }
  // Dispatch references require an explicit `owned` boolean. Missing ownership rejects the cached entry and requests another parent read.
  return (
    value.kind === 'dispatch' &&
    (value.agent === 'claude' || value.agent === 'codex') &&
    (value.agent !== 'codex' || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.sessionId)) &&
    value.file === null &&
    (value.name === null || typeof value.name === 'string') &&
    typeof value.owned === 'boolean' &&
    (value.ownerUnknown === undefined || value.ownerUnknown === true)
  );
}

// A merged link names its own parent. A resolved dispatch link also names the dispatched session's file.
function savedLink(value: unknown): value is ClaudeChildSessionReference {
  if (!record(value) || !nonEmptyText(value.parentSessionId)) return false;
  if (value.kind === undefined || value.kind === 'subagent')
    return childReference({ ...value, kind: 'subagent' }, value.parentSessionId);
  return (
    (value.file === null || fileName(value.file)) && childReference({ ...value, file: null }, value.parentSessionId)
  );
}

function savedChild(value: unknown): value is ClaudeChildSessionFile {
  return (
    record(value) &&
    value.agent === 'claude' &&
    fileName(value.file) &&
    nonEmptyText(value.sessionId) &&
    nonEmptyText(value.parentSessionId) &&
    nonEmptyText(value.cwd) &&
    value.childTranscript === true &&
    value.agentRun === true &&
    Array.isArray(value.toolUseIds) &&
    value.toolUseIds.every(nonEmptyText) &&
    nonNegative(value.size) &&
    nonNegative(value.mtimeMs) &&
    (value.dev === undefined || fileIdentityValue(value.dev)) &&
    (value.ino === undefined || fileIdentityValue(value.ino))
  );
}

function savedDiscoveryLinks(value: unknown): value is SavedDiscoveryLinks {
  return (
    record(value) &&
    finite(value.savedAt) &&
    text(value.scope) &&
    text(value.compatibility) &&
    text(value.receiptStore) &&
    Array.isArray(value.references) &&
    Array.isArray(value.children) &&
    value.references.length + value.children.length <= MAX_SAVED_DISCOVERY_LINKS &&
    value.references.every(savedLink) &&
    value.children.every(savedChild)
  );
}

function codexDispatchCursor(value: unknown, parentSessionId: string, size: number): boolean {
  if (!record(value)) return false;
  return (
    nonNegative(value.offset) &&
    Number.isInteger(value.offset) &&
    value.offset <= size &&
    value.size === size &&
    validRelationshipEvidence(value.evidence, value.offset) &&
    value.evidence.provisional.size === value.size &&
    value.evidence.provisional.mtimeMs === value.mtimeMs &&
    value.evidence.provisional.dev === value.dev &&
    value.evidence.provisional.ino === value.ino &&
    Number.isSafeInteger(value.target) &&
    (value.target as number) >= value.offset &&
    (value.target as number) <= size &&
    (value.replayThrough === undefined
      ? value.replayFragment === undefined
      : value.fragmentStart !== null &&
        nonNegative(value.fragmentStart) &&
        nonNegative(value.replayThrough) &&
        Number.isSafeInteger(value.replayThrough) &&
        value.replayThrough >= value.fragmentStart &&
        value.replayThrough <= value.offset &&
        typeof value.replayFragment === 'string' &&
        Buffer.from(value.replayFragment, 'base64').toString('base64') === value.replayFragment &&
        Buffer.byteLength(value.replayFragment, 'base64') <= 4 * 1024 * 1024 &&
        Buffer.byteLength(value.replayFragment, 'base64') === value.replayThrough - value.fragmentStart) &&
    nonNegative(value.mtimeMs) &&
    typeof value.fragment === 'string' &&
    Buffer.from(value.fragment, 'base64').toString('base64') === value.fragment &&
    value.fragment.length <= 6 * 1024 * 1024 &&
    (value.fragmentStart === null ||
      (nonNegative(value.fragmentStart) &&
        Number.isInteger(value.fragmentStart) &&
        value.fragmentStart <= value.offset)) &&
    typeof value.skipLongLine === 'boolean' &&
    (value.lostRecords === undefined || typeof value.lostRecords === 'boolean') &&
    value.exportPolicy === undefined &&
    typeof value.head === 'string' &&
    /^[0-9a-f]{64}$/.test(value.head) &&
    typeof value.anchor === 'string' &&
    /^[0-9a-f]{64}$/.test(value.anchor) &&
    fileIdentityValue(value.dev) &&
    fileIdentityValue(value.ino) &&
    value.parentSessionId === parentSessionId &&
    typeof value.terminalApplied === 'boolean' &&
    (value.openingTimestamp === null || nonNegative(value.openingTimestamp)) &&
    (value.openingSessionId === null || nonEmptyText(value.openingSessionId)) &&
    (value.nativeSpawnedAt === null || nonNegative(value.nativeSpawnedAt)) &&
    Array.isArray(value.pendingOwnershipTurnIds) &&
    value.pendingOwnershipTurnIds.length <= 64 &&
    value.pendingOwnershipTurnIds.every(nonEmptyText) &&
    typeof value.foreignSessionMeta === 'boolean' &&
    typeof value.currentTurnRepeated === 'boolean' &&
    (value.currentTurnId === null || nonEmptyText(value.currentTurnId)) &&
    nonNegative(value.currentOccurrence) &&
    Number.isInteger(value.currentOccurrence) &&
    typeof value.currentTurnClassified === 'boolean' &&
    typeof value.currentTurnCopied === 'boolean' &&
    (value.lastTurnId === null || nonEmptyText(value.lastTurnId)) &&
    nonNegative(value.lastOccurrence) &&
    Number.isInteger(value.lastOccurrence) &&
    Array.isArray(value.seenTurnIds) &&
    value.seenTurnIds.length <= 1024 &&
    value.seenTurnIds.every(nonEmptyText) &&
    (value.seenBloom === null || (typeof value.seenBloom === 'string' && value.seenBloom.length <= 90_000)) &&
    Array.isArray(value.candidates) &&
    value.candidates.length <= MAX_CLAUDE_CHILD_REFERENCES_PER_FILE &&
    value.candidates.every(
      (candidate: unknown) =>
        record(candidate) &&
        nonEmptyText(candidate.turnId) &&
        nonNegative(candidate.occurrence) &&
        Number.isInteger(candidate.occurrence) &&
        typeof candidate.classified === 'boolean' &&
        childReference(candidate.reference, parentSessionId),
    )
  );
}

function fileRevision(value: unknown): boolean {
  return (
    record(value) &&
    [value.size, value.mtimeMs].every(nonNegative) &&
    fileIdentityValue(value.dev) &&
    fileIdentityValue(value.ino)
  );
}

function dispatchActivityRead(value: unknown): boolean {
  return (
    record(value) &&
    typeof value.covered === 'boolean' &&
    (value.artifactsComplete === null || typeof value.artifactsComplete === 'boolean')
  );
}

function blockedCalls(value: unknown): boolean {
  return (
    record(value) &&
    nonNegative(value.more) &&
    Array.isArray(value.calls) &&
    value.calls.every(
      (call) =>
        record(call) &&
        (call.id === null || text(call.id)) &&
        nonEmptyText(call.tool) &&
        text(call.operation) &&
        (call.reason === null || nonEmptyText(call.reason)),
    )
  );
}

function savedDispatchFacts(value: unknown): value is SavedDispatchFacts {
  if (!record(value) || !record(value.facts)) return false;
  const facts = value.facts;
  const spend = facts.spend;
  if (!record(spend)) return false;
  return (
    value.version === DISPATCH_FACTS_VERSION &&
    fileRevision(value.revision) &&
    text(value.tree) &&
    (value.sourceGeneration === undefined || nonNegative(value.sourceGeneration)) &&
    (value.codexDependencies === undefined ||
      (Array.isArray(value.codexDependencies) && value.codexDependencies.every(nonEmptyText))) &&
    (value.activity === undefined || dispatchActivityRead(value.activity)) &&
    nonEmptyText(facts.sessionId) &&
    facts.refreshAt === null &&
    fileRevision(facts.revision) &&
    nullableFinite(facts.startedAt) &&
    nullableFinite(facts.endedAt) &&
    nonNegative(facts.toolUses) &&
    typeof facts.person === 'boolean' &&
    Array.isArray(spend.models) &&
    spend.models.every(record) &&
    (spend.ownModelTiers === undefined ||
      (Array.isArray(spend.ownModelTiers) &&
        spend.ownModelTiers.every(
          (part) =>
            record(part) &&
            (part.model === null || nonEmptyText(part.model)) &&
            (part.provider === undefined || part.provider === null || nonEmptyText(part.provider)) &&
            (part.serviceTier === undefined || part.serviceTier === null || nonEmptyText(part.serviceTier)),
        ))) &&
    typeof spend.found === 'boolean' &&
    typeof spend.partial === 'boolean' &&
    (spend.blockedCalls === undefined || blockedCalls(spend.blockedCalls))
  );
}

// Drops saved dispatched facts of another facts version, or any that fail their check, and keeps the row.
function withCurrentDispatch(value: unknown): unknown {
  if (!record(value) || value.dispatch === undefined || savedDispatchFacts(value.dispatch)) return value;
  const { dispatch: _dispatch, ...entry } = value;
  return entry;
}

// Keeps the smallest saved dispatched facts within `byteLimit` and drops the rest from their rows.
function limitSavedDispatchFacts(
  rows: Array<{ file: string; entry: ClaudeChildReferenceCacheEntry }>,
  byteLimit = MAX_SAVED_DISPATCH_FACTS_BYTES,
): Array<{ file: string; entry: ClaudeChildReferenceCacheEntry }> {
  const sized = rows
    .flatMap((row, index) =>
      row.entry.dispatch
        ? [{ index, file: row.file, bytes: Buffer.byteLength(JSON.stringify(row.entry.dispatch)) }]
        : [],
    )
    .sort((a, b) => a.bytes - b.bytes || a.file.localeCompare(b.file));
  let total = 0;
  const limited = [...rows];
  for (const row of sized) {
    if (total + row.bytes <= byteLimit) {
      total += row.bytes;
      continue;
    }
    const { dispatch: _dispatch, ...entry } = limited[row.index].entry;
    limited[row.index] = { file: row.file, entry };
  }
  return limited;
}

function childReferenceEntry(value: unknown): value is ClaudeChildReferenceCacheEntry {
  if (!record(value) || !nonEmptyText(value.sessionId)) {
    return false;
  }
  const sessionId = value.sessionId;
  return (
    value.parserVersion === CLAUDE_CHILD_REFERENCE_PARSER_VERSION &&
    (value.sourceGeneration === undefined || nonNegative(value.sourceGeneration)) &&
    (value.sequence === undefined || nonNegative(value.sequence)) &&
    (value.source === undefined || value.source === 'claude' || value.source === 'codex') &&
    (value.complete === undefined || typeof value.complete === 'boolean') &&
    (value.relationshipComplete === undefined || typeof value.relationshipComplete === 'boolean') &&
    (value.appliedCut === undefined || (nonNegative(value.appliedCut) && value.appliedCut <= (value.size as number))) &&
    (value.validatedRevision === undefined || fileRevision(value.validatedRevision)) &&
    (value.head === undefined ||
      (record(value.head) &&
        fileRevision(value.head.revision) &&
        (value.head.cwd === null || nonEmptyText(value.head.cwd)))) &&
    (value.dispatch === undefined || savedDispatchFacts(value.dispatch)) &&
    (value.pendingReferences === undefined ||
      (Array.isArray(value.pendingReferences) &&
        value.pendingReferences.length <= MAX_CLAUDE_CHILD_REFERENCES_PER_FILE &&
        value.pendingReferences.every((reference) => childReference(reference, sessionId)))) &&
    (value.visitedEof === undefined || typeof value.visitedEof === 'boolean') &&
    (value.evidence === undefined ||
      (record(value.evidence) &&
        validRelationshipEvidence(value.evidence, value.evidence.offset as number) &&
        value.evidence.provisional.size === value.size &&
        value.evidence.provisional.mtimeMs === value.mtimeMs &&
        value.evidence.provisional.dev === value.dev &&
        value.evidence.provisional.ino === value.ino &&
        (!(value.complete || value.visitedEof) ||
          (value.evidence.accepted !== null && !value.evidence.validation && value.evidence.offset === value.size)))) &&
    (value.claudeCursor === undefined || claudeRelationshipCursor(value.claudeCursor, sessionId)) &&
    (value.source !== 'codex' ||
      (typeof value.complete === 'boolean' &&
        (value.cursor === undefined || codexDispatchCursor(value.cursor, sessionId, value.size as number)))) &&
    nonNegative(value.mtimeMs) &&
    nonNegative(value.size) &&
    fileIdentityValue(value.dev) &&
    fileIdentityValue(value.ino) &&
    typeof value.childTranscript === 'boolean' &&
    Array.isArray(value.references) &&
    value.references.length <= MAX_CLAUDE_CHILD_REFERENCES_PER_FILE &&
    value.references.every((reference) => childReference(reference, sessionId))
  );
}

function claudeRelationshipCursor(value: unknown, sessionId: string): boolean {
  if (!record(value) || !record(value.state) || !record(value.revision)) return false;
  const state = value.state;
  const pairs = (rows: unknown, check: (value: unknown) => boolean) =>
    Array.isArray(rows) &&
    rows.every((row: unknown) => Array.isArray(row) && row.length === 2 && nonEmptyText(row[0]) && check(row[1]));
  return (
    value.sessionId === sessionId &&
    validRelationshipEvidence(value.evidence, value.offset as number) &&
    value.evidence.provisional.size === value.revision.size &&
    value.evidence.provisional.mtimeMs === value.revision.mtimeMs &&
    value.evidence.provisional.dev === value.revision.dev &&
    value.evidence.provisional.ino === value.revision.ino &&
    typeof value.childTranscript === 'boolean' &&
    [
      value.offset,
      value.target,
      value.applied,
      value.sequence,
      value.headBytes,
      value.fragmentBytes,
      value.revision.size,
      value.revision.mtimeMs,
    ].every(nonNegative) &&
    fileIdentityValue(value.revision.dev) &&
    fileIdentityValue(value.revision.ino) &&
    (value.applied as number) <= (value.offset as number) &&
    (value.offset as number) <= (value.target as number) &&
    (value.target as number) <= value.revision.size &&
    (value.headBytes as number) <= 256 &&
    typeof value.head === 'string' &&
    /^[0-9a-f]{64}$/.test(value.head) &&
    typeof value.anchor === 'string' &&
    /^[0-9a-f]{64}$/.test(value.anchor) &&
    typeof value.terminalApplied === 'boolean' &&
    Array.isArray(value.fragments) &&
    value.fragments.every(
      (part: unknown) =>
        typeof part === 'string' && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(part),
    ) &&
    value.fragments.reduce((sum: number, part: string) => sum + Buffer.byteLength(part, 'base64'), 0) ===
      value.fragmentBytes &&
    Array.isArray(state.launches) &&
    state.launches.every(nonEmptyText) &&
    pairs(state.children, (ids) => Array.isArray(ids) && ids.every(nonEmptyText)) &&
    pairs(
      state.shellLaunches,
      (launch) =>
        record(launch) &&
        ['native', 'codex-native', 'receipt'].includes(launch.kind as string) &&
        nonNegative(launch.count),
    ) &&
    pairs(
      state.dispatches,
      (references) =>
        Array.isArray(references) && references.every((reference) => childReference(reference, sessionId)),
    )
  );
}

export function sameClaudeChildReferenceCaches(
  left: ReadonlyMap<string, ClaudeChildReferenceCacheEntry>,
  right: ReadonlyMap<string, ClaudeChildReferenceCacheEntry>,
): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [file, entry] of left) {
    const peer = right.get(file);
    if (!peer || JSON.stringify(entry) !== JSON.stringify(peer)) {
      return false;
    }
  }
  return true;
}

export interface DerivedCacheSources {
  // `derived-session-cache-v1.json`. Only absence of the current file permits its import.
  previous?: string;
  // `derived-session-cache.json`. Only absence of the current and previous files permits its import.
  legacy?: string;
  // Qualifies each entry's agent. Defaults to `sourceAgentOf`.
  agentOf?: (file: string) => AgentKind | null;
  // `readTextWithSize` passes it the size of the file that loaded, before the parse.
  read?: (bytes: number) => void;
}

// Format 2 stores one metadata generation per agent and an agent on every title row.
// Format 1 rows carry no agent. Import takes each row's agent from `agentOf` and its generation from `V1_METADATA_GENERATIONS`.
// Rows of an unknown agent or an incompatible generation keep only their names.
export function loadDerivedCache(
  file: string,
  sources: string | DerivedCacheSources = {},
  generations: MetadataGenerations = METADATA_GENERATIONS,
): DerivedCache {
  const options: DerivedCacheSources = typeof sources === 'string' ? { legacy: sources } : sources;
  const agentOf = options.agentOf ?? sourceAgentOf;
  let source: 'current' | 'previous' | 'legacy' | undefined;
  try {
    let text = '';
    for (const [name, candidate] of [
      ['current', file],
      ['previous', options.previous],
      ['legacy', options.legacy],
    ] as const) {
      if (candidate === undefined) continue;
      try {
        text = readTextWithSize(candidate, options.read);
        source = name;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    if (source === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    const parsed: unknown = JSON.parse(text);
    const loaded = empty();
    loaded.reuse = { reason: 'reused', source, checkpoint: 'missing' };
    if (!record(parsed)) {
      loaded.reuse.reason = 'invalid-format';
      return loaded;
    }
    const legacy = source === 'legacy' || (options.legacy === undefined && parsed.formatVersion === undefined);
    const format = legacy ? 0 : parsed.formatVersion;
    const valid =
      legacy ||
      (format === 2 && source === 'current' && metadataGenerations(parsed.metadataGenerations)) ||
      (format === 1 &&
        (source === 'previous' || options.previous === undefined) &&
        Number.isInteger(parsed.metadataVersion) &&
        (parsed.metadataVersion as number) >= 0);
    if (!valid) {
      loaded.reuse.reason = 'invalid-format';
      return loaded;
    }
    const knownLegacy = parsed.version === 63 || parsed.version === 64;
    if ((!legacy || knownLegacy) && Array.isArray(parsed.commitRepositories)) {
      loaded.commitRepositories = boundedCommitRepositories(parsed.commitRepositories);
    }
    loaded.reuse.format = format as number;
    loaded.codexMetas = legacy ? storedCodexMetas(parsed) : new Map();
    if (format === 2 && savedDiscoveryLinks(parsed.links)) loaded.links = parsed.links;
    else if (format === 2 && parsed.links !== undefined) loaded.linksMalformed = true;
    if (format === 2) loaded.promptScans = storedPromptScans(parsed.promptScans);
    if (format === 2) loaded.claudeOpenings = storedClaudeOpenings(parsed.claudeOpenings);
    if (Array.isArray(parsed.unsettledAdoptions)) {
      const rows = parsed.unsettledAdoptions.filter(
        (row): row is [string, string] =>
          Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && typeof row[1] === 'string',
      );
      if (rows.length) loaded.unsettledAdoptions = new Map(rows);
    }
    carryNames(loaded.carriedNames, parsed.carriedNames, (row) => row);
    loaded.reuse.storedGeneration = legacy
      ? parsed.version
      : format === 1
        ? parsed.metadataVersion
        : parsed.metadataGenerations;
    // Legacy metadata matches no current generation.
    const stored: Partial<MetadataGenerations> = legacy
      ? {}
      : format === 1
        ? (V1_METADATA_GENERATIONS[parsed.metadataVersion as number] ?? {})
        : (parsed.metadataGenerations as MetadataGenerations);
    const compatible = (agent: AgentKind | null) => agent !== null && stored[agent] === generations[agent];
    const agentOfRow = (row: Record<string, unknown>): AgentKind | null => {
      if (format === 1) return agentOf(row.file as string);
      const qualified = agentOf(row.file as string);
      return (row.agent === 'claude' || row.agent === 'codex') && qualified === row.agent ? row.agent : null;
    };
    if (!compatible('claude') && !compatible('codex')) {
      loaded.reuse.reason = 'generation-mismatch';
      carryNames(loaded.carriedNames, parsed.titles, (row) => row.entry);
    } else if (!Array.isArray(parsed.titles)) {
      loaded.reuse.reason = 'invalid-rows';
    } else {
      let rejected = 0;
      for (const row of parsed.titles) {
        if (!record(row) || !fileName(row.file)) continue;
        if (!compatible(agentOfRow(row))) {
          rejected++;
          carryNames(loaded.carriedNames, [row], (title) => title.entry);
        } else if (titleEntry(row.entry)) {
          if (!startProof(row.entry.startProof)) delete row.entry.startProof;
          loaded.titles.set(row.file, row.entry);
          loaded.carriedNames.delete(row.file);
        }
      }
      if (rejected) loaded.reuse.rejectedTitles = rejected;
    }
    const relationshipRows = Array.isArray(parsed.claudeChildReferences) ? parsed.claudeChildReferences : [];
    loaded.relationshipRejections = new Map();
    loaded.reuse.relationshipRejected = {};
    for (const row of relationshipRows) {
      const entry = record(row) ? withCurrentDispatch(row.entry) : undefined;
      const accepted = childReferenceEntry(entry) ? entry : undefined;
      const reason: RelationshipRejection | undefined =
        !record(row) || !fileName(row.file)
          ? 'path'
          : (legacy && !knownLegacy) || (record(entry) && entry.parserVersion !== CLAUDE_CHILD_REFERENCE_PARSER_VERSION)
            ? 'parser'
            : accepted
              ? undefined
              : record(entry) && !fileRevision(entry)
                ? 'stamp'
                : record(entry) &&
                    entry.claudeCursor !== undefined &&
                    !claudeRelationshipCursor(entry.claudeCursor, entry.sessionId as string)
                  ? 'cursor'
                  : record(entry) &&
                      entry.cursor !== undefined &&
                      !codexDispatchCursor(entry.cursor, entry.sessionId as string, entry.size as number)
                    ? 'cursor'
                    : !childReferenceEntry(entry)
                      ? 'state'
                      : undefined;
      if (reason) {
        const agent = !record(entry)
          ? 'unknown'
          : entry.source === 'codex'
            ? 'codex'
            : entry.source === 'claude' || entry.source === undefined
              ? 'claude'
              : 'unknown';
        const key = `${agent}:${reason}`;
        loaded.reuse.relationshipRejected[key] = (loaded.reuse.relationshipRejected[key] ?? 0) + 1;
        if (record(row) && fileName(row.file)) loaded.relationshipRejections.set(normalizeFsPath(row.file), reason);
      } else if (record(row) && accepted) {
        loaded.claudeChildReferences.set(normalizeFsPath(row.file as string), accepted);
      }
    }
    const admitted = loaded.claudeChildReferences;
    loaded.claudeChildReferences = new Map(
      limitCodexDispatchCursors(admitted).slice(0, MAX_CLAUDE_CHILD_REFERENCE_FILES),
    );
    loaded.reuse.rejectedRelationships = relationshipRows.length - loaded.claudeChildReferences.size;
    loaded.reuse.acceptedRelationships = loaded.claudeChildReferences.size;
    // Imported rows reach the current file at the next checkpoint, even when no source grows.
    loaded.migrationPending =
      format !== 2 &&
      !!(
        (legacy && knownLegacy) ||
        (format === 1 && record(parsed.discovery)) ||
        loaded.commitRepositories?.length ||
        loaded.titles.size ||
        loaded.claudeChildReferences.size ||
        loaded.carriedNames.size ||
        loaded.codexMetas.size
      );
    const pending = parsed.discovery;
    if (
      !legacy &&
      loaded.reuse.rejectedRelationships === 0 &&
      Array.isArray(parsed.claudeChildReferences) &&
      retainedDiscoveryRelationships(admitted, loaded.claudeChildReferences) &&
      record(pending) &&
      compatibleDiscovery(
        pending as unknown as import('./progressiveworker').DiscoveryCheckpoint,
        CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
      ) &&
      validDiscoveryCheckpoint(pending)
    ) {
      loaded.discovery = pending;
      if (
        !loaded.discovery.completed.every((file) => {
          const entry = loaded.claudeChildReferences.get(normalizeFsPath(file));
          return entry?.complete === true || entry?.visitedEof === true;
        })
      )
        loaded.discovery = undefined;
      loaded.reuse.checkpoint = loaded.discovery ? 'reused' : 'invalid';
    }
    if (pending && !loaded.discovery) loaded.reuse.checkpoint = legacy ? 'incompatible' : 'invalid';
    return loaded;
  } catch (error) {
    return {
      ...empty(),
      reuse: { reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' },
    };
  }
}

// A missing row or unfinished cursor invalidates the scheduler that depended on it.
function retainedDiscoveryRelationships(
  before: ReadonlyMap<string, ClaudeChildReferenceCacheEntry>,
  after: ReadonlyMap<string, ClaudeChildReferenceCacheEntry>,
): boolean {
  for (const [file, entry] of before) {
    const retained = after.get(normalizeFsPath(file));
    if (!retained || !childReferenceEntry(retained)) return false;
    if (
      !entry.complete &&
      !entry.visitedEof &&
      ((entry.cursor && !retained.cursor) || (entry.claudeCursor && !retained.claudeCursor))
    )
      return false;
    if ((entry.complete && !retained.complete) || (entry.visitedEof && !retained.visitedEof)) return false;
  }
  return true;
}

export function saveDerivedCache(
  file: string,
  titles: Iterable<[string, DerivedTitleEntry]>,
  claudeChildReferences: Iterable<[string, ClaudeChildReferenceCacheEntry]> = [],
  carriedNames: Iterable<[string, CarriedName]> = [],
  replace: (temporary: string, target: string) => void = fs.renameSync,
  discovery?: import('./progressiveworker').DiscoveryCheckpoint,
  commitRepositories: Iterable<VerifiedCommitRepository> = [],
  agentOf: (file: string) => AgentKind | null = sourceAgentOf,
  links?: SavedDiscoveryLinks,
  // A later scan of the same file replaces an earlier one. A scan that `savedPromptScanOf` refuses replaces nothing.
  promptScans: Iterable<[string, HumanPromptScan]> = [],
  unsettledAdoptions: Iterable<[string, string]> = [],
  claudeOpenings?: SavedClaudeOpenings,
  // `bytes` is the size of the written file before its rename, or null when its stat failed.
  saved?: (dropped: Record<AgentKind, number>, bytes: number | null) => void,
): void {
  const savedScans = new Map<string, HumanPromptScan>();
  for (const [scanFile, scan] of promptScans) {
    const saved = savedPromptScanOf(scan);
    if (saved) savedScans.set(scanFile, saved);
  }
  const unqualified = new Map<string, CarriedName>();
  const titleRows: StoredTitle[] = [];
  for (const [entryFile, entry] of titles) {
    const agent = agentOf(entryFile);
    // An entry without a qualified agent keeps only its name.
    if (agent === null) unqualified.set(entryFile, { label: entry.label, fullLabel: entry.fullLabel });
    else
      titleRows.push({
        file: entryFile,
        agent,
        entry: withoutHeldStarts(entry.agentRun === null ? { ...entry, agentRun: false } : entry),
      });
  }
  titleRows.sort((a, b) => a.file.localeCompare(b.file));
  const titled = new Set(titleRows.map((row) => row.file));
  const sourceEntries = new Map([...claudeChildReferences].map(([key, entry]) => [normalizeFsPath(key), entry]));
  const childRows = limitCodexDispatchCursors(sourceEntries)
    .filter(([, entry]) => entry.references.length <= MAX_CLAUDE_CHILD_REFERENCES_PER_FILE)
    .map(([entryFile, entry]) => ({ file: normalizeFsPath(entryFile), entry }))
    .sort(
      (a, b) =>
        Number(b.entry.claudeCursor !== undefined && b.entry.claudeCursor.offset < b.entry.claudeCursor.target) -
          Number(a.entry.claudeCursor !== undefined && a.entry.claudeCursor.offset < a.entry.claudeCursor.target) ||
        a.file.localeCompare(b.file),
    );
  const data: StoredCache = {
    commitRepositories: boundedCommitRepositories(commitRepositories),
    formatVersion: 2,
    metadataGenerations: METADATA_GENERATIONS,
    discovery:
      compatibleDiscovery(discovery, CLAUDE_CHILD_REFERENCE_PARSER_VERSION) &&
      retainedDiscoveryRelationships(
        sourceEntries,
        new Map(childRows.slice(0, MAX_CLAUDE_CHILD_REFERENCE_FILES).map((row) => [row.file, row.entry])),
      )
        ? discovery
        : undefined,
    titles: titleRows,
    claudeChildReferences: limitSavedDispatchFacts(childRows.slice(0, MAX_CLAUDE_CHILD_REFERENCE_FILES)),
    // Persists carried names until a title entry replaces them, including across restarts.
    unsettledAdoptions: [...unsettledAdoptions],
    carriedNames: [...carriedNames, ...unqualified]
      .filter(([entryFile, name]) => !titled.has(entryFile) && carriedName(name))
      .map(([entryFile, name]) => ({ file: entryFile, label: name.label, fullLabel: name.fullLabel }))
      .sort((a, b) => a.file.localeCompare(b.file)),
    links: links && links.references.length + links.children.length <= MAX_SAVED_DISCOVERY_LINKS ? links : undefined,
    promptScans: {
      rulesVersion: PROMPT_SCAN_RULES_VERSION,
      scans: limitPromptScans(savedScans)
        .map(([scanFile, scan]) => ({ file: scanFile, found: scan.found, bytes: scan.bytes, ...scan.source! }))
        .sort((a, b) => a.file.localeCompare(b.file)),
    },
    claudeOpenings: claudeOpenings && {
      rulesVersion: CLAUDE_OPENINGS_RULES_VERSION,
      parents: storedClaudeOpeningRows(claudeOpenings.parents),
      children: storedClaudeOpeningRows(claudeOpenings.children),
    },
  };
  let bytes = null as number | null;
  const passOn: Replacement = replace;
  // The wrapper passes every argument of the write on to `replace`.
  writeFileAtomically(file, JSON.stringify(data), (...replacement: Parameters<Replacement>) => {
    try {
      bytes = fs.statSync(replacement[0]).size;
    } catch {
      bytes = null;
    }
    passOn(...replacement);
  });
  const dropped = { claude: 0, codex: 0 };
  for (const row of childRows.slice(MAX_CLAUDE_CHILD_REFERENCE_FILES)) dropped[row.entry.source ?? 'claude']++;
  saved?.(dropped, bytes);
}

// Changed parent files recreate discarded cursors. Unchanged finished sources retain their evidence.
// Evicts Codex cursors at EOF before unfinished scans, then complete entries and larger cursors.
export function limitCodexDispatchCursors(
  entries: Iterable<[string, ClaudeChildReferenceCacheEntry]>,
  byteLimit = MAX_CODEX_DISPATCH_CURSOR_BYTES,
): Array<[string, ClaudeChildReferenceCacheEntry]> {
  const rows = [...entries];
  const retainEvidence = (entry: ClaudeChildReferenceCacheEntry) => {
    const evidence = entry.claudeCursor?.evidence ?? entry.cursor?.evidence;
    const finished =
      !!evidence &&
      validRelationshipEvidence(evidence, evidence.offset) &&
      evidence.accepted !== null &&
      !evidence.validation &&
      evidence.offset === entry.size &&
      evidence.provisional.size === entry.size &&
      evidence.provisional.mtimeMs === entry.mtimeMs &&
      evidence.provisional.dev === entry.dev &&
      evidence.provisional.ino === entry.ino;
    return {
      ...entry,
      evidence: finished ? evidence : undefined,
      complete: finished && entry.complete === true,
      relationshipComplete: finished && entry.relationshipComplete === true,
      visitedEof: finished && entry.visitedEof === true,
    };
  };
  // Unfinished Claude cursors retain unmatched launches that cannot be recreated at their saved offset.
  // Keep them above the soft budget. The scheduler protects one large pending source.
  let claudeBytes = rows.reduce(
    (sum, [, entry]) =>
      sum +
      (entry.claudeCursor ? Buffer.byteLength(JSON.stringify(entry.claudeCursor)) : 0) +
      (entry.evidence ? Buffer.byteLength(JSON.stringify(entry.evidence)) : 0),
    0,
  );
  for (let index = 0; index < rows.length && claudeBytes > byteLimit; index++) {
    const [file, entry] = rows[index];
    if (
      !entry.claudeCursor ||
      entry.claudeCursor.offset < entry.claudeCursor.target ||
      (entry.claudeCursor.fragmentBytes && !entry.claudeCursor.terminalApplied) ||
      entry.claudeCursor.evidence?.validation
    )
      continue;
    claudeBytes -= Buffer.byteLength(JSON.stringify(entry.claudeCursor));
    const retained = { ...retainEvidence(entry), claudeCursor: undefined };
    claudeBytes += retained.evidence ? Buffer.byteLength(JSON.stringify(retained.evidence)) : 0;
    rows[index] = [file, retained];
  }
  const sized = rows.flatMap(([file, entry], index) =>
    entry.source === 'codex' && entry.cursor
      ? [
          {
            file,
            index,
            bytes: Buffer.byteLength(JSON.stringify(entry.cursor)),
            visitedEof: entry.visitedEof === true,
            complete: entry.complete === true,
          },
        ]
      : [],
  );
  let total = claudeBytes + sized.reduce((sum, row) => sum + row.bytes, 0);
  for (const row of sized.sort(
    (a, b) =>
      Number(b.visitedEof) - Number(a.visitedEof) ||
      Number(b.complete) - Number(a.complete) ||
      b.bytes - a.bytes ||
      a.file.localeCompare(b.file),
  )) {
    if (total <= byteLimit) break;
    const [file, entry] = rows[row.index];
    const retained = { ...retainEvidence(entry), cursor: undefined };
    rows[row.index] = [file, retained];
    total -= row.bytes - (retained.evidence ? Buffer.byteLength(JSON.stringify(retained.evidence)) : 0);
  }
  return rows;
}
