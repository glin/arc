// Decide the two commits that the build comparison job measures, and print them as GitHub step outputs.
// A named ref wins. Else the tip commit's Perf-Baseline and Perf-Candidate trailers decide. The trailers always come
// from the tip commit, also when a named candidate is another commit. Else the candidate is the tip, and the baseline
// is the merge base of the candidate with origin/main.
import { spawnSync } from 'node:child_process';

function refuse(message) {
  console.error(message);
  process.exit(1);
}

function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) refuse(result.error.message);
  if (result.status !== 0) refuse(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

const args = process.argv.slice(2);
const value = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? (args[index + 1] ?? '').trim() : '';
};
const commit = (ref) => git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);

const tip = commit(value('--tip') || 'HEAD');
const trailer = (key) => {
  const values = git('show', '-s', `--format=%(trailers:key=${key},valueonly,separator=%x0A)`, tip)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (values.length > 1) refuse(`The tip commit names ${key} more than once.`);
  return values[0] ?? '';
};
const baselineRef = value('--baseline') || trailer('Perf-Baseline');
const candidateRef = value('--candidate') || trailer('Perf-Candidate');
const candidate = candidateRef ? commit(candidateRef) : tip;
const baseline = baselineRef ? commit(baselineRef) : git('merge-base', commit('origin/main'), candidate);
process.stdout.write(`baseline=${baseline}\ncandidate=${candidate}\n`);
