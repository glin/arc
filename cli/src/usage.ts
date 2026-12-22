import path from 'node:path';
import { arcHome } from '../../extension/src/store.ts';
import {
  readUsageRecords,
  USAGE_STORE_DIRECTORY,
  type UsageReadProblem,
  type UsageRecordLine,
} from '../../extension/src/usagerecord.ts';

declare const ARC_BUILD_COMMIT: string;

const AGENTS = ['claude', 'codex'];

function newer(held: UsageRecordLine | undefined, record: UsageRecordLine): boolean {
  if (!held) return true;
  if (held.complete !== record.complete) return record.complete;
  return record.readAt >= held.readAt;
}

interface SavedUsage {
  readings: UsageRecordLine[];
  // A window of a requested agent has saved readings, and none of them is current.
  leftOut: boolean;
  readSlots: number;
  problems: UsageReadProblem[];
}

interface SavedWindow {
  // The newest reading that has not reset, for complete and for incomplete.
  kept: Map<boolean, UsageRecordLine>;
  expiredAt: number;
  completeAt: number;
  // The windows of the complete answer read at `completeAt`, this one included.
  beside: Set<string>;
}

// The current reading of each agent, window, and scope: the newest complete one, or the newest one when none is
// complete. A reading is left out when it, or a newer reading of its window, has reached its reset time. It is also
// left out when a newer complete answer holds a window of this window's last complete answer and omits this one.
export async function savedUsage(home: string, now: number, agent?: string): Promise<SavedUsage> {
  const windows = new Map<string, SavedWindow>();
  // The complete answer under the visit. Its records are consecutive.
  let answer = { agent: '', readAt: 0, keys: new Set<string>() };
  const { readSlots, problems } = await readUsageRecords(path.join(home, 'usage', USAGE_STORE_DIRECTORY), (record) => {
    if (!record.window || (agent && record.agent !== agent)) return;
    const key = JSON.stringify([record.agent, record.window, record.scope]);
    let held = windows.get(key);
    if (!held) windows.set(key, (held = { kept: new Map(), expiredAt: 0, completeAt: 0, beside: new Set() }));
    if (record.complete) {
      if (answer.agent !== record.agent || answer.readAt !== record.readAt)
        answer = { agent: record.agent, readAt: record.readAt, keys: new Set() };
      answer.keys.add(key);
      if (record.readAt >= held.completeAt) {
        held.completeAt = record.readAt;
        held.beside = answer.keys;
      }
    }
    if (record.resetsAt !== null && record.resetsAt * 1000 <= now) {
      held.expiredAt = Math.max(held.expiredAt, record.readAt);
      return;
    }
    if (newer(held.kept.get(record.complete), record)) held.kept.set(record.complete, record);
  });
  const readings: UsageRecordLine[] = [];
  let leftOut = false;
  for (const held of windows.values()) {
    const omittedAt = Math.max(0, ...[...held.beside].map((key) => windows.get(key)!.completeAt));
    const cutoff = omittedAt > held.completeAt ? omittedAt : 0;
    let current: UsageRecordLine | undefined;
    for (const record of held.kept.values()) {
      if (record.readAt <= cutoff || record.readAt < held.expiredAt) continue;
      if (newer(current, record)) current = record;
    }
    if (current) readings.push(current);
    else leftOut = true;
  }
  readings.sort(
    (a, b) => a.agent.localeCompare(b.agent) || a.window.localeCompare(b.window) || a.scope.localeCompare(b.scope),
  );
  return { readings, leftOut, readSlots, problems };
}

function span(ms: number): string {
  const minutes = Math.floor(Math.abs(ms) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const parts = days ? [`${days}d`, `${hours}h`] : hours ? [`${hours}h`, `${minutes % 60}m`] : [`${minutes}m`];
  return ms >= 0 ? `in ${parts.join(' ')}` : `${parts.join(' ')} ago`;
}

// A time outside the range of a JavaScript date prints as unknown.
function moment(ms: number | null, now: number): string {
  const date = ms === null ? null : new Date(ms);
  if (!date || Number.isNaN(date.getTime())) return 'unknown';
  return `${date.toISOString().replace(/\.\d{3}Z$/, 'Z')} (${span(ms! - now)})`;
}

function usageText(records: UsageRecordLine[], now: number): string {
  const label = (value: string) => JSON.stringify(value).slice(1, -1);
  const cells = [
    ['Agent', 'Window', 'Used', 'Resets', 'Read'],
    ...records.map((record) => [
      label(record.agent),
      label(record.scope ? `${record.window} ${record.scope}` : record.window),
      record.utilization === null ? 'unknown' : `${Number((record.utilization * 100).toFixed(1))}%`,
      moment(record.resetsAt === null ? null : record.resetsAt * 1000, now),
      `${moment(record.readAt, now)}${record.complete ? '' : ' incomplete'}`,
    ]),
  ];
  const widths = cells[0].map((_, column) => Math.max(...cells.map((cell) => cell[column].length)));
  return cells
    .map((cell) =>
      cell
        .map((value, column) => (column === 2 ? value.padStart(widths[2]) : value.padEnd(widths[column])))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

function problemText(directory: string, problems: UsageReadProblem[]): string {
  return [`Problems in ${directory}:`, ...problems.map(({ file, message }) => `  ${file}: ${message}.`)].join('\n');
}

// Exits 1 only when the store has problems and no slot could be read.
export async function runUsage(
  args: string[],
  now: () => number = Date.now,
): Promise<{ output: string; status: number }> {
  let json = false;
  let agent: string | undefined;
  let home: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--agent' || arg === '--home') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      if (arg === '--agent') {
        if (!AGENTS.includes(value)) throw new Error('--agent must be claude or codex.');
        agent = value;
      } else home = value;
      continue;
    }
    throw new Error(`Unknown usage option: ${arg}`);
  }
  const root = path.resolve(home ?? arcHome());
  const directory = path.join(root, 'usage', USAGE_STORE_DIRECTORY);
  const time = now();
  const { readings, leftOut, readSlots, problems } = await savedUsage(root, time, agent);
  const status = problems.length && !readSlots ? 1 : 0;
  if (json) {
    const output = JSON.stringify({
      schemaVersion: 1,
      buildCommit: typeof ARC_BUILD_COMMIT === 'string' ? ARC_BUILD_COMMIT : 'unknown',
      directory,
      readings: readings.map(({ v: _v, ...record }) => record),
      problems,
    });
    return { output, status };
  }
  const parts = readings.length ? [usageText(readings, time)] : [];
  if (problems.length) parts.push(problemText(directory, problems));
  else if (!readings.length) {
    const name = agent ? `${agent} ` : '';
    parts.push(
      leftOut
        ? `No current ${name}usage exists in ${directory}. Arc leaves out limits that have reset or that the account no longer reports.`
        : `No saved ${name}usage exists in ${directory}, where Arc saves usage readings.`,
    );
  }
  return { output: parts.join('\n\n'), status };
}
