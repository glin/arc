// Formats durations, local times, token counts, byte counts, and model names.
// `turnview.ts` re-exports these helpers for existing callers.

export {
  formatCompactRelative,
  formatDuration,
  formatRelative,
  RELATIVE_STEPS,
  RELATIVE_UNDER_A_MINUTE,
} from './view/time.ts';
import { MIXED_SPEEDS } from './view/card-words.ts';
export type { RelativeStep } from './view/time.ts';
export { formatTokens } from './view/tokens.ts';
import { modelWindowOf, normalizeModelIdentity, WINDOW_SUFFIX } from './domain/model-identity.ts';
import type { ListedModel } from './domain/model-catalog.ts';
import { canonicalPriceTier, BEDROCK_PROVIDERS } from './pricing';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatClock(at: number): string {
  const d = new Date(at);
  const h = d.getHours();
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// The day, or null when the turn is from today and the clock alone is enough.
export function formatDay(at: number, now: number = Date.now()): string | null {
  const d = new Date(at);
  if (d.toDateString() === new Date(now).toDateString()) {
    return null;
  }
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

// Removes the Claude model prefix and trailing snapshot date. The CLI status line reads this form.
export function shortModel(model: string | null): string | null {
  if (!model) {
    return null;
  }
  return model.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

export type { ModelTierIdentity } from './domain/model-identity';
import type { ModelTierIdentity } from './domain/model-identity';

export function speedName(provider: string | null | undefined, tier: string | null | undefined): string | null {
  const canonical = canonicalPriceTier(provider, tier);
  if (
    (provider == null && canonical === 'standard') ||
    ((provider === 'openai' || BEDROCK_PROVIDERS.has(provider)) && canonical === 'default')
  )
    return 'Standard';
  if (provider === 'openai') {
    return (
      ({ priority: 'Fast', ultrafast: 'Ultrafast', flex: 'Flex', batch: 'Batch' } as Record<string, string>)[
        canonical ?? ''
      ] ?? null
    );
  }
  return provider == null && canonical === 'fast' ? 'Fast' : null;
}

// The displayed model's own requests. A request without a model leaves them unknown, which gives none.
export function modelRequests(
  model: string | null,
  parts: readonly ModelTierIdentity[] | undefined,
): readonly ModelTierIdentity[] {
  if (!model || !parts) return [];
  const own = normalizeModelIdentity(model);
  const identities = parts.map((part) => normalizeModelIdentity(part.model));
  return identities.every(Boolean) ? parts.filter((_, index) => identities[index] === own) : [];
}

export { MIXED_SPEEDS };

// Only the displayed model's own requests establish its recorded speed.
export function recordedModelSpeed(
  model: string | null,
  parts: readonly ModelTierIdentity[] | undefined,
): string | null {
  const held = modelRequests(model, parts);
  if (!held.length) return null;
  const speeds = held.map((part) => speedName(part.provider, part.serviceTier));
  if (speeds.some((speed) => speed === null)) return null;
  const distinct = new Set(speeds);
  if (distinct.size > 1) return MIXED_SPEEDS;
  return speeds[0];
}

// Compact labels omit a known Standard setting while keeping it distinct in retained evidence.
export function modelSpeed(model: string | null, parts: readonly ModelTierIdentity[] | undefined): string | null {
  const speed = recordedModelSpeed(model, parts);
  return speed === 'Standard' ? null : speed;
}

export function modelTierKey(part: ModelTierIdentity): string {
  return JSON.stringify([part.model, part.provider ?? null, canonicalPriceTier(part.provider, part.serviceTier)]);
}

export function modelWithSpeed(part: ModelTierIdentity, labels?: ModelLabels, short = false): string {
  const model = short ? (compactModel(part.model, labels) ?? 'model not recorded') : friendlyModel(part.model, labels);
  const speed = speedName(part.provider, part.serviceTier);
  return speed && speed !== 'Standard' ? `${model}${part.model ? ' ' : ' · '}${speed}` : model;
}

// `Mixed speeds` is a phrase of its own, so a middle dot sets it off from the model and effort.
export function modelPhrase(identity: readonly (string | null | undefined)[], speed: string | null): string {
  const named = identity.filter(Boolean).join(' ');
  return [named, speed].filter(Boolean).join(speed === MIXED_SPEEDS ? ' · ' : ' ');
}

const MODEL_WORD = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const BEDROCK_MODEL_PREFIX = /^(?:(?:[a-z]{2}|global|apac|us-gov)\.)?(?:anthropic\.(?=claude-)|openai\.(?=gpt-))/i;
const CLAUDE_DEPLOYMENT_SUFFIX = /-v\d+(?::\d+)?(?=\[[^\]]*\]$|$)/i;

function displayModelBase(model: string): string {
  const base = model.replace(BEDROCK_MODEL_PREFIX, '');
  return /^claude-/i.test(base) ? base.replace(CLAUDE_DEPLOYMENT_SUFFIX, '') : base;
}

// Catalog lookup and export capture use the same display key for bare and Bedrock IDs.
export function modelDisplayKey(model: string): string {
  return normalizeModelIdentity(displayModelBase(model.trim()));
}

// The key of a model's own label: its full ID, with the routing prefix kept. The window, the snapshot date
// and a Claude deployment suffix do not change it. Catalog lookup and export capture share this key.
export function modelFullKey(model: string): string {
  const id = model.trim();
  return normalizeModelIdentity(
    /^claude-/i.test(id.replace(BEDROCK_MODEL_PREFIX, '')) ? id.replace(CLAUDE_DEPLOYMENT_SUFFIX, '') : id,
  );
}

// Display names keyed by modelDisplayKey. A Bedrock ID, with or without a routing prefix, also keeps
// its label under its full ID from modelFullKey.
export type ModelLabels = ReadonlyMap<string, string>;

// Display names from the model lists the CLIs publish, earlier lists first. Each entry names its
// `value` and its `resolvedModel`. A `default` entry
// names a choice, not a model. An entry whose label repeats its ID has no display name. An entry
// whose value or resolved model carries a context window suffix can name the window in its label.
// None of the three names anything. A Bedrock ID, with or without a routing prefix, keeps its label under
// its full ID, and under the shared name. The first label for each key wins.
export function modelLabels(lists: readonly (readonly ListedModel[])[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const list of lists) {
    for (const entry of list) {
      const label = entry.label.trim();
      const ids = [entry.value, entry.resolvedModel].filter((id): id is string => !!id?.trim());
      const qualifiedLabel = BEDROCK_MODEL_PREFIX.test(label);
      const labelKey = qualifiedLabel || label === label.toLowerCase() ? modelDisplayKey(label) : null;
      if (
        !label ||
        entry.value.trim().toLowerCase() === 'default' ||
        ids.some(
          (id) =>
            id === label ||
            (modelDisplayKey(id) === labelKey && (qualifiedLabel || BEDROCK_MODEL_PREFIX.test(id.trim()))),
        ) ||
        ids.some((id) => modelWindowOf(id) !== '')
      ) {
        continue;
      }
      for (const id of ids) {
        const key = modelDisplayKey(id);
        if (key && !labels.has(key)) labels.set(key, label);
        // A Bedrock ID also keeps its label under its full ID, so each profile keeps its own label.
        const profile = BEDROCK_MODEL_PREFIX.test(id.trim()) ? modelFullKey(id) : '';
        if (profile && !labels.has(profile)) labels.set(profile, label);
      }
    }
  }
  return labels;
}

// Whether two label maps hold the same names.
export function sameModelLabels(left: ModelLabels, right: ModelLabels): boolean {
  return left.size === right.size && [...left].every(([key, label]) => right.get(key) === label);
}

// A context suffix such as `[1m]` and a snapshot date name the same model.
const bareModel = (model: string): string =>
  model
    .replace(WINDOW_SUFFIX, '')
    .replace(/-\d{8}$/, '')
    .replace(/-\d{4}-\d{2}-\d{2}$/, '');

// The spelling the Codex model list uses for an OpenAI GPT ID without a display name, so
// `gpt-6.1-sol` reads `GPT-6.1-Sol`. Null for any other ID.
function gptModelName(model: string): string | null {
  const gpt = /^gpt-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/.exec(model);
  if (!gpt) return null;
  return [`GPT-${gpt[1]}`, ...gpt[2].split('-').filter(Boolean).map(MODEL_WORD)].join('-');
}

// A model's compact name, for turn headers, child rows and the prompt box. An ID that starts with
// `claude-` reads its reading name, as `Opus 5.5`, or its `shortModel` form when nothing names it.
// GPT and qualified Bedrock IDs use their reading names. Other IDs use shortModel, so a bare
// alias such as opus stays as recorded.
export function compactModel(model: string | null | undefined, labels?: ModelLabels): string | null {
  if (!model) {
    return null;
  }
  if (model.startsWith('claude-')) {
    const name = friendlyModel(model, labels);
    return name === model ? shortModel(model) : name;
  }
  if (/^gpt-/i.test(model) || BEDROCK_MODEL_PREFIX.test(model)) {
    return friendlyModel(model, labels);
  }
  return shortModel(model);
}

// A model's reading name. The display name a CLI's model list gives it comes first. Otherwise
// `claude-opus-5-5-20261001` reads `Opus 5.5` and `gpt-6.1-sol` reads `GPT-6.1-Sol`. Any other
// model reads its recorded ID, and a missing model reads `Model not recorded`.
export function friendlyModel(model: string | null | undefined, labels?: ModelLabels): string {
  if (!model) {
    return 'Model not recorded';
  }
  // The full ID comes before the shared name. An older export can hold the qualified ID, with its deployment
  // suffix, as its key.
  const listed =
    labels?.get(modelFullKey(model)) ??
    labels?.get(normalizeModelIdentity(model)) ??
    labels?.get(modelDisplayKey(model));
  if (listed) {
    return listed;
  }
  const bare = bareModel(BEDROCK_MODEL_PREFIX.test(model) ? displayModelBase(model) : model);
  // Newer Claude IDs put the family first, as `claude-opus-5-5`. Older ones put it last, as `claude-3-5-haiku`.
  const named = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?$/.exec(bare);
  const versioned = /^claude-(\d+)(?:-(\d+))?-(opus|sonnet|haiku|fable|mythos)$/.exec(bare);
  if (named || versioned) {
    const [family, major, minor] = named
      ? [named[1], named[2], named[3]]
      : [versioned![3], versioned![1], versioned![2]];
    return `${MODEL_WORD(family)} ${major}${minor ? `.${minor}` : ''}`;
  }
  return gptModelName(bare) ?? model;
}

// Formats binary megabytes with one decimal below 10 MB and whole numbers above it.
// Rounded values at or above 1024 MB use gigabytes, so 1023.6 MB displays as `1 GB`.
export function formatMegabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) {
    const whole = Math.round(mb);
    if (whole >= 1024) {
      return `${Number((whole / 1024).toFixed(1))} GB`;
    }
    return `${whole} MB`;
  }
  const tenths = Math.round(mb * 10) / 10;
  // Keep a positive byte count visible when rounding to tenths would produce zero.
  if (tenths === 0 && bytes > 0) {
    return `${Number(mb.toPrecision(1))} MB`;
  }
  return `${tenths} MB`;
}

// When a session was last active, for the picker. A clock alone reads as today, so
// anything older names its day, and anything from another year names that too.
export function formatWhen(at: number, now: number = Date.now()): string {
  const day = formatDay(at, now);
  if (!day) {
    return formatClock(at);
  }
  const year = new Date(at).getFullYear();
  const suffix = year === new Date(now).getFullYear() ? '' : ` ${year}`;
  return `${day}${suffix} ${formatClock(at)}`;
}
