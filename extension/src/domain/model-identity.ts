// The CLI window suffix on a model id, such as `[1m]` on `opus[1m]` or on the
// `claude-opus-5-5[1m]` a model attachment records. A reply's API id never carries one.
export const WINDOW_SUFFIX = /\[[^\]]*\]$/;

const DATE_SUFFIX = /-(\d{4}-\d{2}-\d{2}|\d{8})$/;

// The inference profile prefix Bedrock puts before a Claude model id, as in
// `global.anthropic.claude-opus-5-5[1m]`.
const BEDROCK_PREFIX = /^(?:[a-z-]+\.)?anthropic\./;

// Whether a Claude value is a full model ID, and not a name such as `sonnet` that Claude Code resolves itself. An ARN is
// an ID, also when it holds no model name. Any other value without `claude-` counts as a name.
export function fullClaudeId(value: string): boolean {
  return /^arn:|claude-/i.test(value);
}

// Removes CLI window suffixes and snapshot dates before model comparison.
export function normalizeModelIdentity(id: string | null | undefined): string {
  return (id ?? '').toLowerCase().replace(WINDOW_SUFFIX, '').replace(DATE_SUFFIX, '').trim();
}

// The snapshot date an id ends in, digits only so a dashed Codex date and an eight-digit
// Claude date compare on the same footing. Null when the id names no dated snapshot, which
// leaves an alias like `opus` free to match any snapshot of the model it resolves to.
export function snapshotDateOf(id: string | null | undefined): string | null {
  const stripped = (id ?? '').toLowerCase().replace(WINDOW_SUFFIX, '').trim();
  const match = stripped.match(DATE_SUFFIX);
  return match ? match[1].replace(/-/g, '') : null;
}

// The window suffix an id ends in, lowercased, or '' for the model's ordinary window.
export function modelWindowOf(id: string | null | undefined): string {
  return (id ?? '').trim().toLowerCase().match(WINDOW_SUFFIX)?.[0] ?? '';
}

// Whether two ids name the same model, apart from its window and a Bedrock prefix. Two
// dated snapshots must name the same date. An undated id matches any snapshot.
export function sameModelIdentity(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = (a ?? '').trim().toLowerCase().replace(BEDROCK_PREFIX, '');
  const right = (b ?? '').trim().toLowerCase().replace(BEDROCK_PREFIX, '');
  const leftId = normalizeModelIdentity(left);
  if (!leftId || leftId !== normalizeModelIdentity(right)) {
    return false;
  }
  const leftDate = snapshotDateOf(left);
  const rightDate = snapshotDateOf(right);
  return leftDate === null || rightDate === null || leftDate === rightDate;
}

// A deployment suffix that sameModelIdentity keeps, such as Bedrock's `-v1:0` or Vertex's `@20250805`.
const BEDROCK_VERSION = '-v\\d+(?::\\d+)?';
const DEPLOYMENT_SUFFIX = new RegExp(`^(?:${BEDROCK_VERSION}|@[\\w-]+)$`);
const BEDROCK_VERSION_TAIL = new RegExp(`${BEDROCK_VERSION}$`);

// The part of a Bedrock ARN before the id that it holds.
const BEDROCK_ARN = /^arn:aws[a-z-]*:bedrock:[^/]*\//;

// The profile and the model that a Bedrock id names, from the id or from an ARN that holds it. The model has the form
// in which a Bedrock session records its requests. Null for any other id, and for an ARN that holds no model name.
export function bedrockModelOf(id: string): { profile: string; model: string } | null {
  const bare = id.toLowerCase().replace(WINDOW_SUFFIX, '').trim().replace(BEDROCK_ARN, '');
  const prefix = BEDROCK_PREFIX.exec(bare)?.[0];
  if (!prefix) return null;
  return {
    profile: prefix.slice(0, -'anthropic.'.length),
    model: normalizeModelIdentity(bare.slice(prefix.length).replace(BEDROCK_VERSION_TAIL, '')),
  };
}

// The profile prefixes of Claude 4.5 and later whose price Arc knows.
const BEDROCK_REGION = /^(global|us-gov|us|eu|jp|au|in)\.$/;

// The region of a profile that `bedrockModelOf` returned, without its dot. `unknown` for no profile and for any other
// prefix, such as the empty one of a bare `anthropic.` id.
export function bedrockRegionOf(profile: string | undefined): string {
  return BEDROCK_REGION.exec(profile ?? '')?.[1] ?? 'unknown';
}

// The identity under which cost-state counters and recorded requests compare.
export function costModelIdentity(id: string): string {
  return bedrockModelOf(id)?.model ?? normalizeModelIdentity(id);
}

// Whether `resolved` names the model `id` names with a deployment suffix after it.
export function namesDeploymentOf(resolved: string | null | undefined, id: string | null | undefined): boolean {
  const strip = (value: string | null | undefined) =>
    (value ?? '').trim().toLowerCase().replace(WINDOW_SUFFIX, '').replace(BEDROCK_PREFIX, '');
  const full = strip(resolved);
  const base = strip(id);
  return base !== '' && full.startsWith(base) && DEPLOYMENT_SUFFIX.test(full.slice(base.length));
}

export interface ModelTierIdentity {
  model: string | null;
  provider?: string | null;
  serviceTier?: string | null;
}

// Retain raw identities once, independently of billing bands and request counts.
export function distinctModelTierIdentities(parts: Iterable<ModelTierIdentity>): ModelTierIdentity[] {
  const held = new Map<string, ModelTierIdentity>();
  for (const { model, provider, serviceTier } of parts) {
    const identity = { model, provider: provider ?? null, serviceTier: serviceTier ?? null };
    const key = JSON.stringify([identity.model, identity.provider, identity.serviceTier]);
    if (!held.has(key)) held.set(key, identity);
  }
  return [...held.values()];
}

const MODEL_WORD = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export const BEDROCK_MODEL_PREFIX =
  /^(?:(?:[a-z]{2}|global|apac|us-gov)\.)?(?:anthropic\.(?=claude-)|openai\.(?=gpt-))/i;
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

// A name of one word, alone or before a parenthesis about the context window.
const BARE_NAME = /^\s*([a-z]+)\s*(\([^()]*\bcontext\b[^()]*\))?\s*$/i;

// The reported name with the version that the resolved ID gives, so `Sonnet` with `claude-sonnet-5-6` reads `Sonnet 5.6`.
// A window that only the ID names goes into the name, as in `Opus 4.6 (1M context)`. A name without a parenthesis stays as
// reported when that window has no size. Any other name stays as reported, and so does one whose ID names another family or
// no version.
export function completedName(label: string, resolvedModel: string | undefined): string {
  const bare = resolvedModel ? BARE_NAME.exec(label) : null;
  if (!bare || !resolvedModel) return label;
  const name = friendlyModel(resolvedModel);
  // An ID that already looks like a name comes back unchanged and gives no version.
  if (name === resolvedModel || !name.toLowerCase().startsWith(`${bare[1].toLowerCase()} `)) return label;
  const window = modelWindowOf(resolvedModel);
  if (bare[2] || !window) return bare[2] ? `${name} ${bare[2]}` : name;
  const size = /^\[(\d+[km])\]$/.exec(window)?.[1];
  return size ? `${name} (${size.toUpperCase()} context)` : label;
}
