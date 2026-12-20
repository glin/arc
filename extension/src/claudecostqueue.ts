import {
  costStateDependency,
  costStateIdentity,
  forkClaudeCostProgress,
  reconcileClaudeCostState,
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

export class ClaudeCostStateQueue {
  private pending: string[] | null = null;
  private readonly owners = new Map<
    string,
    { owner: SessionSpendSource; length: number; files: ReadonlySet<string> }
  >();

  reset(): void {
    this.pending = null;
  }

  advance(
    files: SpendFileIndex[],
    sources: readonly SessionSpendSource[],
    effects: ClaudeCostStateQueueEffects,
  ): boolean {
    const dependencyIndex = new ClaudeCostStateDependencyIndex(sources, files);
    const owners = this.owners;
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
        const { costStateSupplement: _supplement, ...baseline } = record;
        files[at] = baseline;
        const checked = effects.coverage?.get(record);
        if (checked !== undefined) effects.coverage?.set(baseline, checked);
        effects.recordChanged();
      }
      if (
        dependencies &&
        record.costStateSupplement?.identity !== identity &&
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
      sort(this.pending);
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
      this.reset();
      effects.sourcesChanged(dependencies.map((dependency) => dependency.file));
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
    if (result.supplement) {
      // A finished supplement changes the identity of each owner that depends on it.
      const queue = this.pending;
      for (const [other, entry] of owners) if (other !== key && entry.files.has(key)) offer(entry.owner, queue);
      this.pending = sort([...new Set(queue)]);
    }
    return true;
  }
}
