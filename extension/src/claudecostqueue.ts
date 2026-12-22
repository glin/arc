import {
  costStateDependency,
  costStateIdentity,
  costStateNeedsReplacement,
  forkClaudeCostProgress,
  reconcileClaudeCostState,
  restartedCostAncestor,
} from './claudecoststate';
import {
  ClaudeCostStateDependencyIndex,
  normalizeSpendFile,
  type SessionSpendSource,
  type SpendCoverage,
  type SpendFileIndex,
  type SpendLedgerSaveQueue,
} from './projectspend';
import { createClaudeUsageLineReducer, type ClaudeUsageReducerState } from './transcript';

interface ClaudeCostStateQueueEffects {
  coverage?: Pick<SpendCoverage, 'get' | 'set'>;
  saves?: Pick<SpendLedgerSaveQueue, 'holds'>;
  recordChanged(): void;
  sourcesChanged(files: string[]): void;
  withheld(file: string, reason: string): void;
}

const READ_RETRIES = 3;

export class ClaudeCostStateQueue {
  private pending: string[] | null = null;
  private readonly owners = new Map<
    string,
    { owner: SessionSpendSource; length: number; files: ReadonlySet<string> }
  >();
  // Owners that a reconciliation left out, with the identity of their records. Each owner above them stays out too.
  // A file that differs from its record stays out until a record changes, because the history limit can skip its source.
  // A read that threw can pass, so each later indexing pass tries it again, up to the retry limit.
  private readonly unreadable = new Map<string, { identity: string; failures: number; waiting: boolean }>();

  // The host calls this at each indexing pass.
  reset(): void {
    this.pending = null;
    for (const held of this.unreadable.values()) held.waiting = false;
  }

  advance(
    files: SpendFileIndex[],
    sources: readonly SessionSpendSource[],
    effects: ClaudeCostStateQueueEffects,
  ): boolean {
    const dependencyIndex = new ClaudeCostStateDependencyIndex(sources, files);
    const owners = this.owners;
    const leftOut = (file: string) => {
      const held = this.unreadable.get(file);
      if (held === undefined) return false;
      const owner = dependencyIndex.owners.get(file);
      const dependencies = owner && dependencyIndex.dependencies(owner);
      return (
        !!dependencies &&
        (held.waiting || held.failures > READ_RETRIES) &&
        held.identity === costStateIdentity(dependencies.map(costStateDependency))
      );
    };
    const offer = (owner: SessionSpendSource, queue: string[]) => {
      const key = normalizeSpendFile(owner.file);
      const at = dependencyIndex.firstRecordIndex(key);
      const record = files[at];
      const capture = (record?.parserState as ClaudeUsageReducerState | undefined)?.costState;
      if (!record || !capture?.snapshots.length) return;
      const dependencies = dependencyIndex.dependencies(owner);
      if (!owners.has(key))
        owners.set(key, {
          owner,
          length: dependencies?.length ?? 0,
          files: new Set(dependencies?.map((file) => file.file)),
        });
      const identity = dependencies ? costStateIdentity(dependencies.map(costStateDependency)) : null;
      if (record.costStateSupplement?.identity !== identity && record.costStateSupplement) {
        if (dependencyIndex.keepsDeletedSupplement(record)) return;
        const { costStateSupplement: _supplement, ...baseline } = record;
        files[at] = baseline;
        const checked = effects.coverage?.get(record);
        if (checked !== undefined) effects.coverage?.set(baseline, checked);
        effects.recordChanged();
      }
      if (
        dependencies &&
        !dependencies.some((dependency) => leftOut(dependency.file)) &&
        (record.costStateSupplement?.identity !== identity || costStateNeedsReplacement(files[at])) &&
        !(record.costStateProgress?.identity === identity && record.costStateProgress.reason)
      )
        queue.push(key);
    };
    const sort = (queue: string[]) =>
      queue.sort((left, right) => (owners.get(left)?.length ?? 0) - (owners.get(right)?.length ?? 0));
    if (this.pending === null) {
      this.pending = [];
      owners.clear();
      for (const owner of sources.filter((source) => !source.dispatchedFrom && !source.dispatchedVia))
        offer(owner, this.pending);
      // Mark each ancestor before any replacement below it can publish. A ledger save then never holds the new
      // descendant beside an ancestor that still looks settled.
      const replaced = new Set<string>();
      for (const key of owners.keys()) {
        const record = files[dependencyIndex.firstRecordIndex(key)];
        if (record && costStateNeedsReplacement(record)) replaced.add(record.file);
      }
      if (replaced.size) {
        for (const [key, { owner }] of owners) {
          const at = dependencyIndex.firstRecordIndex(key);
          const record = files[at];
          const marked = record && restartedCostAncestor(record, replaced);
          if (marked === record) continue;
          files[at] = marked;
          const checked = effects.coverage?.get(record);
          if (checked !== undefined) effects.coverage?.set(marked, checked);
          effects.recordChanged();
          offer(owner, this.pending);
        }
        this.pending = sort([...new Set(this.pending)]);
      } else sort(this.pending);
      for (const key of this.unreadable.keys()) if (!owners.has(key)) this.unreadable.delete(key);
    }
    const key = this.pending.shift();
    if (!key) return false;
    const owner = dependencyIndex.owners.get(key);
    const at = dependencyIndex.firstRecordIndex(key);
    const record = files[at];
    const dependencies = owner && dependencyIndex.dependencies(owner);
    const capture = (record?.parserState as ClaudeUsageReducerState | undefined)?.costState;
    if (!dependencies || !capture) return this.pending.length > 0;
    // Copy progress before reconciliation changes it while the ledger save holds it.
    const progress =
      record.costStateProgress && effects.saves?.holds(record.costStateProgress)
        ? forkClaudeCostProgress(record.costStateProgress)
        : record.costStateProgress;
    const result = reconcileClaudeCostState(
      capture,
      dependencies,
      (state) =>
        createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
          childTranscript: true,
          retainAllRequests: true,
        }),
      progress,
    );
    if (result.invalidated) {
      // Keep the copy so the next slice resumes from it.
      if (progress !== record.costStateProgress) {
        files[at] = { ...record, costStateProgress: progress };
        const checked = effects.coverage?.get(record);
        if (checked !== undefined) effects.coverage?.set(files[at], checked);
      }
      const identity = costStateIdentity(dependencies.map(costStateDependency));
      const held = this.unreadable.get(key);
      const failures = result.failed ? (held?.identity === identity ? held.failures : 0) + 1 : Infinity;
      this.pending = null;
      effects.sourcesChanged(dependencies.map((dependency) => dependency.file));
      // The host can reset the queue while it takes the sources. This owner still waits for a later pass.
      this.unreadable.set(key, { identity, failures, waiting: true });
      return true;
    }
    files[at] = {
      ...record,
      costStateProgress: result.progress,
      ...(result.supplement ? { costStateSupplement: result.supplement } : {}),
    };
    const checked = effects.coverage?.get(record);
    if (checked !== undefined) effects.coverage?.set(files[at], checked);
    effects.recordChanged();
    if (result.progress.reason) effects.withheld(key, result.progress.reason);
    if (!result.complete) this.pending.unshift(key);
    else this.unreadable.delete(key);
    if (result.supplement) {
      // A finished supplement changes the identity of each owner that depends on it.
      const queue = this.pending;
      for (const [other, entry] of owners) if (other !== key && entry.files.has(key)) offer(entry.owner, queue);
      this.pending = sort([...new Set(queue)]);
    }
    return true;
  }
}
