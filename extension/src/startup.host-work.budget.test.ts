// @module-tag subprocess
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { beforeAll, test } from 'vitest';
import {
  initializeBudgetHost,
  hostWorkSkip,
  hostCoverage,
  coverageSession,
  BUDGET_FILE,
  HOST_WORK_FILE,
} from '../test/budgethostfixture.ts';
import type { BudgetRow } from '../test/budgethostfixture.ts';

function changedFunctions(previous: Record<string, number>, current: Record<string, number>): string[] {
  type Count = { name: string; count: number; line: number; column: number };
  const changes: { name: string; old: number; value: number }[] = [];
  const addChange = (name: string, old: number, value: number) => {
    if (old !== value) changes.push({ name, old, value });
  };
  const groups = new Map<string, { before: Count[]; after: Count[] }>();
  for (const name of new Set([...Object.keys(previous), ...Object.keys(current)])) {
    const [, file, line, column, functionName] = /^(.+?):(?:generated:)?(\d+):(\d+) (.*)$/s.exec(name)!;
    const groupName = JSON.stringify([file, functionName]);
    const group = groups.get(groupName) ?? { before: [], after: [] };
    groups.set(groupName, group);
    const place = { name, line: Number(line), column: Number(column) };
    const old = previous[name];
    const value = current[name];
    if (old !== undefined) group.before.push({ ...place, count: old });
    if (value !== undefined) group.after.push({ ...place, count: value });
  }
  const byPosition = (a: Count, b: Count) => a.line - b.line || a.column - b.column;
  for (const { before, after } of groups.values()) {
    before.sort(byPosition);
    after.sort(byPosition);
    if (before.length === after.length) {
      for (const [index, { name, count }] of after.entries()) addChange(name, before[index].count, count);
      continue;
    }
    const added = after.filter(({ name }) => previous[name] === undefined);
    for (const { name, count } of before) {
      const value = current[name];
      if (value !== undefined) {
        addChange(name, count, value);
        continue;
      }
      const match = added.findIndex((entry) => entry.count === count);
      if (match === -1) addChange(name, count, 0);
      else added.splice(match, 1);
    }
    for (const { name, count } of added) addChange(name, 0, count);
  }
  return changes
    .sort((a, b) => Math.abs(b.value - b.old) - Math.abs(a.value - a.old) || a.name.localeCompare(b.name))
    .map(({ name, old, value }) => {
      const difference = Number((value - old).toFixed(6));
      return `${name} ${old} -> ${value} (${difference > 0 ? '+' : ''}${difference})`;
    });
}

beforeAll(async () => {
  if (!hostWorkSkip) await initializeBudgetHost(true);
});

test('host work per listed session stays within its recorded counts', async ({ skip }) => {
  if (hostWorkSkip) {
    if (process.env.ARC_REQUIRE_HOST_WORK === '1') assert.fail(hostWorkSkip);
    skip(hostWorkSkip);
  }
  const locations = new Map<string, Map<number, string>>();
  const low = await hostCoverage(80, coverageSession, locations);
  const high = await hostCoverage(280, coverageSession, locations);
  assert.deepEqual([low.listed, high.listed], [200, 400]);
  const delta = high.listed - low.listed;
  const update = process.env.ARC_UPDATE_HOST_WORK === '1';
  let recorded: Record<string, Record<string, number>> = {};
  try {
    recorded = JSON.parse(fs.readFileSync(HOST_WORK_FILE, 'utf8'));
  } catch (error) {
    if (!update || (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT')) throw error;
  }
  const failures: string[] = [];
  const selectionFunctions: Record<string, Record<string, number>> = {};
  // The selection growth row rises if the smaller size loses more work than the larger size.
  // Each ceiling limits the total work at its own size.
  const total = (functions: Map<string, number>) => [...functions.values()].reduce((sum, count) => sum + count, 0);
  for (const [sample, ceiling] of [
    [low, 22357],
    [high, 18341],
  ] as const) {
    const key = `selection at ${sample.listed} listed sessions`;
    selectionFunctions[key] = Object.fromEntries(
      [...sample.events.selection].filter(([, count]) => count !== 0).sort(([a], [b]) => a.localeCompare(b)),
    );
    const measured = total(sample.events.selection);
    if (update) console.log(`${key}: ${measured} block executions`);
    if (measured <= ceiling) continue;
    const previous = recorded[key];
    const changes = previous
      ? changedFunctions(previous, selectionFunctions[key])
      : ['The record has no saved counts for this size.'];
    failures.push(
      [
        `${key}: measured ${measured} block executions, ceiling ${ceiling} (+${measured - ceiling})`,
        ...changes,
        'Investigate growth before raising the ceiling.',
      ].join('\n'),
    );
  }
  const measured: Record<string, { value: number; functions: Record<string, number> }> = {};
  for (const [event, functions] of Object.entries(high.events)) {
    const before = low.events[event];
    const growth = [...new Set([...functions.keys(), ...before.keys()])]
      .map((name) => ({ name, growth: ((functions.get(name) ?? 0) - (before.get(name) ?? 0)) / delta }))
      .sort((a, b) => b.growth - a.growth || a.name.localeCompare(b.name));
    measured[event] = {
      value: Number(growth.reduce((sum, fn) => sum + fn.growth, 0).toFixed(6)),
      functions: Object.fromEntries(growth.map(({ name, growth }) => [name, growth])),
    };
  }
  const budget = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));
  const rows: Record<string, BudgetRow> = budget.hostWork;
  if (update && failures.length === 0) {
    for (const [event, sample] of Object.entries(measured)) rows[event].budget = sample.value;
    fs.writeFileSync(BUDGET_FILE, `${JSON.stringify(budget, null, 2)}\n`);
    fs.writeFileSync(
      HOST_WORK_FILE,
      `${JSON.stringify(
        {
          ...Object.fromEntries(Object.entries(measured).map(([event, sample]) => [event, sample.functions])),
          ...selectionFunctions,
        },
        null,
        2,
      )}\n`,
    );
  }
  for (const event of new Set([...Object.keys(rows), ...Object.keys(measured)])) {
    const sample = measured[event];
    const row = rows[event];
    if (sample && row && Math.abs(sample.value - row.budget) <= row.margin) continue;
    failures.push(
      [
        `${event}: measured ${sample?.value ?? 'nothing'} block executions per added session, recorded ${row?.budget ?? 'no row'} with margin ${row?.margin ?? 0}. ${row?.reason ?? ''} Lower the row in scripts/test-budget.json after a reduction. Investigate growth before changing a row.`,
        ...changedFunctions(recorded[event] ?? {}, sample?.functions ?? {}),
      ].join('\n'),
    );
  }
  assert.equal(failures.length, 0, failures.join('\n'));
});
