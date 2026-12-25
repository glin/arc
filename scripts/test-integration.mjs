import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { suiteLanes } from './test-suite.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Vitest splits these lanes by file, and a shard fails when one of them runs no test. Every other lane runs whole in
// the first shard.
const SHARDED_LANES = ['root-subprocess', 'extension-integration'];

// `shard` is `<index>/<count>`, as in Vitest. An absent value selects every lane whole.
export function integrationLanes(testRoot = root, browser = false, shard) {
  const lanes = [...suiteLanes(testRoot, 'integration'), ...(browser ? suiteLanes(testRoot, 'browser') : [])];
  if (shard === undefined) return lanes;
  const [, index, count] = (/^([1-9])\/([1-9])$/.exec(shard) ?? []).map(Number);
  if (!(index <= count)) throw Error(`ARC_TEST_SHARD must be <index>/<count>, such as 1/2. Received "${shard}".`);
  return lanes.flatMap((lane) => {
    if (SHARDED_LANES.includes(lane.id)) return [{ ...lane, args: [...lane.args, `--shard=${shard}`], tagged: true }];
    return index === 1 ? [lane] : [];
  });
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const { runSuiteCommand } = await import('./test-suite.mjs');
  const shard = process.env.ARC_TEST_SHARD;
  // A test that starts this command again selects its own lanes.
  delete process.env.ARC_TEST_SHARD;
  process.exitCode = await runSuiteCommand({
    mode: 'integration',
    lanes: integrationLanes(root, process.argv.includes('--browser'), shard),
  });
}
