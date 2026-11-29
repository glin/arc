import { test, vi } from 'vitest';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tempDir } from './temproot';
import {
  CLAUDE_PROFILE_BYTES,
  CLAUDE_TIER_GATE_MS,
  ClaudeProfileReader,
  gateUsageOnClaudeTier,
  NODE_PROFILE_FILES,
  type ClaudeProfileFiles,
} from './claudeprofile.ts';

const ULTRA = 'default_claude_max_20x';

function profile(organization: string | null, user: string | null = null): string {
  return JSON.stringify({
    oauthAccount: { organizationType: 'claude_max', organizationRateLimitTier: organization, userRateLimitTier: user },
  });
}

// Maps each simulated profile path onto a file this test owns. Every other path the reader reaches is recorded.
function mappedFiles(map: Record<string, string>) {
  const unmapped: string[] = [];
  const reads: string[] = [];
  const owned = (file: string) => {
    if (!(file in map)) {
      unmapped.push(file);
      throw Object.assign(new Error(`unmapped ${file}`), { code: 'ENOENT' });
    }
    return map[file];
  };
  const files: ClaudeProfileFiles = {
    stat: async (file) => NODE_PROFILE_FILES.stat(owned(file)),
    read: async (file, limit) => {
      reads.push(file);
      return NODE_PROFILE_FILES.read(owned(file), limit);
    },
  };
  return { files, unmapped, reads };
}

function ownedProfile(text: string): string {
  const file = path.join(tempDir('claude-profile-'), '.claude.json');
  fs.writeFileSync(file, text);
  return file;
}

type Case = {
  platform: NodeJS.Platform;
  home: string;
  inherited: Record<string, string>;
  // A null path means the reader reaches no file and reads no tier.
  expected: string | null;
};

const CASES: Case[] = [
  { platform: 'win32', home: 'C:\\Users\\Ada', inherited: {}, expected: 'C:\\Users\\Ada\\.claude.json' },
  {
    platform: 'win32',
    home: 'C:\\Users\\Ada',
    inherited: { Claude_Config_Dir: 'D:\\Claude Home' },
    expected: 'D:\\Claude Home\\.claude.json',
  },
  {
    platform: 'win32',
    home: 'C:\\Users\\Ada',
    inherited: { CLAUDE_CONFIG_DIR: '' },
    expected: 'C:\\Users\\Ada\\.claude.json',
  },
  { platform: 'win32', home: 'C:\\Users\\Ada', inherited: { claude_config_dir: 'Claude Home' }, expected: null },
  { platform: 'win32', home: 'C:\\Users\\Ada', inherited: { CLAUDE_CONFIG_DIR: 'D:Claude' }, expected: null },
  { platform: 'win32', home: 'C:\\Users\\Ada', inherited: { CLAUDE_CONFIG_DIR: '\\Claude' }, expected: null },
  { platform: 'win32', home: 'C:\\Users\\Ada', inherited: { CLAUDE_CONFIG_DIR: '/Claude' }, expected: null },
  { platform: 'win32', home: 'C:\\Users\\Ada', inherited: { CLAUDE_CONFIG_DIR: 'C:Claude' }, expected: null },
  {
    platform: 'win32',
    home: 'C:\\Users\\Ada',
    inherited: { CLAUDE_CONFIG_DIR: 'c:/Claude Home' },
    expected: 'c:\\Claude Home\\.claude.json',
  },
  {
    platform: 'win32',
    home: 'C:\\Users\\Ada',
    inherited: { CLAUDE_CONFIG_DIR: '\\\\Server\\Share\\Claude' },
    expected: '\\\\Server\\Share\\Claude\\.claude.json',
  },
  {
    platform: 'win32',
    home: 'C:\\Users\\Ada',
    inherited: { CLAUDE_CONFIG_DIR: '//Server/Share/Claude' },
    expected: '\\\\Server\\Share\\Claude\\.claude.json',
  },
  {
    platform: 'win32',
    home: 'C:\\Users\\Ada',
    inherited: { CLAUDE_CONFIG_DIR: '\\\\?\\C:\\x' },
    expected: '\\\\?\\C:\\x\\.claude.json',
  },
  { platform: 'darwin', home: '/Users/Ada', inherited: {}, expected: '/Users/Ada/.claude.json' },
  {
    platform: 'darwin',
    home: '/Users/Ada',
    inherited: { Claude_Config_Dir: '/Volumes/Claude' },
    expected: '/Users/Ada/.claude.json',
  },
  {
    platform: 'darwin',
    home: '/Users/Ada',
    inherited: { CLAUDE_CONFIG_DIR: '/Volumes/Claude' },
    expected: '/Volumes/Claude/.claude.json',
  },
  { platform: 'darwin', home: '/Users/Ada', inherited: { CLAUDE_CONFIG_DIR: 'Claude' }, expected: null },
  {
    platform: 'linux',
    home: '/home/Ada',
    inherited: { CLAUDE_CONFIG_DIR: '/srv/Claude' },
    expected: '/srv/Claude/.claude.json',
  },
  { platform: 'linux', home: '/home/Ada', inherited: { CLAUDE_CONFIG_DIR: '' }, expected: '/home/Ada/.claude.json' },
  { platform: 'linux', home: '/home/Ada', inherited: { CLAUDE_CONFIG_DIR: './claude' }, expected: null },
];

test('the profile path follows the inherited configuration folder on each platform', async () => {
  const fixture = ownedProfile(profile(ULTRA));
  for (const { platform, home, inherited, expected } of CASES) {
    const mapped = mappedFiles(expected ? { [expected]: fixture } : {});
    const reader = new ClaudeProfileReader({ platform, home, files: mapped.files });
    const scenario = `${platform} ${JSON.stringify(inherited)}`;
    assert.equal(await reader.read(inherited), expected ? ULTRA : '', scenario);
    assert.deepEqual(mapped.unmapped, [], `${scenario} reached a path outside the fixture`);
  }
});

test('the user tier wins over the organization tier, and an absent or empty tier reads as none', async () => {
  const cases: Array<[string, string]> = [
    [profile(ULTRA, 'default_claude_user'), 'default_claude_user'],
    [profile(ULTRA, ''), ULTRA],
    [profile(null), ''],
    [JSON.stringify({ oauthAccount: { organizationRateLimitTier: 20 } }), ''],
    [JSON.stringify({ projects: {} }), ''],
  ];
  for (const [text, expected] of cases) {
    const mapped = mappedFiles({ '/home/Ada/.claude.json': ownedProfile(text) });
    const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files: mapped.files });
    assert.equal(await reader.read({}), expected, text);
    assert.deepEqual(mapped.unmapped, []);
  }
});

test('a missing, malformed, or oversized profile reads as no tier, and a profile at the bound still reads', async () => {
  const pad = (size: number) => {
    const text = profile(ULTRA);
    return text.slice(0, -1) + ' '.repeat(size - text.length) + '}';
  };
  const missing = path.join(tempDir('claude-profile-missing-'), '.claude.json');
  const cases: Array<[string, string, string]> = [
    ['missing', missing, ''],
    ['malformed', ownedProfile('{"oauthAccount": {"organizationRateLimitTier": "default_claude_max_20x"'), ''],
    ['oversized', ownedProfile(pad(CLAUDE_PROFILE_BYTES + 1)), ''],
    ['at the bound', ownedProfile(pad(CLAUDE_PROFILE_BYTES)), ULTRA],
  ];
  for (const [name, file, expected] of cases) {
    const mapped = mappedFiles({ 'C:\\Users\\Ada\\.claude.json': file });
    const reader = new ClaudeProfileReader({ platform: 'win32', home: 'C:\\Users\\Ada', files: mapped.files });
    assert.equal(await reader.read({}), expected, name);
    assert.deepEqual(mapped.unmapped, [], name);
    if (name === 'oversized') {
      assert.deepEqual(mapped.reads, [], 'an oversized profile was read');
    }
  }
});

// Controlled file calls. Each read waits until the test answers it.
function heldFiles(stat: { mtimeMs: number; size: number; isFile: boolean }) {
  const answers: Array<(bytes: Uint8Array) => void> = [];
  const files: ClaudeProfileFiles = {
    stat: async () => ({ mtimeMs: stat.mtimeMs, size: stat.size, isFile: () => stat.isFile }),
    read: () => new Promise((resolve) => answers.push(resolve)),
  };
  return { files, answers, stat };
}

test('a path that is not a regular file reads as no tier without opening it', async () => {
  let reads = 0;
  const files: ClaudeProfileFiles = {
    stat: async () => ({ mtimeMs: 1, size: 0, isFile: () => false }),
    read: async () => {
      reads++;
      return Buffer.from(profile(ULTRA));
    },
  };
  const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files });
  assert.equal(await reader.read({}), '');
  assert.equal(reads, 0, 'the reader opened a path that is not a regular file');
});

test('overlapping reads of one revision share one file read, and a file that grows past the bound reads as no tier', async () => {
  const held = heldFiles({ mtimeMs: 1, size: 10, isFile: true });
  const reader = new ClaudeProfileReader({ platform: 'darwin', home: '/Users/Ada', files: held.files });
  const first = reader.read({});
  const second = reader.read({});
  await vi.waitFor(() => assert.equal(held.answers.length, 1));
  const third = reader.read({});
  held.answers[0](Buffer.from(profile(ULTRA)));
  assert.deepEqual(await Promise.all([first, second, third]), [ULTRA, ULTRA, ULTRA]);
  assert.equal(held.answers.length, 1, 'overlapping reads of one revision read the file again');
  held.stat.mtimeMs = 2;
  const grown = reader.read({});
  await vi.waitFor(() => assert.equal(held.answers.length, 2));
  held.answers[1](new Uint8Array(CLAUDE_PROFILE_BYTES + 1));
  assert.equal(await grown, '');
});

test('an unchanged profile costs one stat, and a new modification time reads the file again', async () => {
  const file = ownedProfile(profile('tier_a'));
  const first = new Date(2026, 10, 28, 9, 0, 0);
  const second = new Date(2026, 10, 28, 9, 5, 0);
  fs.utimesSync(file, first, first);
  const mapped = mappedFiles({ '/Users/Ada/.claude.json': file });
  const reader = new ClaudeProfileReader({ platform: 'darwin', home: '/Users/Ada', files: mapped.files });
  assert.equal(await reader.read({}), 'tier_a');
  assert.equal(await reader.read({}), 'tier_a');
  assert.equal(mapped.reads.length, 1, 'an unchanged profile was read again');
  // The same size and the same modification time keep the cached tier.
  fs.writeFileSync(file, profile('tier_b'));
  fs.utimesSync(file, first, first);
  assert.equal(await reader.read({}), 'tier_a');
  assert.equal(mapped.reads.length, 1);
  fs.utimesSync(file, second, second);
  assert.equal(await reader.read({}), 'tier_b');
  assert.equal(mapped.reads.length, 2);
  assert.deepEqual(mapped.unmapped, []);
});

test('a slow earlier read never publishes over a later answer', async () => {
  const answers: Array<(tier: string) => void> = [];
  const files: ClaudeProfileFiles = {
    stat: async () => ({ mtimeMs: answers.length, size: 1, isFile: () => true }),
    read: () =>
      new Promise((resolve) => {
        answers.push((tier) => resolve(Buffer.from(profile(tier))));
      }),
  };
  const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files });
  const published: string[] = [];
  const earlier = reader.refresh({}, (tier) => published.push(tier));
  await vi.waitFor(() => assert.equal(answers.length, 1));
  const later = reader.refresh({}, (tier) => published.push(tier));
  await vi.waitFor(() => assert.equal(answers.length, 2));
  answers[1](ULTRA);
  await later;
  answers[0]('default_claude_max_5x');
  await earlier;
  assert.deepEqual(published, [ULTRA]);
});

test('stat results that finish out of order across two revisions open the file once per revision', async () => {
  const stats: Array<(revision: number) => void> = [];
  const reads: Array<{ resolve: (bytes: Uint8Array) => void }> = [];
  const files: ClaudeProfileFiles = {
    stat: () =>
      new Promise((resolve) => stats.push((revision) => resolve({ mtimeMs: revision, size: 10, isFile: () => true }))),
    read: () =>
      new Promise((resolve) => {
        reads.push({ resolve });
        // A read beyond the two revisions answers at once, so a stray read shows in the result.
        if (reads.length > 2) {
          resolve(Buffer.from(profile('stray')));
        }
      }),
  };
  const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files });
  const calls = [reader.read({}), reader.read({}), reader.read({})];
  await vi.waitFor(() => assert.equal(stats.length, 3));
  // The stats finish in the order A, B, A.
  stats[0](1);
  await vi.waitFor(() => assert.equal(reads.length, 1));
  stats[1](2);
  await vi.waitFor(() => assert.equal(reads.length, 2));
  stats[2](1);
  reads[0].resolve(Buffer.from(profile('tier_a')));
  reads[1].resolve(Buffer.from(profile('tier_b')));
  assert.deepEqual(await Promise.all(calls), ['tier_a', 'tier_b', 'tier_a']);
  assert.equal(reads.length, 2, 'a stat that names a revision with a read in flight opened the file again');
});

test('a read that settles after a newer revision does not move the cache back', async () => {
  const stats: Array<(revision: number) => void> = [];
  const reads: Array<(bytes: Uint8Array) => void> = [];
  const files: ClaudeProfileFiles = {
    stat: () =>
      stats.length < 2
        ? new Promise((resolve) =>
            stats.push((revision) => resolve({ mtimeMs: revision, size: 10, isFile: () => true })),
          )
        : Promise.resolve({ mtimeMs: 2, size: 10, isFile: () => true }),
    read: () => new Promise((resolve) => reads.push(resolve)),
  };
  const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files });
  const older = reader.read({});
  const newer = reader.read({});
  await vi.waitFor(() => assert.equal(stats.length, 2));
  stats[0](1);
  await vi.waitFor(() => assert.equal(reads.length, 1));
  stats[1](2);
  await vi.waitFor(() => assert.equal(reads.length, 2));
  reads[1](Buffer.from(profile('tier_b')));
  assert.equal(await newer, 'tier_b');
  reads[0](Buffer.from(profile('tier_a')));
  assert.equal(await older, 'tier_a');
  assert.equal(await reader.read({}), 'tier_b');
  assert.equal(reads.length, 2, 'the older read replaced the newer cache entry');
});

test('a stat that completes late does not let its older revision replace a newer cache entry', async () => {
  const stats: Array<(revision: number) => void> = [];
  const reads: Array<(bytes: Uint8Array) => void> = [];
  const files: ClaudeProfileFiles = {
    stat: () =>
      stats.length < 2
        ? new Promise((resolve) =>
            stats.push((revision) => resolve({ mtimeMs: revision, size: 10, isFile: () => true })),
          )
        : Promise.resolve({ mtimeMs: 2, size: 10, isFile: () => true }),
    read: () => new Promise((resolve) => reads.push(resolve)),
  };
  const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files });
  const older = reader.read({});
  const newer = reader.read({});
  await vi.waitFor(() => assert.equal(stats.length, 2));
  // The stat that started second completes first.
  stats[1](2);
  await vi.waitFor(() => assert.equal(reads.length, 1));
  stats[0](1);
  await vi.waitFor(() => assert.equal(reads.length, 2));
  reads[0](Buffer.from(profile('tier_b')));
  assert.equal(await newer, 'tier_b');
  reads[1](Buffer.from(profile('tier_a')));
  assert.equal(await older, 'tier_a');
  assert.equal(await reader.read({}), 'tier_b');
  assert.equal(reads.length, 2, 'the older stat replaced the newer cache entry');
});

function recordedPanel(log: string[]) {
  return {
    setClaudeTier: (tier: string) => log.push(`tier:${tier}`),
    setUsage: (usage: string[]) => log.push(`usage:${usage.join()}`),
  };
}

// Each read waits until the test answers it. Each stat names a new revision.
function heldRevisions() {
  const reads: Array<(tier: string) => void> = [];
  let revision = 0;
  const files: ClaudeProfileFiles = {
    stat: async () => ({ mtimeMs: ++revision, size: 1, isFile: () => true }),
    read: () => new Promise((resolve) => reads.push((tier) => resolve(Buffer.from(profile(tier))))),
  };
  return { files, reads };
}

test('the usage gate opens at its deadline when the first profile read never settles', async () => {
  vi.useFakeTimers();
  try {
    const held = heldRevisions();
    const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files: held.files });
    const log: string[] = [];
    const gate = gateUsageOnClaudeTier(reader, {}, recordedPanel(log), () => ['reading']);
    gate.publish();
    await vi.advanceTimersByTimeAsync(CLAUDE_TIER_GATE_MS - 1);
    gate.publish();
    assert.deepEqual(log, [], 'usage posted before the deadline');
    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(log, ['usage:reading']);
    gate.publish();
    assert.deepEqual(log, ['usage:reading', 'usage:reading']);
    held.reads[0](ULTRA);
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(log.slice(2), [`tier:${ULTRA}`], 'a read that settles after the deadline reopened the gate');
    assert.equal(vi.getTimerCount(), 0);
  } finally {
    vi.useRealTimers();
  }
});

test('a refresh that settles before the first read opens the usage gate and clears its deadline', async () => {
  vi.useFakeTimers();
  try {
    const held = heldRevisions();
    const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files: held.files });
    const log: string[] = [];
    const gate = gateUsageOnClaudeTier(reader, {}, recordedPanel(log), () => ['reading']);
    await vi.waitFor(() => assert.equal(held.reads.length, 1));
    gate.refresh();
    await vi.waitFor(() => assert.equal(held.reads.length, 2));
    held.reads[1](ULTRA);
    await vi.waitFor(() => assert.deepEqual(log, [`tier:${ULTRA}`, 'usage:reading']));
    assert.equal(vi.getTimerCount(), 0, 'the deadline stayed armed after the gate opened');
    // The older read answers with another tier and is dropped.
    held.reads[0]('default_claude_max_5x');
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(log, [`tier:${ULTRA}`, 'usage:reading']);
  } finally {
    vi.useRealTimers();
  }
});

test('a first read that settles while a refresh is pending posts its tier before it opens the usage gate', async () => {
  vi.useFakeTimers();
  try {
    const held = heldRevisions();
    const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files: held.files });
    const log: string[] = [];
    const gate = gateUsageOnClaudeTier(reader, {}, recordedPanel(log), () => ['reading']);
    await vi.waitFor(() => assert.equal(held.reads.length, 1));
    gate.refresh();
    await vi.waitFor(() => assert.equal(held.reads.length, 2));
    held.reads[0]('default_claude_max_5x');
    await vi.waitFor(() => assert.deepEqual(log, ['tier:default_claude_max_5x', 'usage:reading']));
    assert.equal(vi.getTimerCount(), 0, 'the deadline stayed armed after the gate opened');
    held.reads[1](ULTRA);
    await vi.waitFor(() => assert.deepEqual(log, ['tier:default_claude_max_5x', 'usage:reading', `tier:${ULTRA}`]));
  } finally {
    vi.useRealTimers();
  }
});

test('disposing the usage gate clears its deadline', () => {
  vi.useFakeTimers();
  try {
    const held = heldRevisions();
    const reader = new ClaudeProfileReader({ platform: 'linux', home: '/home/Ada', files: held.files });
    const log: string[] = [];
    gateUsageOnClaudeTier(reader, {}, recordedPanel(log), () => ['reading']).dispose();
    assert.equal(vi.getTimerCount(), 0);
  } finally {
    vi.useRealTimers();
  }
});
