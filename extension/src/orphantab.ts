export const ORPHAN_TAB_GRACE_MS = 5_000;
export const MAX_ORPHAN_TAB_REPAIRS = 3;

export interface ArcTab<T> {
  tab: T;
  input: object;
  column: number;
  visible: boolean;
  activeGroup: boolean;
}

export interface OrphanTabCheck<T> {
  target: ArcTab<T>;
  dueAt: number;
}

type Decision<T> = { action: 'nothing' } | { action: 'wait' | 'replace'; check: OrphanTabCheck<T> };

export function findArcTab<T>(tabs: readonly ArcTab<T>[], target: ArcTab<T>): ArcTab<T> | undefined {
  return tabs.find(
    ({ tab, input, column }) => column === target.column && (tab === target.tab || input === target.input),
  );
}

export function decideOrphanTab<T>({
  tabs,
  heldPanel,
  serializerPending = false,
  repairs,
  now,
  waiting,
}: {
  tabs: readonly ArcTab<T>[];
  heldPanel: boolean;
  serializerPending?: boolean;
  repairs: number;
  now: number;
  waiting?: OrphanTabCheck<T>;
}): Decision<T> {
  if (heldPanel || serializerPending || repairs >= MAX_ORPHAN_TAB_REPAIRS) return { action: 'nothing' };
  const eligible = tabs.filter(({ visible }) => visible);
  const target = waiting
    ? findArcTab(eligible, waiting.target)
    : (eligible.find((tab) => tab.activeGroup) ?? eligible[0]);
  if (!target) return { action: 'nothing' };
  const dueAt = waiting?.dueAt ?? now + ORPHAN_TAB_GRACE_MS;
  return { action: now < dueAt ? 'wait' : 'replace', check: { target, dueAt } };
}
