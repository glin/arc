import { completedName, WINDOW_SUFFIX } from './model-identity';

export interface EffortChoice {
  value: string;
  label: string;
  description: string;
}

// One model the reader can pick, as the agent describes itself. `value` is what goes back
// on the wire. `resolvedModel` is the exact model identity when the agent supplies one, so
// pricing never has to infer a generation from `label` or `description`. `efforts` is empty
// for a model that takes no effort setting, which is how the panel knows to offer none.
export interface ModelChoice {
  value: string;
  resolvedModel?: string;
  hidden?: boolean;
  // Present only on the hidden copy of a row that `withResolvedAliases` adds. It holds the value of the copied row. A copy
  // answers for its own value alone.
  aliasOf?: string;
  isDefault?: boolean;
  defaultReasoningEffort?: string;
  label: string;
  description: string;
  efforts: EffortChoice[];
  // Canonical optional speeds the agent offers for this model. Missing means the agent did not say. Empty means none.
  serviceTiers?: readonly string[];
  // Whether Claude reports fast mode support for this model. Missing means unknown, as in a saved list without the answer.
  fastMode?: boolean;
}

// One entry of a model list that a CLI publishes: the value it takes, the model it resolves to,
// and its display name.
export type ListedModel = Pick<ModelChoice, 'value' | 'resolvedModel' | 'label'>;

// The name of a listed model where the reader reads it. A picker row shows its reported `label` instead. When a row of
// another ID and another reported name would read the same, this row keeps its reported name. A copied row reads as the row
// it copies. `label` is the reported name of a row whose own label holds more, such as a default mark. `ran` is the ID that
// gives the version in place of the row's own.
export function readingName(
  models: readonly (ListedModel & { aliasOf?: string })[],
  row: ListedModel & { aliasOf?: string },
  label: string = row.label,
  ran?: string,
): string {
  const source = row.aliasOf === undefined ? row : (models.find((item) => item.value === row.aliasOf) ?? row);
  const name = completedName(label, ran ?? source.resolvedModel);
  return name !== label &&
    models.some(
      (item) =>
        item.label !== label &&
        (item.resolvedModel || item.value) !== source.resolvedModel &&
        completedName(item.label, item.resolvedModel) === name,
    )
    ? label
    : name;
}

// A saved or inherited value can add a window to a listed value, as `opus[1m]` adds one to `opus`.
// It matches the one row whose value is the same without its window. A copied row answers for no other window.
export function windowedChoice<T extends { value: string; aliasOf?: string }>(
  models: readonly T[],
  value: string | undefined,
): T | null {
  const bare = (value ?? '').toLowerCase().replace(WINDOW_SUFFIX, '').trim();
  if (bare === '' || bare === 'default') return null;
  const found = models.filter(
    (item) => item.aliasOf === undefined && item.value.toLowerCase().replace(WINDOW_SUFFIX, '').trim() === bare,
  );
  return found.length === 1 ? found[0] : null;
}
