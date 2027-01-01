import { readingName, windowedChoice, type ModelChoice } from '../domain/model-catalog';
import type { CodexAutoCompact } from '../domain/context-detail';
import {
  friendlyModel,
  fullClaudeId,
  modelWindowOf,
  namesDeploymentOf,
  sameModelIdentity,
  WINDOW_SUFFIX,
} from '../domain/model-identity';
export type { ModelChoice } from '../domain/model-catalog';
export { windowedChoice } from '../domain/model-catalog';

// The mark of a default model or effort in a menu or a setup summary.
export const DEFAULT_MARK = ' (default)';

export interface AppliedDefaults {
  status: 'loading' | 'ready' | 'unavailable';
  model: string | null;
  effort: string | null;
  effortStatus?: 'unavailable';
  reason: string;
  // Present only when the agent's settings reply qualifies as speed evidence.
  serviceTier?: ServiceTierEvidence;
  // Codex only. Present when its settings establish the auto-compact limit.
  autoCompact?: CodexAutoCompact;
}

// The speed an agent's own settings report for a session that names none. `absent` is no named speed.
// `known` with `default` is an explicit Standard. Other statuses establish no speed.
export type ServiceTierEvidence =
  | { status: 'absent' }
  | { status: 'known'; tier: 'default' | 'priority' | 'ultrafast' }
  | { status: 'malformed' | 'conflicting' | 'unsupported' };

export interface DefaultContext {
  revision?: number;
  base?: AppliedDefaults;
  models?: Readonly<Record<string, AppliedDefaults>>;
}

export const LOADING_DEFAULTS: AppliedDefaults = { status: 'loading', model: null, effort: null, reason: '' };
export function unavailableDefaults(reason: string): AppliedDefaults {
  return { status: 'unavailable', model: null, effort: null, reason };
}

export function modelIdentity(model: ModelChoice): string {
  return model.resolvedModel || model.value;
}

// Resolve a recorded or applied model id to one explicit catalog row. Empty and default rows name no concrete model.
// A row with a resolved model matches on model identity, so a Bedrock prefix or a snapshot date still finds it.
// A known window prefers the row with the same window, then accepts a row with that identity in any window.
// An unknown window accepts a row in any window only when one model answers, so a catalog that lists both windows stays unresolved.
// Several rows with one identity resolve to the first shown, which is the row modelPicks holds and the launcher lists.
// Several rows with different identities resolve only to the row whose value is the recorded id.
// Without an identity match, a `claude-` alias matches on identity before a short alias matches as a substring.
// The alias pass reads every explicit row, so a resolved model with a deployment suffix still answers to its alias.
export function recordedChoice(
  models: readonly ModelChoice[],
  recorded: string | null,
  windowKnown: boolean,
): ModelChoice | null {
  if (!recorded) {
    return null;
  }
  const id = recorded.trim().toLowerCase();
  const window = modelWindowOf(id);
  const windowOf = (m: ModelChoice) => modelWindowOf(m.resolvedModel || m.value);
  const explicit = models.filter(
    (m) => m.aliasOf === undefined && m.value !== '' && m.value.toLowerCase() !== 'default',
  );
  const one = (found: readonly ModelChoice[]): ModelChoice | null | undefined => {
    if (found.length <= 1) return found[0];
    const identity = modelIdentity(found[0]).toLowerCase();
    if (found.every((m) => modelIdentity(m).toLowerCase() === identity))
      return found.find((m) => !m.hidden) ?? found[0];
    return found.find((m) => m.value.toLowerCase() === id) ?? null;
  };
  const identified = explicit.filter((m) => m.resolvedModel && sameModelIdentity(m.resolvedModel, id));
  const sameWindow = windowKnown ? one(identified.filter((m) => windowOf(m) === window)) : undefined;
  if (sameWindow !== undefined) {
    return sameWindow;
  }
  const exact = one(explicit.filter((m) => m.value.toLowerCase() === id));
  if (exact !== undefined) {
    return exact;
  }
  const anyWindow = one(identified);
  if (anyWindow !== undefined) {
    return anyWindow;
  }
  // A row with a resolved model answers to a short alias only when that model adds a deployment suffix to the id.
  const bare = id.replace(WINDOW_SUFFIX, '');
  const aliased = explicit.map((m) => [m, m.value.toLowerCase().replace(WINDOW_SUFFIX, '').trim()] as const);
  const full = aliased.filter(([, alias]) => alias.startsWith('claude-') && sameModelIdentity(alias, bare));
  const short = aliased.filter(
    ([m, alias]) =>
      alias !== '' &&
      !alias.startsWith('claude-') &&
      bare.includes(alias) &&
      (!m.resolvedModel || namesDeploymentOf(m.resolvedModel, bare)),
  );
  const named = (full.length ? full : short).map(([m]) => m);
  const windowed = windowKnown ? named.filter((m) => windowOf(m) === window) : [];
  return one(windowed.length ? windowed : named) ?? null;
}

// Find the selected catalog value, its resolved model, then the value without an added window. Return null when none matches.
// A model id that the default row shares with a named row resolves to the named row, which names the model. A copied row
// answers for its own value alone.
export function chosenModel(models: readonly ModelChoice[], model: string | undefined): ModelChoice | null {
  const resolved = model ? models.filter((m) => m.aliasOf === undefined && m.resolvedModel === model) : [];
  return (
    models.find((m) => m.value === model) ??
    resolved.find((m) => m.value !== 'default') ??
    resolved[0] ??
    windowedChoice(models, model)
  );
}

// After ready readings, only the exact catalog value, the exact resolved model, or the value without its window matches.
// A dated or Bedrock spelling of a listed model counts as unlisted when none of those match.
export function unlistedClaudeId(models: readonly ModelChoice[], model: string): boolean {
  return fullClaudeId(model) && chosenModel(models, model) === null;
}

// The catalog row whose speeds answer a Fast request, for a running session and for one without a process. A dated model
// id finds its row, a deployed id only a row that names its deployment, and an empty id takes the default row.
export function fastModelChoice(models: readonly ModelChoice[], model: string): ModelChoice | null {
  return (
    chosenModel(models, model) ??
    recordedChoice(models, model, false) ??
    (model ? null : (models.find((item) => item.isDefault) ?? null))
  );
}

// Project the applied default onto a catalog row without changing any saved or wire value.
// The projection uses the recorded-model resolver, so a model reads the same label before and after its first turn.
export function defaultIdentity(models: readonly ModelChoice[], context: DefaultContext = {}): string | null {
  const applied = context.base?.status === 'ready' ? context.base.model : null;
  if (!applied || models.some((item) => modelIdentity(item) === applied)) return applied;
  const row = recordedChoice(models, applied, true);
  return row ? modelIdentity(row) : applied;
}

function exactChoice(models: readonly ModelChoice[], identity: string | null): ModelChoice | null {
  return (
    models.find((item) => item.value === identity) ?? models.find((item) => modelIdentity(item) === identity) ?? null
  );
}
export function resolvedChoice(
  models: readonly ModelChoice[],
  value: string,
  context: DefaultContext = {},
): ModelChoice | null {
  return exactChoice(models, value || defaultIdentity(models, context)) ?? windowedChoice(models, value);
}

// Whether a saved value names a model that no row of the agent's own list answers for. A copied row does not count.
export function unlistedModel(models: readonly ModelChoice[], value: string): boolean {
  return (
    value !== '' &&
    value !== 'default' &&
    !models.some((item) => item.aliasOf === undefined && (item.value === value || item.resolvedModel === value)) &&
    windowedChoice(models, value) === null
  );
}

// The list, with one hidden copy of a row for each saved name that the list lacks and that the agent resolved to exactly
// that row. The copy follows every listed row, so a lookup by model identity finds the listed row first. Without such a
// name, the answer is the same list.
export function withResolvedAliases(models: readonly ModelChoice[], context: DefaultContext): readonly ModelChoice[] {
  const copies: ModelChoice[] = [];
  for (const [value, reading] of Object.entries(context.models ?? {})) {
    if (reading.status !== 'ready' || !reading.model || !unlistedModel(models, value)) continue;
    const matches = models.filter(
      (item) => item.aliasOf === undefined && (item.value === reading.model || item.resolvedModel === reading.model),
    );
    const row = matches.find((item) => item.value !== 'default') ?? matches[0];
    if (row) copies.push({ ...row, value, resolvedModel: modelIdentity(row), hidden: true, aliasOf: row.value });
  }
  return copies.length ? [...models, ...copies] : models;
}

// The name of a model that only its ID names. A context window stays in the name.
function idName(id: string): string {
  const name = friendlyModel(id);
  const window = modelWindowOf(id);
  if (name === id || !window) return name;
  const size = /^\[(\d+)m\]$/i.exec(window)?.[1];
  return size ? `${name} with ${size}M context` : id;
}

export interface ModelPick extends ModelChoice {
  // The name that the row shows, without the default mark. `pickName` gives the name to read elsewhere.
  readingLabel: string;
  identity: string;
  // The row added for an applied default that the list lacks.
  unlisted?: boolean;
  aliases: string[];
  configuredDefault: boolean;
}
export function modelPicks(models: readonly ModelChoice[], context: DefaultContext = {}, live = false): ModelPick[] {
  const rows = new Map<string, ModelPick>();
  const defaultModel = defaultIdentity(models, context);
  // The rows whose name comes from their ID.
  const fromId = new Set<string>();
  for (const item of models) {
    const identity = modelIdentity(item);
    const held = rows.get(identity);
    if (held) {
      held.aliases.push(item.value);
      if (held.value === 'default' && item.value !== 'default' && item.aliasOf === undefined) {
        fromId.delete(identity);
        Object.assign(held, item, {
          readingLabel: item.label,
          label: `${item.label}${identity === defaultModel ? DEFAULT_MARK : ''}`,
        });
      }
      continue;
    }
    if (item.hidden || (item.value === 'default' && !item.resolvedModel)) continue;
    const label = item.value === 'default' ? idName(identity) : item.label;
    if (item.value === 'default') fromId.add(identity);
    rows.set(identity, {
      ...item,
      identity,
      aliases: [item.value],
      readingLabel: label,
      configuredDefault: identity === defaultModel,
      label: `${label}${identity === defaultModel ? DEFAULT_MARK : ''}`,
    });
  }
  if (defaultModel && !rows.has(defaultModel) && !live) {
    const known = models.find((item) => modelIdentity(item) === defaultModel);
    const label = known?.label ?? idName(defaultModel);
    if (!known) fromId.add(defaultModel);
    rows.set(defaultModel, {
      value: defaultModel,
      resolvedModel: defaultModel,
      identity: defaultModel,
      aliases: known ? [known.value] : [],
      readingLabel: label,
      label: `${label}${DEFAULT_MARK}`,
      description: known?.description ?? '',
      efforts: known?.efforts ?? [],
      configuredDefault: true,
      unlisted: !known,
    });
  }
  // Two IDs can read as one name, as two Bedrock routes do. A row then keeps its whole ID.
  const picks = [...rows.values()];
  return picks.map((row) =>
    fromId.has(row.identity) && picks.some((other) => other !== row && other.readingLabel === row.readingLabel)
      ? { ...row, readingLabel: row.identity, label: `${row.identity}${row.configuredDefault ? DEFAULT_MARK : ''}` }
      : row,
  );
}

export function selectedModelPick(
  models: readonly ModelChoice[],
  value: string,
  context: DefaultContext = {},
  live = false,
): ModelPick | null {
  const choice = resolvedChoice(models, value, context);
  const identity = choice ? modelIdentity(choice) : value || defaultIdentity(models, context);
  return (
    modelPicks(models, context, live).find((item) => item.identity === identity || item.aliases.includes(value)) ?? null
  );
}

export function defaultsForModel(
  models: readonly ModelChoice[],
  model: string,
  context: DefaultContext = {},
): AppliedDefaults | undefined {
  if (!model) return context.base;
  // Per-model defaults resolve exactly, so a value with an added window reads no other row's default.
  const choice = exactChoice(models, model);
  const identity = choice ? modelIdentity(choice) : model;
  return (
    context.models?.[model] ??
    context.models?.[identity] ??
    (context.base?.model === identity ? context.base : undefined)
  );
}

export function effortPicks(models: readonly ModelChoice[], model: string, context: DefaultContext = {}) {
  const chosen = resolvedChoice(models, model, context) ?? selectedModelPick(models, model, context);
  const defaults = defaultsForModel(models, model, context);
  return (chosen?.efforts ?? []).map((item) => ({
    ...item,
    readingLabel: item.label,
    configuredDefault: defaults?.status === 'ready' && defaults.effort === item.value,
    label: `${item.label}${defaults?.status === 'ready' && defaults.effort === item.value ? DEFAULT_MARK : ''}`,
  }));
}

// The name of a picked row where the reader reads it.
export function pickName(models: readonly ModelChoice[], pick: ModelPick): string {
  return readingName(models, pick, pick.readingLabel);
}

// The name of a saved value that no Model menu row answers for.
function rowlessName(model: string, context: DefaultContext): string {
  return model ? idName(model) : context.base?.status === 'loading' ? 'Loading model' : 'Model not reported';
}

// The name of a saved value in the place where the reader picks, as its Model menu row shows it.
export function pickerLabel(models: readonly ModelChoice[], model: string, context: DefaultContext = {}): string {
  return selectedModelPick(models, model, context)?.readingLabel ?? rowlessName(model, context);
}

// The two names of a saved value. `picker` is the name of its Model menu row, and `reading` is the name elsewhere.
export function modelNames(
  models: readonly ModelChoice[],
  model: string,
  context: DefaultContext = {},
): { picker: string; reading: string } {
  const pick = selectedModelPick(models, model, context);
  if (pick) return { picker: pick.readingLabel, reading: pickName(models, pick) };
  const name = rowlessName(model, context);
  return { picker: name, reading: name };
}

export function modelLabel(models: readonly ModelChoice[], model: string, context: DefaultContext = {}): string {
  return modelNames(models, model, context).reading;
}
export function effortLabel(
  models: readonly ModelChoice[],
  model: string,
  effort: string,
  context: DefaultContext = {},
): string {
  const defaults = defaultsForModel(models, model, context);
  const value = effort || (defaults?.status === 'ready' ? defaults.effort : null);
  return (
    effortPicks(models, model, context).find((item) => item.value === value)?.readingLabel ??
    (effort ||
      (value
        ? value
        : defaults?.status === 'ready' && !defaults.effortStatus && defaults.effort === null
          ? 'No effort setting'
          : defaults?.status === 'loading'
            ? 'Loading effort'
            : 'Effort not reported'))
  );
}

export function modelAfterPick(
  models: readonly ModelChoice[],
  model: string,
  effort: string,
  value: string,
  context: DefaultContext = {},
) {
  const row = modelPicks(models, context).find((item) => item.value === value);
  if (!row) return null;
  if (selectedModelPick(models, model, context)?.identity === row.identity) return { model, effort };
  if (row.configuredDefault) return { model: '', effort: '' };
  return { model: row.value, effort: row.efforts.some((item) => item.value === effort) ? effort : '' };
}
export function effortAfterPick(
  models: readonly ModelChoice[],
  model: string,
  effort: string,
  value: string,
  context: DefaultContext = {},
) {
  const row = effortPicks(models, model, context).find((item) => item.value === value);
  if (!row) return null;
  const current = effort || defaultsForModel(models, model, context)?.effort;
  return current === row.value ? effort : row.configuredDefault ? '' : row.value;
}

// The version in a model's name, as `6.3` in `GPT-6.3-Astra`. A number that letters follow is a size or a part of the
// name, as in `gpt-oss-120b` and `GPT-4o`, so it is no version. Neither is a number that a hyphen or a space joins to a
// unit, as in `4-bit`.
const MODEL_VERSION =
  /\d+(?:\.\d+)*(?![\d.]*(?:\p{L}|[-\u2010\u2011 ](?:bits?|bytes?|tokens?|steps?|[kmgt]i?b?|b)(?![\p{L}\p{N}])))/iu;

function versionedName(label: string): { name: string; version: number[] } | null {
  const found = MODEL_VERSION.exec(label);
  if (!found) return null;
  const rest = `${label.slice(0, found.index)} ${label.slice(found.index + found[0].length)}`;
  return {
    name: rest
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim(),
    version: found[0].split('.').map(Number),
  };
}

function versionAfter(left: readonly number[], right: readonly number[]): boolean {
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const step = (left[at] ?? 0) - (right[at] ?? 0);
    if (step) return step > 0;
  }
  return false;
}

// The settings that the Model menu shows, which name its dialog and the hover of its button.
export function modelMenuSections(
  models: readonly unknown[],
  efforts: readonly unknown[],
  speeds: readonly unknown[],
): string {
  const names = [models.length && 'model', efforts.length && 'effort', speeds.length && 'speed'].filter(Boolean);
  const words = names.join(names.length > 2 ? ', ' : ' and ') || 'model';
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

// The newest version of each model, then the older ones. Both parts keep the agent's order. Two labels name one model
// when only their version differs. A label without a version is never older. Neither is the row whose own value is
// `default`, or the row added for an applied default that the list lacks.
export function newestFirst<T extends { readingLabel: string; value: string; unlisted?: boolean }>(
  rows: readonly T[],
): (T & { older: boolean })[] {
  const named = rows.map((row) => ({ row, model: versionedName(row.readingLabel) }));
  const marked = named.map(({ row, model }) => ({
    ...row,
    older:
      row.value !== 'default' &&
      !row.unlisted &&
      named.some(
        (other) => model && other.model?.name === model.name && versionAfter(other.model.version, model.version),
      ),
  }));
  return [...marked.filter((row) => !row.older), ...marked.filter((row) => row.older)];
}
