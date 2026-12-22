// The CLI window suffix on a model id, such as `[1m]` on `opus[1m]` or on the
// `claude-opus-5-5[1m]` a model attachment records. A reply's API id never carries one.
export const WINDOW_SUFFIX = /\[[^\]]*\]$/;

const DATE_SUFFIX = /-(\d{4}-\d{2}-\d{2}|\d{8})$/;

// The inference profile prefix Bedrock puts before a Claude model id, as in
// `global.anthropic.claude-opus-5-5[1m]`.
const BEDROCK_PREFIX = /^(?:[a-z-]+\.)?anthropic\./;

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
