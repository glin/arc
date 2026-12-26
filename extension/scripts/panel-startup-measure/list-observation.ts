import { railBuckets, type RailBucketCard } from '../../src/view/rail.ts';

export interface ListRow extends Omit<RailBucketCard, 'current'> {
  id: string;
  name?: string;
  label?: string;
  newestTurnAt?: number | null;
  status: string | null;
  runByAgent?: boolean | null;
}

export function startupListCounts(
  first: ListRow[],
  complete: ListRow[] | undefined,
  now: number,
): Record<string, number> {
  const name = (row: ListRow) => row.name ?? row.label;
  const placeholder = (row: ListRow) => name(row) === `Session ${row.id.slice(0, 8)}`;
  const counts = {
    firstListPlaceholders: first.filter(placeholder).length,
    firstListWithoutNewestTurnTime: first.filter((row) => row.newestTurnAt == null).length,
    firstListUnknownRunClassifications: first.filter((row) => row.runByAgent == null).length,
  };
  if (!complete) return counts;

  const groups = (rows: ListRow[]) =>
    new Map(
      railBuckets(
        rows.map((row) => ({ ...row, current: false })),
        now,
      ).buckets.flatMap((bucket) => bucket.cards.map((row) => [row.id, bucket.id] as const)),
    );
  const firstGroups = groups(first);
  const completeGroups = groups(complete);
  const completeById = new Map(complete.map((row) => [row.id, row]));
  const changes = {
    staleNames: 0,
    changedActivityTimes: 0,
    changedStatuses: 0,
    movedTimeGroupRows: 0,
    placeholdersGainingNames: 0,
  };
  for (const before of first) {
    const after = completeById.get(before.id);
    if (!after) continue;
    if (placeholder(before) && !placeholder(after)) changes.placeholdersGainingNames++;
    if (!placeholder(before) && name(before) !== name(after)) changes.staleNames++;
    if (before.at !== after.at) changes.changedActivityTimes++;
    if (before.status !== after.status) changes.changedStatuses++;
    if (firstGroups.get(before.id) !== completeGroups.get(before.id)) changes.movedTimeGroupRows++;
  }
  return { ...counts, ...changes };
}
