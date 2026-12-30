// Turn value formatting. Cross-module wording checks live in turnview.test.ts.

import { test } from 'vitest';
import assert from 'node:assert';
import {
  formatClock,
  formatDay,
  formatDuration,
  formatMegabytes,
  formatRelative,
  formatTokens,
  formatWhen,
  friendlyModel,
  modelLabels,
  shortModel,
  compactModel,
  modelSpeed,
  recordedModelSpeed,
  modelTierKey,
  modelPhrase,
  modelWithSpeed,
  speedName,
} from './turnformat.ts';
import { readingName } from './domain/model-catalog.ts';
import { MB, NOW } from './turnfixtures.ts';

test('durations and token counts read at a glance', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(43_000), '43s');
  assert.equal(formatDuration(94_000), '2m');
  assert.equal(formatDuration(4_933_000), '1h 22m');
  assert.equal(formatTokens(940), '940');
  assert.equal(formatTokens(236_000), '236k');
  assert.equal(formatTokens(1_500_000), '1.5M');
});

test('a count that rounds up past its unit is said in the unit above it', () => {
  // The boundary itself. A count just under a million rounds to a thousand thousands, and
  // a thousand of a unit is one of the unit above it.
  assert.equal(formatTokens(999_500), '1M');
  assert.equal(formatTokens(999_999), '1M');
  assert.equal(formatTokens(1_000_000), '1M');
  // Just below the boundary, where the thousand is still the right unit.
  assert.equal(formatTokens(999_499), '999k');
  // The same boundary one unit up.
  assert.equal(formatTokens(999_950_000), '1B');
  assert.equal(formatTokens(1_000_000_000), '1B');
  assert.equal(formatTokens(999_949_000), '999.9M');
  // No unit reads as a count of a thousand or more of itself, at any size the panel can
  // be handed.
  for (const n of [0, 1, 999, 1000, 999_499, 999_500, 1_000_000, 999_949_000, 999_950_000, 4_500_000_000]) {
    assert.doesNotMatch(formatTokens(n), /^\d{4,}(\.\d)?[kMB]$/, `${n} reads in the wrong unit`);
  }
});

test('formatRelative counts up through minutes, hours, days, weeks, months and years', () => {
  const now = new Date(2026, 7, 23, 20, 0).getTime();
  const secondsAgo = (s: number) => now - s * 1000;
  const day = 24 * 3600;
  assert.equal(formatRelative(secondsAgo(59), now), 'just now');
  assert.equal(formatRelative(secondsAgo(60), now), '1 min ago');
  assert.equal(formatRelative(secondsAgo(120), now), '2 mins ago');
  assert.equal(formatRelative(secondsAgo(59 * 60), now), '59 mins ago');
  assert.equal(formatRelative(secondsAgo(60 * 60), now), '1 hour ago');
  assert.equal(formatRelative(secondsAgo(23 * 3600), now), '23 hours ago');
  assert.equal(formatRelative(secondsAgo(24 * 3600), now), '1 day ago');
  assert.equal(formatRelative(secondsAgo(2 * day), now), '2 days ago');
  // Age units change at seven days, thirty-five days, and twelve thirty-day months.

  assert.equal(formatRelative(secondsAgo(6 * day), now), '6 days ago');
  assert.equal(formatRelative(secondsAgo(7 * day), now), '1 week ago');
  assert.equal(formatRelative(secondsAgo(13 * day), now), '1 week ago');
  assert.equal(formatRelative(secondsAgo(14 * day), now), '2 weeks ago');
  assert.equal(formatRelative(secondsAgo(34 * day), now), '4 weeks ago');
  assert.equal(formatRelative(secondsAgo(35 * day), now), '1 month ago');
  assert.equal(formatRelative(secondsAgo(359 * day), now), '11 months ago');
  assert.equal(formatRelative(secondsAgo(360 * day), now), '1 year ago');
  assert.equal(formatRelative(secondsAgo(400 * day), now), '1 year ago');
  assert.equal(formatRelative(secondsAgo(3650 * day), now), '10 years ago');
});

test('formatRelative treats a timestamp nudged into the future by clock skew as just now', () => {
  const now = new Date(2026, 7, 23, 20, 0).getTime();
  assert.equal(formatRelative(now + 5000, now), 'just now');
});

test('the model shows the part that tells two of them apart', () => {
  assert.equal(shortModel('claude-opus-5'), 'opus-5');
  assert.equal(shortModel('claude-haiku-4-5-20251001'), 'haiku-4-5');
  assert.equal(shortModel('global.anthropic.claude-opus-5-5'), 'global.anthropic.claude-opus-5-5');
  assert.equal(shortModel(null), null);
});

test('a compact model name reads the model list name for Claude and GPT IDs and keeps other IDs compact', () => {
  const labels = modelLabels([
    [{ value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol Listed' }],
    [
      { value: 'opus', resolvedModel: 'claude-opus-5-5', label: 'Opus 5.5' },
      { value: 'fable', resolvedModel: 'claude-fable-5-1', label: 'Fable Listed' },
    ],
  ]);
  for (const [model, listed, plain] of [
    ['gpt-6.1-sol', 'GPT-6.1-Sol Listed', 'GPT-6.1-Sol'],
    ['gpt-6.1-sol-2026-10-01', 'GPT-6.1-Sol Listed', 'GPT-6.1-Sol'],
    ['gpt-5.1-codex-max', 'GPT-5.1-Codex-Max', 'GPT-5.1-Codex-Max'],
    ['GPT-6.1-SOL-custom', 'GPT-6.1-SOL-custom', 'GPT-6.1-SOL-custom'],
    ['claude-opus-5-6', 'Opus 5.6', 'Opus 5.6'],
    ['claude-opus-5-6-20261221[1m]', 'Opus 5.6', 'Opus 5.6'],
    ['claude-sonnet-5-6', 'Sonnet 5.6', 'Sonnet 5.6'],
    ['claude-sonnet-5-6[1m]', 'Sonnet 5.6', 'Sonnet 5.6'],
    ['claude-opus-5-5', 'Opus 5.5', 'Opus 5.5'],
    ['claude-opus-5-5-20261001', 'Opus 5.5', 'Opus 5.5'],
    ['claude-opus-5-5[1m]', 'Opus 5.5', 'Opus 5.5'],
    ['claude-fable-5-1', 'Fable Listed', 'Fable 5.1'],
    ['claude-fable-5-1-20261001', 'Fable Listed', 'Fable 5.1'],
    ['claude-mythos-5-1', 'Mythos 5.1', 'Mythos 5.1'],
    ['claude-3-5-haiku-20241022', 'Haiku 3.5', 'Haiku 3.5'],
    ['claude-mystery-1', 'mystery-1', 'mystery-1'],
    ['claude-mystery-1-20261001', 'mystery-1', 'mystery-1'],
    ['opus', 'opus', 'opus'],
    ['codex-auto-review', 'codex-auto-review', 'codex-auto-review'],
    ['acme-deployment-7', 'acme-deployment-7', 'acme-deployment-7'],
  ] as const) {
    assert.equal(compactModel(model, labels), listed, model);
    assert.equal(compactModel(model), plain, model);
  }
  assert.equal(compactModel(null, labels), null);
});

test('a model reads its family and version, and an unknown model reads its recorded ID', () => {
  for (const [model, name] of [
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-opus-5-5-20261001', 'Opus 5.5'],
    ['claude-opus-5-5[1m]', 'Opus 5.5'],
    ['claude-sonnet-5', 'Sonnet 5'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['claude-3-5-haiku-20241022', 'Haiku 3.5'],
    ['claude-fable-5-1', 'Fable 5.1'],
    ['claude-mythos-5-1', 'Mythos 5.1'],
    ['gpt-6.3-astra', 'GPT-6.3-Astra'],
    ['gpt-6.2-sol', 'GPT-6.2-Sol'],
    ['gpt-6.2-astra', 'GPT-6.2-Astra'],
    ['gpt-6.1-sol', 'GPT-6.1-Sol'],
    ['gpt-6-astra', 'GPT-6-Astra'],
    ['gpt-5.1-codex-max', 'GPT-5.1-Codex-Max'],
    ['gpt-6', 'GPT-6'],
    ['codex-auto-review', 'codex-auto-review'],
    ['claude-mystery-1', 'claude-mystery-1'],
  ] as const) {
    assert.equal(friendlyModel(model), name, model);
  }
  assert.equal(friendlyModel(null), 'Model not recorded');
  assert.equal(friendlyModel(''), 'Model not recorded');
});

test('Bedrock model IDs use the same compact and reading names', () => {
  for (const [model, name] of [
    ['openai.gpt-6.3-astra', 'GPT-6.3-Astra'],
    ['us.openai.gpt-6.3-astra', 'GPT-6.3-Astra'],
    ['global.openai.gpt-6.3-astra', 'GPT-6.3-Astra'],
    ['openai.gpt-6.2-sol', 'GPT-6.2-Sol'],
    ['us.openai.gpt-6.2-astra', 'GPT-6.2-Astra'],
    ['global.openai.gpt-5.6-sol', 'GPT-5.6-Sol'],
    ['eu.openai.gpt-27.3-codex-max[1m]', 'GPT-27.3-Codex-Max'],
    ['global.anthropic.claude-opus-5-5', 'Opus 5.5'],
    ['anthropic.claude-3-5-haiku-20241022-v1:0', 'Haiku 3.5'],
    ['apac.anthropic.claude-sonnet-4-6-v1:0', 'Sonnet 4.6'],
    ['us-gov.anthropic.claude-opus-5-5[1m]', 'Opus 5.5'],
    ['us.anthropic.claude-opus-5-6[1m]', 'Opus 5.6'],
    ['global.anthropic.claude-sonnet-5-6', 'Sonnet 5.6'],
    ['in.anthropic.claude-sonnet-5-6', 'Sonnet 5.6'],
  ]) {
    assert.equal(compactModel(model), name, model);
    assert.equal(friendlyModel(model), name, model);
  }
  for (const model of [
    'openai.gpt-4o',
    'us.anthropic.claude-mystery-1-20261001-v1:0',
    'US.anthropic.claude-mystery-1-20261001',
    'amazon.gpt-6.2-sol',
    'openai.claude-opus-5-5',
    'anthropic.opus',
    'custom.openai.gpt-6.2-sol',
  ]) {
    assert.equal(compactModel(model), model);
    assert.equal(friendlyModel(model), model);
  }
});

test('Bedrock catalog labels match bare IDs and keep their source precedence', () => {
  const sol = 'openai.gpt-6.2-sol';
  const claude = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
  const labels = modelLabels([
    [
      { value: sol, label: 'gpt-6.2-sol' },
      { value: 'gpt-6.2-sol', label: sol },
      { value: sol, label: 'US.OPENAI.GPT-6.2-SOL' },
      { value: claude, label: claude },
      { value: claude, label: 'claude-haiku-4-5-20251001' },
      { value: claude + '[1m]', label: 'Haiku 4.5 (1M context)' },
      { value: 'default', resolvedModel: claude, label: 'Default (recommended)' },
      { value: sol, label: 'GPT-6.2-Sol' },
      { value: 'haiku', resolvedModel: claude, label: 'Catalog Haiku' },
    ],
    [{ value: 'gpt-6.2-sol', label: 'Saved Sol' }],
  ]);
  for (const [model, name] of [
    [sol, 'GPT-6.2-Sol'],
    ['gpt-6.2-sol', 'GPT-6.2-Sol'],
    [claude + '[1m]', 'Catalog Haiku'],
    ['claude-haiku-4-5', 'Catalog Haiku'],
  ]) {
    assert.equal(compactModel(model, labels), name, model);
    assert.equal(friendlyModel(model, labels), name, model);
  }
  assert.equal(compactModel('haiku', labels), 'haiku');

  const legacy = new Map([[claude, 'Saved Haiku']]);
  assert.equal(compactModel(claude, legacy), 'Saved Haiku');
  assert.equal(friendlyModel(claude, legacy), 'Saved Haiku');
});

test('Bedrock catalog model IDs match without regard to case', () => {
  const labels = modelLabels([
    [
      { value: 'gpt-6.2-sol', label: 'Catalog Sol' },
      { value: 'US.OPENAI.GPT-6.2-ASTRA', label: 'Catalog Astra' },
    ],
  ]);
  for (const [model, name] of [
    ['US.openai.gpt-6.2-sol', 'Catalog Sol'],
    ['openai.gpt-6.2-astra', 'Catalog Astra'],
  ]) {
    assert.equal(compactModel(model, labels), name, model);
    assert.equal(friendlyModel(model, labels), name, model);
  }
});

test('a bare Claude deployment ID supplies the label for its Bedrock model', () => {
  const model = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
  const labels = modelLabels([[{ value: 'claude-haiku-4-5-20251001-v1:0', label: 'Catalog Haiku' }]]);
  assert.equal(compactModel(model, labels), 'Catalog Haiku');
  assert.equal(friendlyModel(model, labels), 'Catalog Haiku');
});

test('a Bedrock catalog label that repeats the bare Claude deployment ID supplies no name', () => {
  const model = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
  const labels = modelLabels([[{ value: model, label: 'claude-haiku-4-5-20251001-v1:0' }]]);
  assert.equal(compactModel(model, labels), 'Haiku 4.5');
  assert.equal(friendlyModel(model, labels), 'Haiku 4.5');
});

// The display names come from the model lists Claude Code and Codex publish, which the prompt
// box's model picker also shows.
const CLAUDE_LIST = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', label: 'Default (recommended)' },
  { value: 'fable', resolvedModel: 'claude-fable-5-1', label: 'Fable 5.1' },
  { value: 'sonnet[1m]', resolvedModel: 'claude-sonnet-5-5[1m]', label: 'Sonnet 5.5 (1M context)' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5', label: 'haiku' },
];
const CODEX_LIST = [{ value: 'gpt-6.1-sol', resolvedModel: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' }];

test('a model reads the display name its CLI lists for it', () => {
  const labels = modelLabels([CLAUDE_LIST, CODEX_LIST]);
  for (const [model, name] of [
    ['claude-fable-5-1', 'Fable 5.1'],
    ['claude-fable-5-1-20261001', 'Fable 5.1'],
    ['claude-fable-5-1[1m]', 'Fable 5.1'],
    ['gpt-6.1-sol', 'GPT-6.1-Sol'],
    // The plain entry wins over the entry whose label names its window.
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ] as const) {
    assert.equal(friendlyModel(model, labels), name, model);
  }
});

test('a bare family name takes the version that the resolved ID names, and any other name stays as reported', () => {
  const bedrock = 'us.anthropic.claude-sonnet-5-6';
  for (const [label, resolvedModel, name] of [
    ['Sonnet', bedrock, 'Sonnet 5.6'],
    ['Opus', 'claude-opus-5-6', 'Opus 5.6'],
    [' opus ', 'claude-opus-5-6', 'Opus 5.6'],
    ['Haiku', 'us.anthropic.claude-haiku-4-5-20251001-v1:0', 'Haiku 4.5'],
    ['Opus (1M context)', 'claude-opus-4-6[1m]', 'Opus 4.6 (1M context)'],
    ['Opus', 'us.anthropic.claude-opus-4-6-v1[1m]', 'Opus 4.6 (1M context)'],
    ['Opus', 'claude-opus-4-6[wide]', 'Opus'],
    ['Sonnet', undefined, 'Sonnet'],
    ['Sonnet', 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc', 'Sonnet'],
    ['Sonnet', 'claude-opus-5-6', 'Sonnet'],
    ['Sonnet', 'Sonnet 5.6', 'Sonnet'],
    ['Sonnet (preview)', bedrock, 'Sonnet (preview)'],
    ['Default', 'us.anthropic.claude-opus-5-6', 'Default'],
    ['Team Sonnet', 'claude-sonnet-5-6', 'Team Sonnet'],
  ] as const) {
    const row = { value: 'claude-sonnet-5-5', resolvedModel, label };
    assert.equal(readingName([row], row), name, `${label} with ${resolvedModel}`);
  }
  // A copied row has a resolved model also when the row that it copies reports none.
  const unresolved = { value: bedrock, label: 'Sonnet' };
  const copy = { value: 'sonnet', resolvedModel: bedrock, label: 'Sonnet', aliasOf: bedrock };
  assert.equal(readingName([unresolved, copy], copy), 'Sonnet');
  // Two rows of one ID name one model, so the first does not keep the family name.
  const alias = { value: 'sonnet', resolvedModel: bedrock, label: 'Sonnet' };
  assert.equal(readingName([alias, { value: bedrock, label: 'Sonnet 5.6' }], alias), 'Sonnet 5.6');
});

test('the names of a model list complete a family name from its resolved model', () => {
  const id = 'us.anthropic.claude-sonnet-5-6';
  assert.deepEqual(
    [...modelLabels([[{ value: 'sonnet', resolvedModel: id, label: 'Sonnet' }]])],
    [
      ['sonnet', 'Sonnet 5.6'],
      ['claude-sonnet-5-6', 'Sonnet 5.6'],
      [id, 'Sonnet 5.6'],
    ],
  );
  const labels = modelLabels([[{ value: id, resolvedModel: id, label: 'Sonnet' }]]);
  for (const model of ['claude-sonnet-5-6', id]) assert.equal(friendlyModel(model, labels), 'Sonnet 5.6');
  // A value that names another version, or another family, does not take the version of the resolved model.
  for (const [value, name] of [
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['us.anthropic.claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-opus-5-5', 'Sonnet'],
  ]) {
    const moved = modelLabels([[{ value, resolvedModel: id, label: 'Sonnet' }]]);
    assert.deepEqual(
      [value, id].map((model) => friendlyModel(model, moved)),
      [name, 'Sonnet 5.6'],
    );
  }
});

test('a model no list names keeps its pattern name or its recorded ID', () => {
  const labels = modelLabels([CLAUDE_LIST, CODEX_LIST]);
  for (const [model, name] of [
    // A `default` entry names a choice, so its label never names the model it resolves to.
    ['claude-opus-5-5', 'Opus 5.5'],
    // An entry whose label repeats its value has no display name.
    ['claude-haiku-4-5', 'Haiku 4.5'],
    ['gpt-6-astra', 'GPT-6-Astra'],
    ['claude-mystery-1', 'claude-mystery-1'],
  ] as const) {
    assert.equal(friendlyModel(model, labels), name, model);
  }
  assert.equal(friendlyModel('claude-fable-5-1'), 'Fable 5.1');
  assert.equal(friendlyModel(null, labels), 'Model not recorded');
});

test('an earlier model list names a model before a later one', () => {
  const labels = modelLabels([CODEX_LIST, [{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol (saved)' }]]);
  assert.equal(friendlyModel('gpt-6.1-sol', labels), 'GPT-6.1-Sol');
});

// A window is a property of the entry. Its label can name the window, so it never names a model.
test('an entry with a context window names no model, in its value or its resolved model', () => {
  const labels = modelLabels([
    [{ value: 'sonnet[1m]', resolvedModel: 'claude-sonnet-5-5', label: 'Sonnet 5.5 (1M context)' }],
    [{ value: 'opus', resolvedModel: 'claude-opus-5-5[1m]', label: 'Opus 5.5 (1M context)' }],
  ]);
  assert.equal(friendlyModel('claude-sonnet-5-5', labels), 'Sonnet 5.5');
  assert.equal(friendlyModel('claude-opus-5-5', labels), 'Opus 5.5');
  assert.equal(friendlyModel('claude-sonnet-5-5[1m]', labels), 'Sonnet 5.5');
});

// The sources rank first, so a later list never names a model an earlier list names.
test('the first list with a plain entry names the model', () => {
  const live = [{ value: 'sonnet[1m]', resolvedModel: 'claude-sonnet-5-5[1m]', label: 'Sonnet 5.5 (1M context)' }];
  const saved = [{ value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', label: 'Sonnet 5.5 saved' }];
  const file = [{ value: 'claude-sonnet-5-5', label: 'Sonnet 5.5 file' }];
  assert.equal(friendlyModel('claude-sonnet-5-5', modelLabels([live, saved, file])), 'Sonnet 5.5 saved');
  assert.equal(friendlyModel('claude-sonnet-5-5', modelLabels([live, file])), 'Sonnet 5.5 file');
});

test('formatWhen names the day only when it is not today, and the year only when it differs', () => {
  const now = new Date(2026, 7, 24, 15, 0).getTime();
  assert.equal(formatWhen(new Date(2026, 7, 24, 14, 32).getTime(), now), '2:32 PM');
  assert.equal(formatWhen(new Date(2026, 7, 23, 14, 32).getTime(), now), 'Aug 23 2:32 PM');
  assert.equal(formatWhen(new Date(2025, 7, 23, 14, 32).getTime(), now), 'Aug 23 2025 2:32 PM');
});

test('the clock is 12-hour, and the day appears only when the turn is not from today', () => {
  assert.equal(formatClock(new Date(2026, 7, 23, 14, 32).getTime()), '2:32 PM');
  assert.equal(formatClock(new Date(2026, 7, 23, 9, 5).getTime()), '9:05 AM');
  assert.equal(formatClock(new Date(2026, 7, 23, 0, 7).getTime()), '12:07 AM');
  assert.equal(formatClock(new Date(2026, 7, 23, 12, 0).getTime()), '12:00 PM');
  assert.equal(formatDay(new Date(2026, 7, 23, 14, 32).getTime(), NOW), null);
  assert.equal(formatDay(new Date(2026, 6, 17, 9, 5).getTime(), NOW), 'Jul 17');
});

test('a byte count is said in the units the setting is written in', () => {
  assert.equal(formatMegabytes(4 * MB), '4 MB');
  assert.equal(formatMegabytes(24 * MB), '24 MB');
  // A half-megabyte value must retain its fractional size.

  assert.equal(formatMegabytes(MB / 2), '0.5 MB');
  assert.equal(formatMegabytes(1_500_000), '1.4 MB');
  // Nonzero byte counts must not display as zero.

  assert.equal(formatMegabytes(0), '0 MB');
  assert.equal(formatMegabytes(50 * 1024), '0.05 MB');
  for (const bytes of [1, 100, 1000, 20_000, 52_000, 53_000]) {
    assert.notEqual(formatMegabytes(bytes), '0 MB', `${bytes} bytes reads as nothing at all`);
  }
  // Convert sizes at or above 1024 MiB to gigabytes.

  assert.equal(formatMegabytes(1023 * MB), '1023 MB');
  assert.equal(formatMegabytes(1024 * MB), '1 GB');
  // Choose the unit after rounding so 1023.6 MiB displays as 1 GB.

  assert.equal(formatMegabytes(1023.6 * MB), '1 GB');
  assert.equal(formatMegabytes(1536 * MB), '1.5 GB');
  assert.equal(formatMegabytes(4096 * MB), '4 GB');
});

test('recorded speed remains separate from model names and unknown evidence', () => {
  const model = 'gpt-6.1-sol';
  const identity = (serviceTier: string | null, provider: string | null = 'openai') => ({
    model,
    provider,
    serviceTier,
  });
  assert.equal(modelSpeed(model, [identity('priority'), identity('fast')]), 'Fast');
  assert.equal(modelSpeed(model, [identity('default'), identity('priority')]), 'Mixed speeds');
  assert.equal(modelSpeed(model, [identity('priority'), identity(null)]), null);
  assert.equal(modelSpeed(model, undefined), null);
  assert.equal(recordedModelSpeed(model, [identity('default')]), 'Standard');
  assert.equal(recordedModelSpeed(model, undefined), null);
  assert.equal(
    modelSpeed(model, [identity('default'), { model: 'gpt-6-astra', provider: 'openai', serviceTier: 'priority' }]),
    null,
  );
  assert.equal(
    modelSpeed('future-model', [{ model: 'future-model', provider: 'openai', serviceTier: 'ultrafast' }]),
    'Ultrafast',
  );
  assert.equal(speedName('amazon-bedrock', 'priority'), null);
  assert.equal(speedName('amazon-bedrock-runtime', 'default'), 'Standard');
  assert.equal(modelTierKey(identity('fast')), modelTierKey(identity('priority')));
  assert.notEqual(modelTierKey(identity(null)), modelTierKey(identity('default')));
  assert.notEqual(modelTierKey(identity('priority')), modelTierKey(identity('priority', 'other')));
  assert.equal(modelWithSpeed(identity('priority'), new Map([[model, 'Catalog Sol']])), 'Catalog Sol Fast');
  const unrecorded = { ...identity('priority'), model: null };
  assert.equal(modelWithSpeed(unrecorded, undefined, true), 'model not recorded · Fast');
  assert.equal(modelPhrase(['Opus 5', 'high'], 'Fast'), 'Opus 5 high Fast');
  assert.equal(modelPhrase(['Opus 5', 'high'], 'Mixed speeds'), 'Opus 5 high · Mixed speeds');
});
