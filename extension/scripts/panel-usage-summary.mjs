// Sums panel usage metrics across every window and day, and lists the top committed queries. It also lists the known
// View menu values that no file counts. Arc records the metrics only while `panel-usage` exists in the Arc home folder.
// Focused session list time prints apart from the counts, with each filter's share of it.
// Run: node extension/scripts/panel-usage-summary.mjs [--json] [--since YYYY-MM-DD] [--until YYYY-MM-DD]
// Both day limits include their own day, and each accepts `--since=YYYY-MM-DD` as well.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const TOP_QUERIES = 30;

// The panel's own lists supply the known View menu values, so no separate catalog drifts.
async function knownViewKeys() {
  const built = buildSync({
    stdin: {
      contents: [
        "export { RAIL_SORTS } from './domain/rail-sort.ts';",
        "export { RAIL_ACTIVE_WINDOWS, RAIL_LENSES } from './domain/rail-filters.ts';",
        "export { RAIL_GROUP_BY, RAIL_DENSITIES } from './view/rail.ts';",
      ].join('\n'),
      resolveDir: source,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  });
  const known = await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
  );
  return [
    ...['all', ...known.RAIL_LENSES].map((value) => `view:lens=${value}`),
    ...known.RAIL_SORTS.map((value) => `view:sort=${value}`),
    ...known.RAIL_GROUP_BY.map((value) => `view:group=${value}`),
    ...known.RAIL_DENSITIES.map((value) => `view:rows=${value}`),
    ...known.RAIL_ACTIVE_WINDOWS.map((value) => `view:window=${value}`),
    ...['all', 'saved'].map((value) => `view:filter=${value}`),
  ];
}

// Totals live in Maps, so a query such as `constructor` or `__proto__` adds up like any other.
function add(into, from) {
  for (const [key, value] of Object.entries(from ?? {}))
    if (typeof value === 'number') into.set(key, (into.get(key) ?? 0) + value);
}

const limits = {};
let json = false;
const args = process.argv.slice(2);
for (let at = 0; at < args.length; at += 1) {
  if (args[at] === '--json') {
    json = true;
    continue;
  }
  const match = /^--(since|until)(?:=(.*))?$/.exec(args[at]);
  if (!match) {
    console.error(`Unknown option ${args[at]}. Use --json, --since YYYY-MM-DD, or --until YYYY-MM-DD.`);
    process.exit(1);
  }
  const value = match[2] ?? args[++at];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) {
    console.error(`--${match[1]} takes a day as YYYY-MM-DD.`);
    process.exit(1);
  }
  limits[match[1]] = value;
}
const { since, until } = limits;
const DURATION_PREFIX = 'view:filter-ms=';

const home = process.env.ARC_HOME || path.join(os.homedir(), '.arc');
const directory = path.join(home, 'panel-usage');
if (!fs.existsSync(directory)) {
  console.error(`No panel usage metrics at ${directory}. Create the folder to start recording.`);
  process.exit(1);
}
const counts = new Map();
const queries = new Map();
let other = 0;
const days = [];
let files = 0;
for (const day of fs.readdirSync(directory).sort()) {
  const folder = path.join(directory, day);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    (since && day < since) ||
    (until && day > until) ||
    !fs.statSync(folder).isDirectory()
  )
    continue;
  days.push(day);
  for (const name of fs.readdirSync(folder).filter((one) => one.endsWith('.json'))) {
    try {
      const file = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
      add(counts, file.counts);
      add(queries, file.queries);
      other += typeof file.other === 'number' ? file.other : 0;
      files += 1;
    } catch {
      console.error(`Skipped unreadable ${path.join(folder, name)}`);
    }
  }
}
// Focused time leaves the counts, because milliseconds and presses do not add up in one list.
const durations = new Map();
for (const [key, value] of [...counts]) {
  if (!key.startsWith(DURATION_PREFIX)) continue;
  durations.set(key.slice(DURATION_PREFIX.length), value);
  counts.delete(key);
}
const durationTotal = [...durations.values()].reduce((sum, value) => sum + value, 0);
const clock = (ms) => {
  const minutes = Math.round(ms / 60_000);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
};
const sorted = (totals) => [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const unused = (await knownViewKeys()).filter((key) => !counts.get(key));
const summary = {
  directory,
  days: days.length ? { first: days[0], last: days.at(-1), count: days.length } : null,
  files,
  since: since ?? null,
  until: until ?? null,
  counts: Object.fromEntries(sorted(counts)),
  focusedMilliseconds: Object.fromEntries(sorted(durations)),
  focusedShare: Object.fromEntries(
    sorted(durations).map(([filter, value]) => [filter, Math.round((1000 * value) / durationTotal) / 10]),
  ),
  topQueries: Object.fromEntries(sorted(queries).slice(0, TOP_QUERIES)),
  otherQueries: other,
  unusedViewValues: unused,
};
if (json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(
    `${directory}: ${files} files over ${days.length} days${days.length ? ` (${days[0]} to ${days.at(-1)})` : ''}`,
  );
  console.log('\nCounts');
  for (const [key, value] of sorted(counts)) console.log(`${String(value).padStart(7)}  ${key}`);
  console.log(`\nFocused session list time${durationTotal ? ` (${clock(durationTotal)} in all)` : ''}`);
  for (const [filter, value] of sorted(durations))
    console.log(
      `${clock(value).padStart(8)}  ${String(Math.round((1000 * value) / durationTotal) / 10).padStart(5)}%  ${filter}`,
    );
  console.log(`\nTop queries${other ? ` (${other} more past the per-file limit)` : ''}`);
  for (const [query, value] of sorted(queries).slice(0, TOP_QUERIES))
    console.log(`${String(value).padStart(7)}  ${query}`);
  console.log('\nView menu values with no count');
  for (const key of unused) console.log(`         ${key}`);
}
