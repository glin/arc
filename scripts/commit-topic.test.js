// @module-tag subprocess
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const entry = path.join(__dirname, 'commit-topic.mjs');
let root;
const git = (...args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const guarded = (topic, ...args) =>
  spawnSync(process.execPath, [entry, topic, '--', ...args], { cwd: root, env, encoding: 'utf8' });
const state = () => ({ head: git('rev-parse', 'HEAD'), index: fs.readFileSync(path.join(root, '.git', 'index')) });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-commit-topic-'));
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(root, 'hooks'));
  fs.writeFileSync(path.join(root, 'source.txt'), 'base');
  git('add', 'source.txt');
  git('commit', '-m', 'base');
  fs.writeFileSync(path.join(root, 'source.txt'), 'candidate');
  git('add', 'source.txt');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('source main refuses both assigned topics and an assignment to main without changing HEAD or the index', () => {
  const before = state();
  assert.equal(guarded('topic', '-m', 'refused').status, 1);
  assert.equal(guarded('main', '-m', 'refused').status, 1);
  assert.deepEqual(state(), before);
});

test('mismatched and detached checkouts refuse commits without changing HEAD or the index', () => {
  git('switch', '-c', 'topic');
  const before = state();
  assert.equal(guarded('other', '-m', 'refused').status, 1);
  assert.equal(guarded('main', '-m', 'refused').status, 1);
  assert.deepEqual(state(), before);
  git('switch', '--detach');
  assert.equal(guarded('topic', '-m', 'refused').status, 1);
  assert.deepEqual(state(), before);
});

test('assigned topics preserve literal commit arguments, accept corrections, and deliver through a fast-forward', () => {
  git('switch', '-c', 'topic');
  const message = 'test(workflow): literal "quotes" `ticks` $(echo changed) & spaces';
  const result = guarded('topic', '-m', message, '--', 'source.txt');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git('log', '-1', '--format=%s'), message);
  assert.equal(guarded('topic', '--allow-empty', '-m', 'test(workflow): correction').status, 0);
  const candidate = git('rev-parse', 'HEAD');
  git('switch', 'main');
  git('merge', '--ff-only', 'topic');
  assert.equal(git('rev-parse', 'HEAD'), candidate);
});

test('commit failures retain the Git exit status and normal quality hooks', () => {
  git('switch', '-c', 'topic');
  const hooks = path.join(root, 'hooks');
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const before = state();
  assert.equal(guarded('topic', '-m', 'refused by hook').status, 1);
  assert.equal(git('rev-parse', 'HEAD'), before.head);
  fs.unlinkSync(path.join(hooks, 'pre-commit'));
  assert.equal(guarded('topic', '--invalid-commit-option').status, 129);
  assert.equal(git('rev-parse', 'HEAD'), before.head);
});

test('Git checkout and index environment overrides refuse commits', () => {
  git('switch', '-c', 'topic');
  const before = state();
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) {
    const result = spawnSync(process.execPath, [entry, 'topic', '--', '-m', 'refused'], {
      cwd: root,
      env: { ...env, [key]: path.join(root, '.git') },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`Unset ${key}`));
    assert.deepEqual(state(), before);
  }
});

test('the build comparison job takes its commits from named refs, then the tip trailers, then the merge base', () => {
  git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', base);
  git('switch', '-c', 'ci/perf-topic');
  git('commit', '--allow-empty', '-m', 'first');
  const first = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-m', 'second');
  const second = git('rev-parse', 'HEAD');
  const refs = (...args) =>
    spawnSync(process.execPath, [path.join(__dirname, 'perf-compare-refs.mjs'), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
  const decided = (...args) => {
    const result = refs(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.equal(decided(), `baseline=${base}\ncandidate=${second}\n`);
  git('commit', '--allow-empty', '-m', `third\n\nPerf-Baseline: ${first}\nPerf-Candidate: HEAD~1`);
  const tip = git('rev-parse', 'HEAD');
  assert.equal(decided(), `baseline=${first}\ncandidate=${second}\n`);
  // An empty input falls through to the trailer, as an unset workflow input does.
  assert.equal(decided('--tip', tip, '--baseline', base, '--candidate', ''), `baseline=${base}\ncandidate=${second}\n`);
  assert.equal(decided('--tip', first), `baseline=${base}\ncandidate=${first}\n`);
  // A named candidate on another branch takes its own merge base with main. The trailers stay those of the tip.
  git('switch', '-c', 'mainline', base);
  git('commit', '--allow-empty', '-m', 'main moves');
  const moved = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', moved);
  git('switch', '-c', 'ci/perf-other');
  git('commit', '--allow-empty', '-m', 'other');
  const other = git('rev-parse', 'HEAD');
  assert.equal(decided('--tip', second, '--candidate', other), `baseline=${moved}\ncandidate=${other}\n`);
  assert.equal(decided('--tip', tip, '--candidate', other), `baseline=${first}\ncandidate=${other}\n`);
  // A tip whose only trailer names a candidate on another branch takes the merge base of that candidate with main.
  git('switch', 'ci/perf-topic');
  git('commit', '--allow-empty', '-m', `fourth\n\nPerf-Candidate: ${other}`);
  assert.equal(decided('--tip', git('rev-parse', 'HEAD')), `baseline=${moved}\ncandidate=${other}\n`);
  const refused = refs('--baseline', 'no-such-commit');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /no-such-commit/);
});
