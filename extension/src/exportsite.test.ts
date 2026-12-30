import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import { EXPORT_LIMITS } from './exportlimits';
import { ExportTransaction, ExportCancelled } from './exportwriter';
import { exportCard, exportTurn, exportScriptJson, projectSessionSite } from './exportsite';
import { repliesOf, type SessionStatChip, toCard } from './turncard';
import {
  turn,
  subagent,
  compaction,
  recordCommit,
  sessionSiteFixture,
  openCodexTurn,
  exportedSiteData,
} from './turnfixtures';
import { tempDir } from './temproot';
import type { CardView } from './webview/payload-contracts';
import type { ExportBlock } from './exportdata';
import { exportBrowserAssets } from './panelbundle';
import { exportFactValue } from './view/export-facts';
import { demoPayload, demoSessionCostParts, DEMO_COMPACTIONS } from '../scripts/readme-fixture';
import { sessionCostProjection } from './turncard';
import { estimateCost, formatCost } from './pricing';
import { writeDemoExports } from '../scripts/web-demo-export';
import { costPartOf, costPartsOf, projectTurn, projectCompaction } from './exportdata';
import { railBuckets } from './view/rail';
import { createClaudeSessionReducer } from './transcript';
import { createCodexSessionReducer } from './codex';
import { readCodexSession } from './codex';
import { codexLeadingCompactionRecords } from './turnfixtures';
import { toCompactionCard } from './turncard';

test('an exported Codex edit beside a counted call is a recorded popover row', () => {
  const reducer = createCodexSessionReducer('edit');
  for (const [type, payload] of [
    ['event_msg', { type: 'task_started', turn_id: 'turn' }],
    ['event_msg', { type: 'user_message', message: 'Edit the file' }],
    ['response_item', { type: 'function_call', name: 'exec', call_id: 'run', arguments: '{}' }],
    [
      'event_msg',
      {
        type: 'patch_apply_end',
        call_id: 'patch',
        success: true,
        changes: { '/project/a.ts': { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b' } },
      },
    ],
  ] as const)
    reducer.pushLine(JSON.stringify({ type, timestamp: '2026-09-29T12:00:00.000Z', payload }));
  const projected = projectTurn(reducer.read().turns[0], 'edit', { cwd: '/project' }, [], 'root', new Map());
  const card = toCard(exportTurn(projected, 'codex', 'root'), false, projected.startedAt);
  assert.deepEqual(
    card.toolTally.filter((row) => row.category === 'edits'),
    [{ name: 'apply_patch', count: 1, category: 'edits' }],
  );
});

test('an exported compaction reads the held catalog name and keeps the recorded model', async () => {
  const folder = tempDir('compaction-names-');
  const writer = await ExportTransaction.create(folder);
  try {
    const model = await sessionSiteFixture(writer);
    model.modelLabels = { 'gpt-5.6-sol': 'GPT-5.6-Sol Captured' };
    const session = model.sessions[0];
    const recorded = compaction({ model: 'gpt-5.6-sol', sessionId: session.key, idle: true });
    const compact = projectCompaction(recorded, 'boundary');
    const prior = projectTurn(turn({ startedAt: 1, endedAt: 2 }), 'prior', {}, [], session.key, new Map());
    session.pages = [await writer.spool({ key: 'page', session: session.key, turns: [prior], compactions: [compact] })];
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
    const page = manifest.sessions[0].pages[0];
    const card = page
      .cards!.map((entry) => (data.get(entry.id) as { card: CardView }).card)
      .find((value) => value.key === 'boundary');
    assert.match(JSON.stringify(card), /GPT-5\.6-Sol Captured/);
    assert.match(card!.headline!, /^Compacted when idle\./);
    // The published page holds no model field for a compaction. Its prices come from the recorded model, so a renamed model changes them.
    const labels = new Map(Object.entries(model.modelLabels));
    assert.equal(card!.chips![0].detail, toCompactionCard(recorded, model.capturedAt, labels).chips[0].detail);
  } finally {
    await writer.dispose();
  }
});

test('a leading compaction follows its prompt across semantic and rendered page boundaries', async () => {
  const folder = tempDir('leading-export-');
  const source = path.join(folder, 'rollout.jsonl');
  const fixture = codexLeadingCompactionRecords();
  await fs.writeFile(source, fixture.records.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const parsed = readCodexSession(source, fixture.id);
  const writer = await ExportTransaction.create(folder);
  try {
    const model = await sessionSiteFixture(writer);
    const session = model.sessions[0];
    const prepared = parsed.turns.find((value) => value.promptId === fixture.turnId)!;
    session.agent = 'codex';
    const projected = projectTurn(prepared, 'prepared', { cwd: '/fixture' }, [], session.key, new Map());
    const compact = projectCompaction(parsed.compactions[0], 'preparatory');
    const newer = Array.from({ length: 19 }, (_, index) =>
      projectTurn(
        turn({
          startedAt: prepared.startedAt + (index + 1) * 100_000,
          endedAt: prepared.startedAt + (index + 1) * 100_000 + 1,
          prompt: 'Later work',
        }),
        `later-${index}`,
        {},
        [],
        session.key,
        new Map(),
      ),
    );
    session.pages = [
      await writer.spool({ key: 'newer', session: session.key, turns: newer, compactions: [compact] }),
      await writer.spool({ key: 'older', session: session.key, turns: [projected], compactions: [] }),
    ];
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
    const pages = manifest.sessions[0].pages;
    assert.equal(pages[0].keys.at(-1), 'prepared');
    assert.equal(pages[1].keys[0], 'preparatory');
    const boundary = (data.get(pages[1].cards![0].id) as { card: CardView }).card;
    assert.equal(boundary.at, fixture.compactAt);
    assert.ok(boundary.headline.startsWith('Compacted.'));
  } finally {
    await writer.dispose();
  }
});
import { AgentRow, agentFigureRecord, DetailRowList, detailRowsFor } from './webview/card-rows';
import { StaticStatChip } from './webview/stat-chip';
import type { StatDetailList, StatDetailRenderer } from './webview/stat-detail';
import type { VNode } from 'preact';

test('linked child figures open their captured files and commits through the production row consumer', async () => {
  for (const provider of ['claude', 'codex'] as const)
    for (const kind of ['unmatched-native', 'reader-started', 'matched-native', 'dispatched'] as const)
      for (const collidingPath of [false, true]) {
        const writer = await ExportTransaction.create(tempDir('arc-site-child-records-'));
        try {
          const model = await sessionSiteFixture(writer);
          model.sessions[0].agent = provider;
          model.sessions[1].agent = provider;
          const childPath = collidingPath ? 'src/shared.ts' : 'only-child.ts';
          const parentPath = collidingPath ? 'src/shared.ts' : 'only-parent.ts';
          const usage = {
            requests: 1,
            input: 100000,
            cacheRead: 0,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            output: 1000,
            thinking: 0,
          };
          const childTurn = turn({
            sessionId: 'child',
            finished: true,
            model: 'claude-sonnet-4-5',
            usage,
            files: [{ path: `/child/${childPath}`, added: 7, removed: 3, isNew: false, edits: [] }],
            commits: [recordCommit('bbbbbbb1234567890', 'Child change', 1, { dir: '/child' })],
          });
          const child = projectTurn(childTurn, 'child-0', { cwd: '/child' }, [], 'child', new Map());
          model.sessions[1].pages = [
            await writer.spool({ key: 'child-page', session: 'child', turns: [child], compactions: [] }),
          ];
          model.sessions[1].numbers = {
            ...model.sessions[1].numbers,
            parts: [costPartOf({ model: childTurn.model!, provider: null, contextWindow: null, role: 'main', usage })],
          };
          const parentTurn = turn({
            sessionId: 'root',
            finished: true,
            model: 'claude-sonnet-4-5',
            usage,
            files: [{ path: `/parent/${parentPath}`, added: 2, removed: 1, isNew: false, edits: [] }],
            commits: [recordCommit('aaaaaaa1234567890', 'Parent change', 0, { dir: '/parent' })],
            agents:
              kind === 'matched-native'
                ? [subagent({ id: 'native', toolUseId: 'launch', description: 'Child task', status: 'completed' })]
                : [],
          });
          const parent = projectTurn(
            parentTurn,
            'root-21',
            { cwd: '/parent' },
            [],
            'root',
            new Map([['launch', ['reader-link']]]),
          );
          parent.relationships = ['reader-link'];
          model.sessions[0].pages = [
            await writer.spool({ key: 'root-page', session: 'root', turns: [parent], compactions: [] }),
          ];
          model.relationships = [
            {
              ...model.relationships[0],
              kind: kind === 'dispatched' ? 'dispatched' : kind === 'reader-started' ? 'reader-started' : 'subagent',
              ownership: kind === 'reader-started' ? 'navigation' : 'delegated',
              requestedByReader: kind === 'reader-started',
            },
          ];
          await projectSessionSite(model, writer, { script: '', stylesheet: '' });
          const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
          const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
          const records = new Map<string, StatDetailList>();
          let metric = '';
          const figureDetails = {
            connect(_node, _detail, record) {
              assert.equal(typeof record, 'function');
              records.set(metric, (record as () => StatDetailList)());
            },
          } as StatDetailRenderer;
          const rows = detailRowsFor(card, kind === 'dispatched' ? 'dispatched' : 'agents')!;
          const children = DetailRowList({ rows, post: () => {}, figureDetails }).props.children as VNode<
            Parameters<typeof AgentRow>[0]
          >[];
          assert.equal(children.length, 1);
          const props = children[0].props;
          assert.equal(children[0].type, AgentRow);
          assert.equal(props.agent.sessionId, 'child');
          assert.equal(props.agent.kind ?? 'subagent', kind === 'dispatched' ? 'dispatch' : 'subagent');
          assert.equal(props.agent.figures.find((figure) => figure.metric === 'files')!.compactLabel, '1 file');
          const rowChildren = AgentRow(props).props.children as VNode<{ class?: string }>[];
          const facts = rowChildren.find((node) => node?.props?.class === 'agentfacts')!;
          for (const node of facts.props.children as VNode<Parameters<typeof StaticStatChip>[0]>[]) {
            if (node?.type !== StaticStatChip || !['files', 'commits'].includes(node.props.stat.metric)) continue;
            metric = node.props.stat.metric;
            const figure = StaticStatChip(node.props);
            (figure.ref as (node: HTMLElement) => void)({} as HTMLElement);
          }
          const files = records.get('files')!.rows;
          assert.equal(files?.kind, 'files');
          if (files?.kind !== 'files') throw new Error('Missing child file detail');
          assert.deepEqual(
            files.files.map((file) => ({ path: file.path, added: file.added, removed: file.removed })),
            [{ path: childPath, added: 7, removed: 3 }],
            `${provider}, ${kind}, collision ${collidingPath}`,
          );
          assert.equal(files.files[0].identity, child.files[0].identity);
          const commits = records.get('commits')!.rows;
          assert.equal(commits?.kind, 'commits');
          if (commits?.kind !== 'commits') throw new Error('Missing child commit detail');
          assert.deepEqual(
            commits.commits.map((commit) => commit.sha),
            ['bbbbbbb1234567890'],
          );
          const native = kind === 'matched-native';
          assert.equal(card.files!.length, native ? 2 : 1);
          assert.equal(card.chips!.find((chip) => chip.metric === 'files')!.label, native ? '2 files' : '1 file');
          assert.equal(card.files!.find((file) => file.identity === parent.files[0].identity)!.added, 2);
          assert.equal(card.commits!.length, native ? 2 : 1);
          if (kind === 'reader-started') {
            assert.equal(props.agent.figures.find((figure) => figure.metric === 'cost')!.compactLabel, '$0.32');
            assert.equal(
              card.chips!.find((chip) => chip.metric === 'cost')!.label,
              toCard(parentTurn, false, model.capturedAt).chips.find((chip) => chip.metric === 'cost')!.label,
            );
            assert.equal(manifest.stats.root.find((stat) => stat.metric === 'cost')!.dollars, 3);
          }
        } finally {
          await writer.dispose();
        }
      }
});

test('an admitted 150000-command source retains every command through card projection', () => {
  const reducer = createClaudeSessionReducer('root', {
    captureSessionText: true,
    exportTurnBytes: 16 * 1024 * 1024,
    maxTurns: 2,
  });
  let bytes = 0;
  const push = (value: object) => {
    const text = JSON.stringify(value);
    assert.ok(Buffer.byteLength(text) < 8 * 1024 * 1024);
    const end = bytes + Buffer.byteLength(text) + 1;
    reducer.pushLine({ text, start: bytes, end });
    bytes = end;
  };
  push({
    type: 'user',
    uuid: 'p',
    timestamp: '1970-01-01T00:00:00Z',
    message: { role: 'user', content: 'Run commands' },
  });
  for (let page = 0; page < 2; page++) {
    push({
      type: 'assistant',
      uuid: `a${page}`,
      timestamp: '1970-01-01T00:00:00Z',
      message: {
        id: `m${page}`,
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        stop_reason: 'tool_use',
        content: Array.from({ length: 75000 }, (_, index) => ({
          type: 'tool_use',
          id: `c${page * 75000 + index}`,
          name: 'Bash',
          input: { command: 'true' },
        })),
      },
    });
  }
  assert.ok(bytes < 16 * 1024 * 1024);
  const original = reducer.read().turns[0];
  assert.equal(original.steps.length, 150000);
  const captured = projectTurn(original, 'large', { cwd: '/project' }, [], 'root', new Map());
  const drawn = toCard(exportTurn(captured, 'claude', 'root'), false, 10000);
  drawn.activity[0].steps![0].commandColors = [0, 4, 3];
  const card = exportCard(drawn);
  const commands = card.activity!.flatMap((row) =>
    row.kind === 'run' ? row.steps! : row.kind === 'step' ? [row] : [],
  );
  assert.equal(commands.length, 150000);
  assert.equal(commands[0].id, 'step:1');
  assert.equal(commands.at(-1)!.id, 'step:150000');
  assert.ok(commands.every((row) => row.code === 'true'));
  // A saved page draws plain code, so it carries no command colors.
  assert.ok(commands.every((row) => !('commandColors' in row)));
}, 60000);

test('recorded aborted and failed unfinished children retain terminal figures', async () => {
  for (const state of ['interrupted', 'failed'] as const) {
    for (const native of [false, true]) {
      const writer = await ExportTransaction.create(tempDir('arc-site-terminal-child-'));
      try {
        const model = await sessionSiteFixture(writer);
        const child = model.sessions[1];
        child.agent = state === 'interrupted' ? 'codex' : 'claude';
        const childPage = await writer.readSpool<import('./exportdata').ExportPage>(child.pages[0]);
        if (state === 'interrupted') {
          const reducer = createCodexSessionReducer('child');
          for (const [at, payload] of [
            [model.capturedAt - 124000, { type: 'task_started', turn_id: 'aborted' }],
            [model.capturedAt - 124000, { type: 'user_message', message: 'Run the child task' }],
            [model.capturedAt - 1000, { type: 'turn_aborted', turn_id: 'aborted', reason: 'interrupted' }],
          ] as const)
            reducer.pushLine(JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload }));
          const aborted = reducer.read().turns[0];
          assert.equal(aborted.finished, false);
          assert.equal(aborted.interrupted, true);
          childPage.turns[0] = projectTurn(
            { ...aborted, files: [{ path: '/project/src/child.ts', added: 5, removed: 2, isNew: false, edits: [] }] },
            'child-0',
            { cwd: '/project' },
            [],
            'child',
            new Map(),
          );
        }
        Object.assign(childPage.turns[0], {
          finished: false,
          interrupted: state === 'interrupted',
          error: state === 'failed' ? 'Command failed' : null,
          startedAt: model.capturedAt - 124000,
          endedAt: model.capturedAt - 1000,
        });
        child.pages = [await writer.spool(childPage)];
        const root = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
        model.relationships[0].kind = native ? 'subagent' : 'dispatched';
        model.relationships[0].ownership = 'delegated';
        if (native)
          root.turns[0].agents = [
            {
              key: 'native',
              relationships: ['reader-link'],
              description: 'Native task',
              agentType: null,
              model: null,
              effort: null,
              status: 'launched',
              startedAt: null,
              durationMs: null,
              tokens: null,
              toolUses: null,
              partial: false,
            },
          ];
        model.sessions[0].pages[0] = await writer.spool(root);
        await projectSessionSite(model, writer, { script: '', stylesheet: '' });
        const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
        const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
        const row = native ? card.agents![0] : card.dispatched![0];
        assert.equal(row.state, state);
        assert.equal(row.figures.find((figure) => figure.metric === 'duration')?.compactLabel, '2m');
        assert.equal(row.figures.find((figure) => figure.metric === 'files')?.compactLabel, '1 file');
      } finally {
        await writer.dispose();
      }
    }
  }
});

test('repeated dispatch receipts charge the first chronological turn across spooled pages', async () => {
  for (const separatePages of [false, true]) {
    const writer = await ExportTransaction.create(tempDir('arc-site-dispatch-owner-'));
    try {
      const model = await sessionSiteFixture(writer);
      const root = model.sessions[0];
      const newest = await writer.readSpool<import('./exportdata').ExportPage>(root.pages[0]);
      const oldest = await writer.readSpool<import('./exportdata').ExportPage>(root.pages.at(-1)!);
      const cost = costPartOf({
        model: 'claude-sonnet-4-5',
        provider: null,
        contextWindow: null,
        role: 'main',
        usage: {
          requests: 1,
          input: 100000,
          cacheRead: 0,
          cacheWrite1h: 0,
          cacheWrite5m: 0,
          output: 1000,
          thinking: 0,
        },
      });
      model.sessions[1].numbers.parts = [cost];
      model.relationships[0].kind = 'dispatched';
      model.relationships[0].ownership = 'delegated';
      model.relationships.push({ ...model.relationships[0], key: 'first-dispatch', turn: oldest.turns[0].key });
      oldest.turns[0].relationships = ['first-dispatch'];
      root.pages = separatePages
        ? [await writer.spool(newest), await writer.spool(oldest)]
        : [await writer.spool({ ...newest, turns: [newest.turns[0], oldest.turns[0]] })];
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
      const cards = manifest.sessions[0].pages.flatMap((page) =>
        page.cards!.map((asset) => (data.get(asset.id) as { card: CardView }).card),
      );
      const own = estimateCost(newest.turns[0].usage as import('./transcript').TurnUsage, newest.turns[0].model)!;
      assert.equal(
        cards.find((card) => card.key === 'root-21')!.chips!.find((chip) => chip.metric === 'cost')!.label,
        formatCost(own),
      );
      assert.equal(
        cards.find((card) => card.key === 'root-0')!.chips!.find((chip) => chip.metric === 'cost')!.label,
        formatCost(0.315 + own),
      );
      assert.equal(manifest.stats.root.find((stat) => stat.metric === 'cost')!.dollars, 3);
    } finally {
      await writer.dispose();
    }
  }
});

test('delegated file identities distinguish relative-name collisions and deduplicate physical paths', async () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    vi.stubGlobal('process', { ...process, platform });
    try {
      const files = ['C:/Repo/Src/Shared.ts', 'c:\\repo\\src\\shared.ts', '/one/Src/Shared.ts', 'src/shared.ts'].map(
        (file, index) =>
          projectTurn(
            turn({ files: [{ path: file, added: 1, removed: 0, isNew: false, edits: [] }] }),
            'case',
            { cwd: index < 2 ? 'C:/Repo' : '/one' },
            [],
            'case',
            new Map(),
          ).files[0],
      );
      assert.equal(files[0].identity, files[1].identity, platform);
      assert.equal(files[2].identity === files[3].identity, platform === 'win32', platform);
    } finally {
      vi.unstubAllGlobals();
    }
  }
  for (const kind of ['subagent', 'dispatched'] as const)
    for (const sharedPath of [false, true]) {
      const writer = await ExportTransaction.create(tempDir('arc-site-file-identities-'));
      try {
        const model = await sessionSiteFixture(writer);
        const child = model.sessions[1];
        const original = turn({
          finished: true,
          files: [{ path: '/one/src/shared.ts', added: 3, removed: 1, isNew: false, edits: [] }],
        });
        const captured = projectTurn(original, 'child-0', { cwd: '/one' }, [], 'child', new Map());
        captured.relationships = ['nested-link'];
        child.pages = [await writer.spool({ key: 'child-page', session: 'child', turns: [captured], compactions: [] })];
        const nested = { ...child, key: 'nested', title: 'Nested task' };
        const cwd = sharedPath ? '/one' : '/two';
        const nestedTurn = projectTurn(
          turn({
            finished: true,
            files: [{ path: `${cwd}/src/shared.ts`, added: 7, removed: 2, isNew: false, edits: [] }],
          }),
          'nested-0',
          { cwd },
          [],
          'nested',
          new Map(),
        );
        assert.equal(captured.files[0].identity === nestedTurn.files[0].identity, sharedPath);
        assert.match(captured.files[0].identity!, /^[a-f0-9]{64}$/);
        nested.pages = [
          await writer.spool({ key: 'nested-page', session: 'nested', turns: [nestedTurn], compactions: [] }),
        ];
        model.sessions.push(nested);
        model.relationships[0].kind = kind;
        model.relationships[0].ownership = 'delegated';
        model.relationships.push({
          key: 'nested-link',
          from: 'child',
          to: 'nested',
          kind: 'subagent',
          ownership: 'delegated',
          requestedByReader: false,
          coverage: 'complete',
        });
        const root = model.sessions[0];
        const rootPage = await writer.readSpool<import('./exportdata').ExportPage>(root.pages[0]);
        rootPage.turns[0].files = projectTurn(
          turn({ files: [{ path: '/root/src/shared.ts', added: 2, removed: 1, isNew: false, edits: [] }] }),
          'root',
          { cwd: '/root' },
          [],
          'root',
          new Map(),
        ).files;
        rootPage.turns[0].agents =
          kind === 'subagent'
            ? [
                {
                  key: 'native',
                  relationships: ['reader-link'],
                  description: 'Native task',
                  agentType: null,
                  model: null,
                  effort: null,
                  status: 'completed',
                  startedAt: null,
                  durationMs: null,
                  tokens: null,
                  toolUses: null,
                  partial: false,
                },
              ]
            : [];
        root.pages = [await writer.spool(rootPage)];
        await projectSessionSite(model, writer, { script: '', stylesheet: '' });
        const published = await writer.publish(async () => {});
        const { manifest, data } = exportedSiteData(published.directory);
        const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
        const row = kind === 'subagent' ? card.agents![0] : card.dispatched!.find((row) => row.sessionId === 'child')!;
        const files = row.figures.find((figure) => figure.metric === 'files')!;
        assert.equal(files.compactLabel, sharedPath ? '1 file' : '2 files');
        assert.equal(files.added, 10);
        assert.equal(files.removed, 3);
        assert.deepEqual(files.paths, Array(sharedPath ? 1 : 2).fill('src/shared.ts'));
        const rows = detailRowsFor(card, kind === 'subagent' ? 'agents' : 'dispatched')!;
        const props = (
          DetailRowList({ rows, post: () => {} }).props.children as VNode<Parameters<typeof AgentRow>[0]>[]
        ).find((node) => node.props.agent.sessionId === row.sessionId)!.props;
        const record = agentFigureRecord(files, card.key, props.files!, props.commits!)!();
        assert.equal(record.rows?.kind, 'files');
        if (record.rows?.kind !== 'files') throw new Error('Missing delegated files');
        assert.deepEqual(
          record.rows.files.map((file) => file.added),
          sharedPath ? [10] : [3, 7],
        );
        assert.equal(card.files!.length, kind === 'subagent' ? (sharedPath ? 2 : 3) : 1);
        assert.equal(
          card.chips!.find((chip) => chip.metric === 'files')!.label,
          kind === 'subagent' ? (sharedPath ? '2 files' : '3 files') : '1 file',
        );
        const html = await fs.readFile(published.index, 'utf8');
        const decoded = JSON.stringify([...data.values()]);
        for (const directory of ['/one/', '/two/', '/root/'])
          assert.ok(!html.includes(directory) && !decoded.includes(directory));
      } finally {
        await writer.dispose();
      }
    }
});

test('omitted child file identities and native hydration retain incomplete qualification separately from line counts', async () => {
  for (const kind of ['dispatched', 'native', 'native-captured', 'partial-lines'] as const) {
    const writer = await ExportTransaction.create(tempDir('arc-site-child-file-coverage-'));
    try {
      const model = await sessionSiteFixture(writer);
      const child = model.sessions[1];
      const partialLines = kind === 'partial-lines';
      const original = turn({
        finished: true,
        files: [
          {
            path: '/one/src/kept.ts',
            added: 3,
            removed: 1,
            isNew: false,
            edits: [],
            ...(partialLines ? { countsUnknown: true as const, unknownReason: 'write' as const } : {}),
          },
          ...(!partialLines && kind !== 'native-captured'
            ? [{ path: '/outside/omitted.ts', added: 7, removed: 2, isNew: false, edits: [] }]
            : []),
        ],
      });
      const omissions: import('./exportdata').ExportOmission[] = [];
      const captured = projectTurn(original, 'child-0', { cwd: '/one' }, omissions, 'child', new Map());
      assert.equal(captured.filesComplete, partialLines || kind === 'native-captured');
      if (!partialLines && kind !== 'native-captured') assert.equal(omissions[0].reason, 'external-path');
      child.pages = [await writer.spool({ key: 'child-page', session: 'child', turns: [captured], compactions: [] })];
      const native = kind.startsWith('native');
      model.relationships[0].kind = native ? 'subagent' : 'dispatched';
      model.relationships[0].ownership = 'delegated';
      const root = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
      if (native)
        root.turns[0].agents = [
          {
            key: 'native',
            relationships: ['reader-link'],
            description: 'Native task',
            agentType: null,
            model: null,
            effort: null,
            status: 'completed',
            startedAt: null,
            durationMs: null,
            tokens: null,
            toolUses: null,
            partial: false,
            artifacts: { files: [], commits: [], complete: kind !== 'native-captured' },
          },
        ];
      model.sessions[0].pages[0] = await writer.spool(root);
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
      const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
      const row = native ? card.agents![0] : card.dispatched![0];
      const files = row.figures.find((figure) => figure.metric === 'files')!;
      assert.equal(files.compactLabel, partialLines ? '1 file' : '1+ file');
      assert.equal(files.added, 3);
      assert.equal(files.removed, 1);
      assert.ok(files.record?.footer);
      assert.ok(Array.isArray(files.record.footer) && files.record.footer.length > 0);
    } finally {
      await writer.dispose();
    }
  }
});

test('child and dispatch recorded costs exclude lifetime supplements and retain advisor and compaction usage', async () => {
  for (const extraRecorded of [false, true]) {
    const writer = await ExportTransaction.create(tempDir('arc-site-recorded-cost-'));
    try {
      const model = await sessionSiteFixture(writer);
      const amount = costPartOf({
        role: 'main',
        model: 'claude-sonnet-4-5',
        provider: null,
        contextWindow: null,
        usage: {
          requests: 1,
          input: 100000,
          cacheRead: 0,
          cacheWrite1h: 0,
          cacheWrite5m: 0,
          output: 1000,
          thinking: 0,
        },
      });
      const recorded = extraRecorded ? 0.315 * 3 : 0.315;
      const child = model.sessions[1];
      child.numbers = {
        parts: [
          amount,
          { ...amount, origin: 'claude-cost-state' },
          ...(extraRecorded
            ? [
                { ...amount, origin: 'claude-advisor' as const },
                { ...amount, compactionUsage: true as const },
              ]
            : []),
        ],
        main: { dollars: recorded + 0.315, partial: false },
        delegated: { dollars: 0, partial: false },
        combined: { dollars: recorded + 0.315, partial: false },
        coverage: { usage: 'complete', cost: 'complete' },
      };
      const childPage = await writer.readSpool<import('./exportdata').ExportPage>(child.pages[0]);
      childPage.turns[0].finished = true;
      child.pages = [await writer.spool(childPage)];
      model.relationships[0].kind = 'dispatched';
      model.relationships[0].ownership = 'delegated';
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
      const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
      assert.equal(
        card.dispatched![0].figures.find((figure) => figure.metric === 'cost')?.compactLabel,
        formatCost(recorded),
      );
      const own = estimateCost(childPage.turns[0].usage as import('./transcript').TurnUsage, childPage.turns[0].model)!;
      assert.equal(card.chips!.find((chip) => chip.metric === 'cost')!.label, formatCost(recorded + own));
      assert.equal(manifest.stats.child.find((stat) => stat.metric === 'cost')!.dollars, recorded + 0.315);
    } finally {
      await writer.dispose();
    }
  }
});

// Projects the fixture's one linked row, timed at 150 tok/s, and returns the root card holding it.
async function linkedRateCard(
  kind: 'subagent' | 'dispatched' | 'reader-started',
  agent: 'claude' | 'codex',
  rateModel?: string,
) {
  const writer = await ExportTransaction.create(tempDir('arc-site-linked-rate-'));
  try {
    const model = await sessionSiteFixture(writer);
    const child = model.sessions[1];
    child.agent = agent;
    const childModel = agent === 'claude' ? 'claude-opus-5' : 'gpt-5.5';
    child.numbers = {
      parts: [
        costPartOf({
          role: 'main',
          model: childModel,
          provider: null,
          contextWindow: null,
          usage: { requests: 1, input: 1000, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 300, thinking: 0 },
        }),
      ],
      main: { dollars: 0.1, partial: false },
      delegated: { dollars: 0, partial: false },
      combined: { dollars: 0.1, partial: false },
      coverage: { usage: 'complete', cost: 'complete' },
    };
    const childPage = await writer.readSpool<import('./exportdata').ExportPage>(child.pages[0]);
    Object.assign(childPage.turns[0], {
      finished: true,
      model: childModel,
      outputRate: { output: 300, milliseconds: 2000 },
      outputRateModel: rateModel ?? childModel,
      ...(agent === 'claude' ? { outputRateBasis: 'request' } : {}),
    });
    child.pages = [await writer.spool(childPage)];
    model.relationships[0].kind = kind;
    model.relationships[0].ownership = kind === 'reader-started' ? 'navigation' : 'delegated';
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
    const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
    const rows = [...(card.agents ?? []), ...(card.dispatched ?? [])];
    assert.ok(
      rows.some((row) => row.sessionId === 'child'),
      JSON.stringify(rows),
    );
    return JSON.stringify(rows);
  } finally {
    await writer.dispose();
  }
}

// The closing sentence of a row's speed title names the kind of row.
const rowTimedSentence = {
  subagent: 'Only this subagent is timed.',
  dispatched: 'Only this dispatched session is timed.',
  'reader-started': 'Only this session is timed.',
} as const;

test('an exported Dispatched Claude row shows the speed its request-timed turns measure', async () => {
  const rows = await linkedRateCard('dispatched', 'claude');
  assert.match(rows, /150\.0 tok\/s/);
  assert.ok(
    rows.includes('Measured model: claude-opus-5. Only this dispatched session is timed. Usage totals include'),
    rows,
  );
});

test('an exported Reader-started Claude row shows no speed from request-timed child turns', async () => {
  assert.doesNotMatch(await linkedRateCard('reader-started', 'claude'), /tok\/s/);
});

test('an exported Codex row of every relationship kind keeps its measured speed', async () => {
  for (const kind of ['subagent', 'dispatched', 'reader-started'] as const) {
    const rows = await linkedRateCard(kind, 'codex');
    assert.match(rows, /150\.0 tok\/s/, kind);
    assert.ok(
      rows.includes(`Measured model: gpt-5.5. ${rowTimedSentence[kind]} Usage totals include any delegated work.`),
      kind,
    );
  }
});

test('an exported Claude row drops a speed measured on an overlong model name', async () => {
  const rateModel = 'claude-opus-5'.padEnd(513, 'x');
  for (const kind of ['subagent', 'dispatched'] as const)
    assert.doesNotMatch(await linkedRateCard(kind, 'claude', rateModel), /tok\/s/, kind);
});

test('an exported Claude subagent row shows the speed its request-timed turns measure', async () => {
  const writer = await ExportTransaction.create(tempDir('arc-site-subagent-rate-'));
  try {
    const model = await sessionSiteFixture(writer);
    model.sessions[0].agent = 'claude';
    const child = model.sessions[1];
    child.agent = 'claude';
    const part = costPartOf({
      role: 'main',
      model: 'claude-opus-5',
      provider: null,
      contextWindow: null,
      usage: { requests: 1, input: 1000, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 300, thinking: 0 },
    });
    child.numbers = {
      parts: [part],
      main: { dollars: 0.1, partial: false },
      delegated: { dollars: 0, partial: false },
      combined: { dollars: 0.1, partial: false },
      coverage: { usage: 'complete', cost: 'complete' },
    };
    const childPage = await writer.readSpool<import('./exportdata').ExportPage>(child.pages[0]);
    Object.assign(childPage.turns[0], {
      finished: true,
      model: 'claude-opus-5',
      outputRate: { output: 300, milliseconds: 2000 },
      outputRateModel: 'claude-opus-5',
      outputRateBasis: 'request',
    });
    child.pages = [await writer.spool(childPage)];
    const root = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
    model.relationships[0].kind = 'subagent';
    model.relationships[0].ownership = 'delegated';
    root.turns[0].agents = [
      {
        key: 'native',
        relationships: [model.relationships[0].key],
        description: 'Native task',
        agentType: null,
        model: null,
        effort: null,
        status: 'completed',
        startedAt: null,
        durationMs: null,
        tokens: null,
        toolUses: null,
        partial: false,
      },
    ];
    model.sessions[0].pages[0] = await writer.spool(root);
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
    const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
    const cost = card.agents![0].figures.find((figure) => figure.metric === 'cost');
    // The speed sits in the Output row's title.
    const record = cost?.record as { cost?: { tabs: { parts: { rows: { label: string; title: string }[] }[] }[] } };
    const output = record?.cost?.tabs[0].parts[0].rows.find((row) => row.label === 'Output');
    assert.match(output?.title ?? '', /\n150\.0 tok\/s\. /, JSON.stringify(cost));
    assert.match(output?.title ?? '', /Request time includes the wait for the first response event/);
  } finally {
    await writer.dispose();
  }
});

test('an exported Claude turn keeps the interval that timed its output speed', () => {
  const original = turn({
    agent: 'claude',
    usage: { requests: 1, input: 0, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 300, thinking: 0 },
    outputRate: { output: 300, milliseconds: 2000 },
    outputRateModel: 'claude-opus-5',
    outputRateBasis: 'request',
  });
  const restored = exportTurn(
    projectTurn(original, 'turn', { cwd: '/project' }, [], 'root', new Map()),
    'claude',
    'root',
  );
  const speed = (card: ReturnType<typeof toCard>) =>
    card.chips.find((chip) => chip.metric === 'rate')?.detailList?.entries.find((entry) => entry.label === 'Output')
      ?.lines?.[0];
  assert.deepEqual(speed(toCard(restored, false, 200_000)), speed(toCard(original, false, 200_000)));
  assert.match(JSON.stringify(speed(toCard(restored, false, 200_000))), /Request time includes the wait/);
});

test('an exported Claude turn draws no speed timed another way than by its request', () => {
  const original = turn({
    agent: 'claude',
    usage: { requests: 1, input: 0, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 300, thinking: 0 },
    outputRate: { output: 300, milliseconds: 5 },
    outputRateModel: 'claude-opus-5',
  });
  const saved = projectTurn(original, 'turn', { cwd: '/project' }, [], 'root', new Map());
  for (const outputRateBasis of ['stream' as const, undefined]) {
    const restored = exportTurn({ ...saved, outputRateBasis }, 'claude', 'root');
    assert.equal(
      toCard(restored, false, 200_000).chips.find((chip) => chip.metric === 'rate'),
      undefined,
      outputRateBasis,
    );
  }
});

test('an exported subagent row keeps the warning sign on its dollars', () => {
  const low = {
    requests: 6,
    input: 300_000,
    cacheRead: 100_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    output: 300,
    thinking: 0,
  };
  const production = toCard(
    turn({
      agents: [
        {
          id: 'child',
          description: 'Audit the parser',
          agentType: 'Explore',
          model: 'claude-sonnet-5',
          effort: null,
          spend: [{ model: 'claude-sonnet-5', usage: low }],
          spendFound: true,
          spendPartial: false,
          durationMs: 60_000,
          tokens: null,
          toolUses: null,
          status: 'completed',
        },
      ],
    }),
    false,
    200_000,
  );
  const figure = exportCard(production).agents![0].figures.find((held) => held.metric === 'cost')!;
  assert.deepEqual(figure.warnings, ['low-cache']);
});

test('exported turn figures retain production records, warnings and counted partial lines', () => {
  for (const agent of ['claude', 'codex'] as const) {
    const original = turn({
      agent,
      files: [
        {
          path: '/project/src/change.ts',
          added: 9,
          removed: 4,
          isNew: false,
          edits: [],
          countsUnknown: true,
          unknownReason: 'write',
        },
      ],
      usage: {
        requests: 6,
        input: 0,
        cacheRead: 0,
        cacheWrite1h: 2_000_000,
        cacheWrite5m: 0,
        output: 300,
        thinking: 0,
      },
      contextTokens: 34_000,
      contextWindow: 200_000,
      outputRate: { output: 300, milliseconds: 2000 },
      outputRateBasis: 'request',
      agents: [
        subagent({
          durationMs: 123_000,
          spendFound: true,
          spend: [
            {
              model: 'claude-sonnet-4-5',
              usage: {
                requests: 1,
                input: 100_000,
                cacheRead: 0,
                cacheWrite1h: 0,
                cacheWrite5m: 0,
                output: 1000,
                thinking: 0,
              },
            },
          ],
        }),
      ],
    });
    const captured = projectTurn(original, 'turn', { cwd: '/project' }, [], 'root', new Map());
    assert.equal(captured.files[0].added, 9);
    assert.equal(captured.files[0].removed, 4);
    assert.equal(captured.files[0].reason, 'write');
    const restored = exportTurn(captured, agent, 'root');
    const production = toCard(
      { ...original, files: original.files.map((file) => ({ ...file, path: 'src/change.ts' })) },
      false,
      200_000,
    );
    const card = exportCard(toCard(restored, false, 200_000));
    assert.deepEqual(JSON.parse(JSON.stringify(card.chips)), JSON.parse(JSON.stringify(exportCard(production).chips)));
    for (const metric of ['cost', 'files', 'context', 'rate', 'agents']) {
      const chip = card.chips!.find((chip) => chip.metric === metric)!;
      assert.ok(chip.detailList?.entries, metric);
      assert.deepEqual(chip.detailList, production.chips.find((chip) => chip.metric === metric)!.detailList);
    }
    const files = card.chips!.find((chip) => chip.metric === 'files')!;
    assert.equal(files.added, 9);
    assert.equal(files.removed, 4);
    assert.ok(files.detailList!.footer?.some((line) => line.includes('partial')));
    const child = card.agents![0];
    assert.equal(child.figures.find((figure) => figure.metric === 'duration')?.compactLabel, '2m');
    assert.equal(child.figures.find((figure) => figure.metric === 'cost')?.compactLabel, '$0.32');
    assert.deepEqual(
      JSON.parse(JSON.stringify(child.figures)),
      JSON.parse(JSON.stringify(production.agents[0].figures)),
    );
  }
  const warningUsage = {
    requests: 6,
    input: 0,
    cacheRead: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    output: 300,
    thinking: 0,
  };
  const warned = exportCard(
    toCard(
      turn({
        model: 'claude-opus-5-5',
        usage: warningUsage,
        usageParts: [
          {
            model: 'claude-opus-5-5',
            provider: null,
            contextWindow: 1_000_000,
            contextBand: null,
            inferenceClass: null,
            serviceTier: null,
            usage: warningUsage,
          },
        ],
      }),
      false,
      200_000,
    ),
  ).chips!.find((chip) => chip.metric === 'cost')!;
  assert.ok(warned.warnings?.length);
});

test('linked Subagents and Dispatched rows retain recorded child cost and duration without repeated delegated totals', async () => {
  for (const kind of ['subagent', 'dispatched', 'printed', 'native-codex'] as const) {
    const writer = await ExportTransaction.create(tempDir('arc-site-child-figures-'));
    try {
      const model = await sessionSiteFixture(writer);
      const childSession = model.sessions[1];
      childSession.agent = kind === 'native-codex' ? 'codex' : 'claude';
      const childPage = await writer.readSpool<import('./exportdata').ExportPage>(childSession.pages[0]);
      const child = childPage.turns[0];
      child.finished = true;
      child.startedAt = model.capturedAt - 124_000;
      child.endedAt = model.capturedAt - 1000;
      const amount = {
        ...demoSessionCostParts('arc-demo-review')[0],
        role: 'main' as const,
        model: 'claude-sonnet-4-5',
        usage: {
          requests: 1,
          input: 100_000,
          cacheRead: 0,
          cacheWrite1h: 0,
          cacheWrite5m: 0,
          output: 1000,
          thinking: 0,
        },
      };
      childSession.numbers = {
        parts: [costPartOf(amount), costPartOf({ ...amount, role: 'delegated' }, 'nested')],
        main: { dollars: 0.315, partial: false },
        delegated: { dollars: 0.315, partial: false },
        combined: { dollars: 0.63, partial: false },
        coverage: { usage: 'complete', cost: 'complete' },
      };
      childSession.pages = [await writer.spool(childPage)];
      const root = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
      root.turns[0].startedAt = model.capturedAt - 180_000;
      root.turns[0].agents =
        kind !== 'dispatched'
          ? [
              {
                key: 'native',
                relationships: ['reader-link'],
                description: 'Native task',
                agentType: kind === 'printed' ? 'claude-cli' : null,
                ...(kind === 'printed' ? { spend: [costPartOf(amount)], spendFound: true } : {}),
                model: kind === 'native-codex' ? 'gpt-5.4' : null,
                effort: null,
                status: 'completed',
                startedAt: null,
                durationMs: null,
                tokens: null,
                toolUses: null,
                partial: kind !== 'printed',
              },
            ]
          : [];
      model.relationships[0].kind = kind === 'printed' ? 'dispatched' : kind === 'native-codex' ? 'subagent' : kind;
      model.relationships[0].ownership = 'delegated';
      if (kind === 'dispatched') {
        model.relationships.push({ ...model.relationships[0], key: 'same-dispatch' });
        root.turns[0].relationships.push('same-dispatch');
      }
      model.sessions[0].pages[0] = await writer.spool(root);
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
      const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
      const row = kind === 'subagent' || kind === 'native-codex' ? card.agents![0] : card.dispatched![0];
      if (kind === 'native-codex')
        assert.equal(
          row.model,
          toCard(turn({ agents: [subagent({ model: 'gpt-5.4' })] }), false, model.capturedAt).agents[0].model,
        );
      assert.equal(row.figures.find((figure) => figure.metric === 'cost')?.compactLabel, '$0.63');
      assert.equal(row.figures.find((figure) => figure.metric === 'duration')?.compactLabel, '2m');
      assert.equal(row.sessionId, 'child');
      assert.ok(row.figures.find((figure) => figure.metric === 'cost')?.record);
      assert.equal(
        card.chips!.find((chip) => chip.metric === 'cost')!.label,
        formatCost(0.63 + estimateCost(root.turns[0].usage as import('./transcript').TurnUsage, root.turns[0].model)!),
      );
      assert.equal(manifest.stats.root.find((stat) => stat.metric === 'cost')!.dollars, 3);
    } finally {
      await writer.dispose();
    }
  }
});

test('an exported page names a model outside the family pattern with the display name the window held', async () => {
  const writer = await ExportTransaction.create(tempDir('arc-site-model-labels-'));
  try {
    const model = await sessionSiteFixture(writer);
    const root = model.sessions[0];
    const page = await writer.readSpool<import('./exportdata').ExportPage>(root.pages[0]);
    page.turns[0].model = 'claude-fable-5-1';
    root.pages[0] = await writer.spool(page);
    const usage = {
      requests: 2,
      input: 1000,
      cacheRead: 0,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheWrite30m: 0,
      output: 30,
      thinking: 0,
    };
    root.numbers = {
      parts: [costPartOf({ role: 'main', model: 'claude-fable-5-1', provider: null, contextWindow: null, usage })],
      main: { dollars: 2, partial: false },
      delegated: { dollars: 0, partial: false },
      combined: { dollars: 2, partial: false },
      coverage: { usage: 'complete', cost: 'complete' },
    };
    await projectSessionSite(
      model,
      writer,
      { script: '', stylesheet: '' },
      new Map([['claude-fable-5-1', 'Fable 5.1']]),
    );
    const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
    type CostDetail = { detailList: { cost: { sections: { detail?: string }[] } } };
    const cost = manifest.stats.root.find((stat) => stat.metric === 'cost') as unknown as CostDetail;
    assert.equal(cost.detailList.cost.sections[0].detail, 'Fable 5.1');
    const card = manifest.sessions[0].pages
      .flatMap((sitePage) => sitePage.cards ?? [])
      .map((asset) => (data.get(asset.id) as { card: CardView }).card)
      .find((candidate) => candidate.key === page.turns[0].key);
    const turnCost = card?.chips?.find((chip) => chip.metric === 'cost') as unknown as CostDetail;
    assert.equal(turnCost.detailList.cost.sections[0].detail, 'Fable 5.1');
  } finally {
    await writer.dispose();
  }
});

test('a saved session keeps subagent wait usage and the cached input reads of its measured turn', async () => {
  const writer = await ExportTransaction.create(tempDir('arc-site-wait-share-'));
  try {
    const model = await sessionSiteFixture(writer);
    const usage = (requests: number, input: number) => ({
      requests,
      input,
      cacheRead: 0,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheWrite30m: 0,
      output: 0,
      thinking: 0,
    });
    // claude-sonnet-5 input costs $2 per million tokens.
    const part = costPartOf({
      role: 'main',
      model: 'claude-sonnet-5',
      provider: null,
      contextWindow: null,
      usage: usage(20, 2_000_000),
      waits: { requests: 5, timedOut: 2, usage: usage(5, 1_000_000) },
    });
    assert.deepEqual(part.waits, { requests: 5, timedOut: 2, usage: usage(5, 1_000_000) });
    model.sessions[0].numbers = {
      parts: [part],
      main: { dollars: 4, partial: false },
      delegated: { dollars: 0, partial: false },
      combined: { dollars: 4, partial: false },
      coverage: { usage: 'complete', cost: 'complete' },
    };
    const session = model.sessions[0];
    const cached = { ...usage(1, 0), cacheRead: 1_000_000 };
    const measured = turn({ startedAt: 1_000, endedAt: 2_000, contextTokens: 200_000, usage: cached });
    const waiting = turn({ startedAt: 3_000, endedAt: 3_000, contextTokens: 0, finished: false });
    const turns = [
      projectTurn(measured, 'measured', {}, [], session.key, new Map()),
      projectTurn(waiting, 'waiting', {}, [], session.key, new Map()),
    ];
    session.pages = [await writer.spool({ key: 'page', session: session.key, turns, compactions: [] })];
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest } = exportedSiteData((await writer.publish(async () => {})).directory);
    const cost = manifest.stats[model.sessions[0].key].find((stat) => stat.metric === 'cost') as unknown as {
      detailList: { entries: { label: string; lines?: unknown[] }[] };
    };
    assert.deepEqual(cost.detailList.entries[0], {
      label:
        "Waiting on subagents took 50% of the main agent's cost: $2.00 of $4.00 went to 5 waits, 2 of them timed out",
      warning: true,
    });
    // The newest turn waits, so the line prices the measured turn before it.
    const contextStat = manifest.stats[session.key].find((stat) => stat.metric === 'context')!;
    assert.match(String(contextStat.detail), /^Latest turn cached input reads: \$0\.50$/m);
  } finally {
    await writer.dispose();
  }
});

test('nested child artifacts and unavailable or unfinished figures retain their qualifications', async () => {
  for (const unfinished of [true, false]) {
    const writer = await ExportTransaction.create(tempDir('arc-site-nested-figures-'));
    try {
      const model = await sessionSiteFixture(writer);
      const child = model.sessions[1];
      const childPage = await writer.readSpool<import('./exportdata').ExportPage>(child.pages[0]);
      childPage.turns[0].finished = !unfinished;
      childPage.turns[0].files = [{ path: 'child.ts', added: 3, removed: 1, isNew: false, reason: null }];
      childPage.turns[0].relationships = ['nested-link'];
      child.pages = [await writer.spool(childPage)];
      const nested = { ...child, key: 'nested', title: 'Nested task', numbers: { ...child.numbers, parts: [] } };
      const nestedPage = structuredClone(childPage);
      nestedPage.session = 'nested';
      nestedPage.turns[0].key = 'nested-0';
      nestedPage.turns[0].finished = true;
      nestedPage.turns[0].relationships = [];
      nestedPage.turns[0].files = [{ path: 'nested.ts', added: 7, removed: 2, isNew: false, reason: null }];
      nested.pages = [await writer.spool(nestedPage)];
      model.sessions.push(nested);
      model.relationships.push({
        key: 'nested-link',
        from: 'child',
        to: 'nested',
        kind: 'subagent',
        ownership: 'delegated',
        requestedByReader: false,
        coverage: 'complete',
        turn: childPage.turns[0].key,
      });
      model.relationships[0].kind = 'dispatched';
      model.relationships[0].ownership = 'delegated';
      const unknown = costPartOf({
        role: 'main',
        model: 'unknown-model',
        provider: null,
        contextWindow: null,
        usage: { requests: 1, input: 1000, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 2000, thinking: 0 },
      });
      child.numbers = {
        parts: [unknown],
        main: { dollars: null, partial: true },
        delegated: { dollars: null, partial: true },
        combined: { dollars: null, partial: true },
        coverage: { usage: 'partial', cost: 'unpriced' },
      };
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
      const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
      const row = card.dispatched!.find((row) => row.sessionId === 'child')!;
      assert.equal(row.state, unfinished ? 'open' : 'done');
      assert.equal(
        row.figures.some((figure) => figure.metric === 'cost'),
        false,
      );
      assert.equal(
        row.figures.find((figure) => figure.metric === 'tokens')?.compactLabel,
        unfinished ? '3k+ tokens' : '3k tokens',
      );
      if (unfinished) {
        const footer = row.figures.find((figure) => figure.metric === 'tokens')?.record?.footer;
        assert.ok(Array.isArray(footer) && footer.length > 0);
      }
      const paths = row.figures.find((figure) => figure.metric === 'files')?.paths;
      if (unfinished) assert.equal(paths, undefined);
      else {
        assert.deepEqual(paths, ['child.ts', 'nested.ts']);
        assert.equal(row.figures.find((figure) => figure.metric === 'files')?.added, 10);
      }
      const missing = card.dispatched!.find((row) => !row.sessionId)!;
      assert.deepEqual(missing.figures, []);
      assert.match(missing.description, /Arc could not find the linked session\./);
    } finally {
      await writer.dispose();
    }
  }
});

test('an exported compaction that finished inside a Claude turn is placed below that turn', async () => {
  const writer = await ExportTransaction.create(tempDir('arc-site-held-compaction-'));
  try {
    const model = await sessionSiteFixture(writer);
    const session = model.sessions[0];
    const at = model.capturedAt - 600_000;
    const turns = [
      ['later', at + 200_000, at + 210_000],
      ['holder', at, at + 100_000],
    ] as const;
    session.pages = [
      await writer.spool({
        key: 'page',
        session: session.key,
        turns: turns.map(([key, startedAt, endedAt]) =>
          projectTurn(turn({ startedAt, endedAt }), key, {}, [], session.key, new Map()),
        ),
        compactions: [projectCompaction(compaction({ at: at + 50_000, trigger: 'manual' }), 'held')],
      }),
    ];
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest } = exportedSiteData((await writer.publish(async () => {})).directory);
    assert.deepEqual(manifest.sessions[0].pages[0].keys, ['later', 'holder', 'held']);
  } finally {
    await writer.dispose();
  }
});

test('serialized compactions keep their timestamp and only recorded summaries', async () => {
  const writer = await ExportTransaction.create(tempDir('arc-site-compaction-'));
  try {
    const model = await sessionSiteFixture(writer);
    const page = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
    const at = model.capturedAt - 120_000;
    page.compactions = ['', 'Recorded carryover'].map((summary, index) =>
      projectCompaction(compaction({ at: at + index, summary }), `compact-${index}`),
    );
    model.sessions[0].pages[0] = await writer.spool(page);
    model.sessions[0].archived = true;
    model.sessions[1].agentRun = true;
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
    const cards = [...data.values()].map((value) => (value as { card: CardView }).card);
    const empty = cards.find((card) => card.key === 'compact-0')!;
    const real = cards.find((card) => card.key === 'compact-1')!;
    assert.equal(empty.at, at);
    assert.equal(empty.relative, '2 mins ago');
    assert.equal(empty.summaryHtml, '');
    assert.equal(real.at, at + 1);
    assert.match(real.summaryHtml!, /Recorded carryover/);
    assert.equal(manifest.rail.find((row) => row.id === 'root')!.archived, true);
    assert.equal(manifest.rail.find((row) => row.id === 'child')!.agentRun, true);
    assert.deepEqual(
      railBuckets(manifest.rail, model.capturedAt).buckets.map((bucket) => bucket.id),
      ['agent', 'archived'],
    );
  } finally {
    await writer.dispose();
  }
});

test('captured Date retains constructor arity and local calendar boundaries', async () => {
  const host = await fs.readFile(path.join(__dirname, 'webview', 'export-host.ts'), 'utf8');
  const clock = host.slice(host.indexOf('const RealDate = Date;'), host.indexOf('const archived ='));
  const capturedAt = Date.parse('2026-11-02T18:00:00Z');
  const sandbox = { Date, window: { Date }, catalog: { capturedAt } };
  runInNewContext(clock, sandbox);
  const CapturedDate = sandbox.window.Date;
  assert.equal(new CapturedDate().getTime(), capturedAt);
  assert.equal(CapturedDate.now(), capturedAt);
  assert.equal(CapturedDate(), new Date(capturedAt).toString());
  const cases = [
    [undefined],
    [null],
    ['invalid'],
    [123],
    ['2026-10-09T12:00:00Z'],
    [new Date(123)],
    [2026, 9],
    [2026, 9, 9],
    [2026, 9, 9, undefined],
    [2026, 9, 9, 12, 34, 56, 789],
  ];
  for (const args of cases)
    assert.equal(Reflect.construct(CapturedDate, args).getTime(), Reflect.construct(Date, args).getTime());
  assert.equal(CapturedDate.parse('2026-10-09'), Date.parse('2026-10-09'));
  assert.equal(CapturedDate.UTC(2026, 9, 9), Date.UTC(2026, 9, 9));
  assert.ok(new CapturedDate(123) instanceof Date);
  for (const timezone of ['America/Chicago', 'Pacific/Auckland', 'UTC']) {
    const previous = process.env.TZ;
    try {
      process.env.TZ = timezone;
      const day = new Date(capturedAt);
      const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
      const yesterday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1).getTime();
      const rows = [start, start - 1, yesterday - 1, start - 12 * 86400_000].map((at) => ({
        at,
        archived: false,
        pinnedTop: false,
        current: false,
      }));
      const bucket = runInNewContext(`(${railBuckets.toString()})(rows, now)`, {
        Date: CapturedDate,
        rows,
        now: capturedAt,
      });
      assert.deepEqual(
        Array.from(bucket.buckets, (value: { id: string }) => value.id),
        ['today', 'yesterday', 'week', 'older'],
      );
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  }
});

test('export site projection retains advisor origins in child cost and cache detail', () => {
  const advisor = {
    model: 'claude-sonnet-5-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usageOrigin: 'claude-advisor' as const,
    usage: { requests: 1, input: 44_807, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 492, thinking: 0 },
  };
  const original = turn({
    agents: [subagent({ model: advisor.model, spend: [{ ...advisor, usageParts: [advisor] }] })],
  });
  const saved = projectTurn(original, 'turn', { cwd: '/project' }, [], 'root', new Map());
  saved.agents[0].spend = [costPartOf({ ...advisor, role: 'delegated' })];
  const restored = exportTurn(saved, 'claude', 'root');
  assert.equal(restored.agents[0].spend[0].usageParts?.[0].usageOrigin, 'claude-advisor');
  const originalCost = toCard(original, false, 1).chips.find((chip) => chip.metric === 'cost')!;
  const restoredCost = toCard(restored, false, 1).chips.find((chip) => chip.metric === 'cost')!;
  assert.equal(restoredCost.label, originalCost.label);
  assert.deepEqual(restoredCost.detailList, originalCost.detailList);
  assert.doesNotMatch(restoredCost.detail, /of input|avg input|Average input per request/);
});

test('a saved turn names the Bedrock regions of its own usage and of its linked subagent', async () => {
  const part = (bedrockProfile?: string) =>
    costPartOf({
      model: 'claude-sonnet-5',
      provider: null,
      contextWindow: null,
      inferenceClass: 'bedrock-regional',
      ...(bedrockProfile ? { bedrockProfile } : {}),
      usage: { requests: 1, input: 500_000, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 0, thinking: 0 },
    });
  // The last entry is the row of the linked subagent. A reader-started row and a Codex turn have none.
  for (const [profiles, label, row, kind = 'subagent', turnAgent = 'claude'] of [
    [['us', 'us'], 'Bedrock US +10%', 'Bedrock US +10%'],
    [['eu', 'eu'], 'Bedrock US and EU +10%', 'Bedrock EU +10%'],
    [['us', 'eu'], 'Bedrock regions +10%', 'Bedrock regions +10%'],
    [['us', 'us'], 'Bedrock US +10%', undefined, 'reader-started'],
    [['us', 'us'], undefined, undefined, 'subagent', 'codex'],
    [['us', 'us'], 'Bedrock regions +10%', 'Bedrock US +10%', 'dispatched'],
    [['us', 'us'], undefined, undefined, 'dispatched', 'codex'],
  ] as const) {
    const writer = await ExportTransaction.create(tempDir('arc-site-bedrock-regions-'));
    try {
      const model = await sessionSiteFixture(writer);
      const [root, child] = model.sessions;
      child.agent = 'claude';
      // The child's session total names no region. Its turns do.
      child.numbers.parts = [part(), part()];
      const childPage = await writer.readSpool<import('./exportdata').ExportPage>(child.pages[0]);
      childPage.turns[0].usageParts = profiles.map(part);
      child.pages = [await writer.spool(childPage)];
      const page = await writer.readSpool<import('./exportdata').ExportPage>(root.pages[0]);
      const { agents } = projectTurn(turn({ agents: [subagent({})] }), 'turn', {}, [], 'root', new Map());
      Object.assign(page.turns[0], {
        usageParts: [part('us')],
        agents: [{ ...agents[0], relationships: ['reader-link'] }],
      });
      root.pages[0] = await writer.spool(page);
      Object.assign(model.relationships[0], {
        kind,
        ownership: kind === 'reader-started' ? 'navigation' : 'delegated',
      });
      root.agent = turnAgent;
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
      const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
      const linked = [...(card.agents ?? []), ...(card.dispatched ?? [])]
        .flatMap((held) => held.figures)
        .filter((figure) => figure.metric === 'cost')
        .at(-1) as unknown as {
        record: { cost: { included: { label: string }[] } };
      };
      assert.deepEqual(
        linked.record.cost.included.map((held) => held.label),
        row ? [row] : [],
      );
      const cost = card.chips!.find((chip) => chip.metric === 'cost') as unknown as {
        label: string;
        detailList: { cost: { included: { label: string; value: string }[] } };
      };
      const { included } = cost.detailList.cost;
      assert.deepEqual(
        included.map((held) => held.label),
        label ? [label] : [],
      );
      if (kind !== 'subagent' || turnAgent !== 'claude') continue;
      assert.equal(cost.label, '$3.30');
      assert.deepEqual(
        included.map((held) => held.value),
        ['$0.30'],
      );
    } finally {
      await writer.dispose();
    }
  }
});

test('exported turn cost parts retain recorded compactions across request bands', () => {
  const usage = { requests: 1, input: 1000, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 0, thinking: 0 };
  const original = turn({
    agent: 'codex',
    usageParts: [
      {
        model: 'gpt-5.4',
        provider: 'openai',
        contextWindow: null,
        contextBand: null,
        inferenceClass: null,
        serviceTier: null,
        compactionUsage: true,
        usage: { ...usage, byContextBand: { short: usage } },
      },
    ],
  });
  const parts = costPartsOf(original.usageParts![0]);
  assert.equal(parts[0].compactionUsage, true);
  assert.equal(parts[0].estimated, false);
  const exported = projectTurn(original, 'recorded-turn', { cwd: '/project' }, [], 'session', new Map());
  assert.equal(exportTurn(exported, 'codex', 'session').usageParts![0].compactionUsage, true);
  delete exported.usageParts[0].compactionUsage;
  const legacy = exportTurn(exported, 'codex', 'session').usageParts![0];
  assert.equal(legacy.compactionUsage, undefined);
  assert.equal(legacy.compactionEstimate, undefined);
});

test('linked Claude usage parts retain exact dollars through exported turns', () => {
  const original = turn({
    agent: 'codex',
    usageParts: [
      {
        model: 'claude-opus-5',
        provider: null,
        contextWindow: 1_000_000,
        contextBand: null,
        inferenceClass: null,
        serviceTier: null,
        linkedInvocationId: 'printed-result',
        requestCountExact: false,
        usage: {
          requests: 1,
          input: 1_000_000,
          cacheRead: 0,
          cacheWrite1h: 0,
          cacheWrite5m: 0,
          output: 0,
          thinking: 0,
        },
      },
    ],
  });
  const exported = projectTurn(original, 'linked-turn', { cwd: '/project' }, [], 'session', new Map());
  const restored = exportTurn(exported, 'codex', 'session');
  assert.equal(restored.usageParts![0].requestCountExact, false);
  const cost = exportCard(toCard(restored, false, 1)).chips!.find((stat) => stat.metric === 'cost')!;
  assert.equal(cost.label, toCard(original, false, 1).chips.find((stat) => stat.metric === 'cost')!.label);
  assert.ok(!cost.label.endsWith('+'));
  assert.doesNotMatch(String(cost.detail), /usage.*incomplete|may be low/i);
  for (const [model, label] of [
    ['claude-opus-5-6', '$4.00'],
    ['claude-sonnet-5-6', '$2.00'],
  ] as const) {
    const current = turn({ agent: 'codex', usageParts: [{ ...original.usageParts![0], model }] });
    const saved = projectTurn(current, 'current-turn', { cwd: '/project' }, [], 'session', new Map());
    const card = exportCard(toCard(exportTurn(saved, 'codex', 'session'), false, 1));
    assert.equal(card.chips!.find((stat) => stat.metric === 'cost')!.label, label, model);
  }
  original.usageParts!.push({
    model: 'gpt-5.4',
    provider: 'openai',
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    incomplete: true,
    requestCountExact: false,
    usage: { requests: 1, input: 0, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 0, thinking: 0 },
  });
  const incomplete = projectTurn(original, 'incomplete-turn', { cwd: '/project' }, [], 'session', new Map());
  const partial = exportCard(toCard(exportTurn(incomplete, 'codex', 'session'), false, 1)).chips!.find(
    (stat) => stat.metric === 'cost',
  )!;
  assert.equal(partial.label, `${cost.label}+`);
  assert.match(String(partial.detail), /usage record incomplete/);
});

test('exported cards retain heading identity and response link labels without live session navigation', () => {
  const summary = '[Claude cache controls](arc-session:7390194c-8fea-4b6d-80be-e7e8c7684426)';
  const card = exportCard(toCard(turn({ summary }), false, 1));
  assert.match(card.summaryHtml ?? '', /Claude cache controls/);
  assert.doesNotMatch(card.summaryHtml ?? '', /arc-session:|<a|data-link/);
  assert.equal(card.headingAgent, null);
  const codex = exportCard(toCard(turn({ agent: 'codex', model: 'gpt-5.6-sol' }), false, 1));
  assert.equal(codex.headingAgent, null);
  assert.equal(codex.agent, 'Codex');
  assert.equal(exportCard(toCard(turn({ agent: 'codex', model: null }), false, 1)).headingAgent, 'Codex');
  assert.equal(exportCard(toCompactionCard(compaction(), 1)).headingAgent, null);
});

test('export citations preserve source bodies and identify every response surface without file actions', () => {
  const file = process.platform === 'win32' ? 'C:/outside/report%20.csv#L10' : '/outside/report%20.csv#L10';
  const source = `:codex-file-citation{path='${file}' purpose=output}`;
  const original = turn({
    summary: source,
    answers: [{ text: 'Earlier ' + source, at: 2, stepsBefore: 0 }],
    updates: [
      { sourceId: 'commentary', kind: 'commentary', text: source, at: 3, stepsBefore: 0, status: 'done' },
      { sourceId: 'reasoning', kind: 'reasoning', text: source, at: 4, stepsBefore: 0, status: 'done' },
    ],
  });
  const card = exportCard(toCard(original, false, 1));
  // The response, each listed reply and the whole messages in Activity are the surfaces that a reader sees.
  const surfaces = [
    card.summaryHtml,
    ...card.replies!.filter((reply) => reply.part !== 'summary').map((reply) => reply.summaryHtml),
    ...card.activity!.filter((row) => row.kind === 'message' && !row.brief).map((row) => row.summaryHtml),
  ];
  assert.deepEqual(
    card.replies!.map((reply) => reply.part),
    ['answer:0', 'summary'],
  );
  assert.deepEqual(
    card.activity!.filter((row) => row.kind === 'message').map((row) => [row.messageKind, !!row.brief]),
    [
      ['answer', true],
      ['commentary', false],
    ],
  );
  for (const html of surfaces) {
    assert.ok(html?.includes(`Output: ${file}`), html);
    assert.doesNotMatch(html ?? '', /<a|data-link|<button|codex-file-citation/);
  }
  assert.equal(card.summary, source);
  assert.equal(original.answers[0].text, 'Earlier ' + source);
  assert.equal(card.saidMessages!.find((message) => message.kind === 'commentary')!.text, source);
});

test('a saved page of an open Codex turn lists its final answer, with inert images and links', async () => {
  const endings = [
    [{}, 'The final answer.'],
    [{ error: 'The model is at capacity.\nTry again later.' }, 'The model is at capacity.'],
    [{ interrupted: true }, 'Stopped by you before it answered.'],
  ] as const;
  for (const [ending, headline] of endings) {
    const writer = await ExportTransaction.create(tempDir('arc-site-replies-'));
    try {
      const model = await sessionSiteFixture(writer);
      const key = await openCodexTurn(writer, model, ending);
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const result = await writer.publish(async () => {});
      const { data } = exportedSiteData(result.directory);
      const card = [...data.values()]
        .map((value) => (value as { card?: CardView }).card)
        .find((shown) => shown?.key === key)!;
      assert.deepEqual(
        card.replies!.map((reply) => reply.part),
        ['answer:0'],
      );
      assert.equal(card.headline, headline);
      assert.ok(card.label.split('\n')[0].endsWith(`. ${headline}`), card.label);
      assert.doesNotMatch(card.label, /Ended without a closing message/);
      assert.equal(card.summaryHtml, '', 'the page says that the turn has only recorded details');
      const message = card.activity!.find((row) => row.kind === 'message' && !row.brief)!;
      for (const [html, words] of [
        [card.replies![0].summaryHtml!, /The final answer\./],
        [message.summaryHtml!, /An ordinary message\./],
      ] as const) {
        assert.match(html, words);
        assert.doesNotMatch(html, /<img|<a |data-link|data-image/);
      }
    } finally {
      await writer.dispose();
    }
  }
});

test('export cost details distinguish missing prices from missing usage', async () => {
  for (const role of ['main', 'delegated'] as const) {
    const directory = tempDir('arc-export-unpriced-usage-');
    const writer = await ExportTransaction.create(directory);
    try {
      const model = await sessionSiteFixture(writer);
      model.relationships = [];
      model.sessions[0].coverage.relationships = 'complete';
      const known = { ...demoSessionCostParts('arc-demo-review')[0], role, scopeId: 'child' };
      const unknown = { ...known, model: 'unlisted-model' };
      const total = sessionCostProjection([known, unknown]).total;
      model.sessions[0].numbers = {
        parts: [costPartOf(known, 'child'), costPartOf(unknown, 'child')],
        main: role === 'main' ? total : { dollars: 0, partial: false },
        delegated: role === 'delegated' ? total : { dollars: 0, partial: false },
        combined: total,
        coverage: { usage: 'complete', cost: 'partial' },
      };
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const result = await writer.publish(async () => {});
      const { manifest } = exportedSiteData(result.directory);
      const cost = manifest.stats.root.find((stat) => stat.metric === 'cost')! as unknown as SessionStatChip;
      assert.equal(cost.dollars, total.dollars);
      assert.equal(cost.partial, true);
      assert.match(cost.detail, /Some usage could not be priced/);
      assert.doesNotMatch(cost.detail, /(?:Main agent|Delegated work) usage is incomplete/);
      assert.match(cost.detail, /requests/);
    } finally {
      await writer.dispose();
    }
  }
});

test('export cost details qualify safe child usage when other child usage is missing', async () => {
  for (const identified of [true, false]) {
    const directory = tempDir('arc-export-missing-child-usage-');
    const writer = await ExportTransaction.create(directory);
    try {
      const model = await sessionSiteFixture(writer);
      model.relationships = [];
      model.sessions[0].coverage.relationships = 'complete';
      const safe = {
        ...demoSessionCostParts('arc-demo-review')[0],
        role: 'delegated' as const,
        scopeId: 'child',
        model: 'claude-opus-5-5',
        usage: {
          requests: 6,
          input: 0,
          cacheRead: 0,
          cacheWrite1h: 2_000_000,
          cacheWrite5m: 0,
          cacheWrite30m: 0,
          output: 300,
          thinking: 0,
        },
      };
      const total = sessionCostProjection([safe]).total;
      assert.ok(total.dollars! > 5);
      assert.ok(sessionCostProjection([safe]).stats[0].warnings?.length);
      model.sessions[0].numbers = {
        parts: [costPartOf(safe, 'child')],
        main: { dollars: 0, partial: false },
        delegated: { ...total, partial: true },
        combined: { ...total, partial: true },
        coverage: { usage: 'partial', cost: 'partial' },
      };
      model.sessions[1].numbers.coverage.usage = identified ? 'partial' : 'complete';
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const result = await writer.publish(async () => {});
      const { manifest } = exportedSiteData(result.directory);
      const cost = manifest.stats.root.find((stat) => stat.metric === 'cost')! as unknown as SessionStatChip;
      assert.equal(cost.dollars, total.dollars);
      assert.equal(cost.partial, true);
      assert.ok(cost.label.endsWith('+'));
      assert.equal(cost.warnings?.length ?? 0, 0);
      assert.doesNotMatch(cost.detail, /6 requests|avg input|Low cache reuse/);
      assert.match(cost.detail, /Delegated work usage is incomplete/);
    } finally {
      await writer.dispose();
    }
  }
});

test('export cost details retain missing main and unresolved child coverage beside an incomplete child', async () => {
  const directory = tempDir('arc-export-mixed-missing-usage-');
  const writer = await ExportTransaction.create(directory);
  try {
    const model = await sessionSiteFixture(writer);
    model.relationships = [];
    model.sessions[0].coverage.relationships = 'complete';
    const main = {
      ...demoSessionCostParts('arc-demo-review')[0],
      role: 'main' as const,
      model: 'claude-opus-5-5',
      usage: {
        requests: 6,
        input: 0,
        cacheRead: 0,
        cacheWrite1h: 2_000_000,
        cacheWrite5m: 0,
        cacheWrite30m: 0,
        output: 300,
        thinking: 0,
      },
    };
    const child = { ...main, role: 'delegated' as const, scopeId: 'child' };
    const unresolved = { ...child, scopeId: 'unresolved-child' };
    const parts = [main, child, unresolved];
    const total = sessionCostProjection(parts).total;
    assert.equal(sessionCostProjection(parts).stats[0].warnings?.length, 3);
    // Incomplete main buckets are omitted from captured parts.
    model.sessions[0].numbers = {
      parts: [costPartOf(main), costPartOf(child, 'child'), costPartOf(unresolved, 'unresolved-child')],
      main: { ...sessionCostProjection([main]).total, partial: true },
      delegated: { ...sessionCostProjection([child, unresolved]).total, partial: true },
      combined: { ...total, partial: true },
      coverage: { usage: 'partial', cost: 'partial' },
    };
    model.sessions[1].numbers.coverage.usage = 'partial';
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const result = await writer.publish(async () => {});
    const { manifest } = exportedSiteData(result.directory);
    const cost = manifest.stats.root.find((stat) => stat.metric === 'cost')! as unknown as SessionStatChip;
    assert.equal(cost.dollars, total.dollars);
    assert.equal(cost.partial, true);
    assert.ok(cost.label.endsWith('+'));
    assert.equal(cost.warnings?.length ?? 0, 0);
    assert.doesNotMatch(cost.detail, /6 requests|avg input|Low cache reuse/);
    assert.match(cost.detail, /Main agent usage is incomplete/);
    assert.match(cost.detail, /Delegated work usage is incomplete/);
  } finally {
    await writer.dispose();
  }
});

test('demo HTML downloads retain recorded files and incomplete delegated cost', async () => {
  const directory = tempDir('arc-demo-export-content-');
  await writeDemoExports(directory);
  for (const root of [
    '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
    '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12',
    '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60',
  ]) {
    const html = await fs.readFile(path.join(directory, `export-${root}.html`), 'utf8');
    await fs.writeFile(path.join(directory, 'index.html'), html);
    const { manifest, data } = exportedSiteData(directory);
    assert.equal(JSON.stringify([...data.values()]).includes('C:/sample/arc'), false);
    if (root === '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60') {
      const numbers = manifest.sessions.find((session) => session.key === root)!.numbers;
      assert.ok(numbers.parts.every((part) => part.scope !== 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43'));
      continue;
    }
    const expected =
      root === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'
        ? ([
            ['arc-sol-read-state', 'extension/src/webview/read-state.ts', 38, 12],
            ['arc-sol-read-state', 'extension/src/webview/session-state.ts', 21, 7],
            ['arc-luna-read-state-tests', 'extension/src/webview/read-state.test.ts', 44, 6],
          ] as const)
        : ([['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12', 'extension/src/turncard.ts', 28, 6]] as const);
    for (const [session, file, added, removed] of expected) {
      const page = manifest.sessions.find((item) => item.key === session)!.pages[0];
      const { card } = data.get(page.cards![0].id) as { card: CardView };
      const recorded = card.files!.find((item) => item.path === file);
      assert.ok(recorded, `${session} has no recorded ${file}`);
      assert.equal(recorded.added, added);
      assert.equal(recorded.removed, removed);
    }
    assert.ok(manifest.omissions.every((omission) => omission.reason !== 'external-path'));
    if (root === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91') {
      const numbers = manifest.sessions.find((session) => session.key === root)!.numbers;
      assert.ok(
        Math.abs(numbers.combined.dollars! - sessionCostProjection(demoSessionCostParts(root)).total.dollars!) < 1e-10,
      );
      assert.equal(numbers.main.partial, false);
      assert.equal(numbers.delegated.partial, true);
      assert.equal(numbers.combined.partial, true);
      assert.deepEqual(numbers.coverage, { usage: 'partial', cost: 'partial' });
      assert.ok(numbers.parts.some((part) => part.scope === 'arc-sol-read-state' && part.incomplete));
      const cost = manifest.stats[root].find((stat) => stat.metric === 'cost')! as unknown as SessionStatChip;
      assert.equal(
        cost.label,
        (demoPayload(root) as { stats: Record<string, { label: string; metric?: string }[]> }).stats[root].find(
          (stat) => stat.metric === 'cost',
        )!.label,
      );
      assert.ok(manifest.rail.find((session) => session.id === root)!.costAtLeast);
    }
  }
});

test('demo downloads retain production cost categories and compaction overhead', async () => {
  const directory = tempDir('arc-demo-export-cost-');
  await writeDemoExports(directory);
  for (const root of [
    '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
    '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12',
    'arc-demo-review',
    'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43',
    'arc-sol-read-state',
  ]) {
    await fs.copyFile(path.join(directory, `export-${root}.html`), path.join(directory, 'index.html'));
    const { manifest, data } = exportedSiteData(directory);
    const session = manifest.sessions.find((session) => session.key === root)!;
    const cost = manifest.stats[root].find((stat) => stat.metric === 'cost')! as unknown as SessionStatChip;
    assert.ok(
      cost.detailList?.entries.some((entry) => entry.lines?.length),
      root,
    );
    const live = (demoPayload(root) as { stats: Record<string, SessionStatChip[]> }).stats[root].find(
      (stat) => stat.metric === 'cost',
    )!;
    assert.equal(cost.label, live.label);
    assert.equal(session.numbers.combined.dollars, live.dollars);
    assert.equal(cost.detailList!.heading!.value, live.label);
    assert.ok(cost.detail.startsWith(`Estimated total: ${live.label}`), cost.detail);
    // A saved session carries no cache-expiry facts, so its cost detail has no expiry lead.
    const categories = live.detailList!.entries.filter((entry) => !/^\d+ cache expir/.test(entry.label));
    assert.deepEqual(
      cost.detailList!.entries.map(({ label, value }) => [label, value]),
      categories.map(({ label, value }) => [label, value]),
      root,
    );
    for (const role of ['main', 'delegated'] as const) {
      const captured = session.numbers[role];
      const entry = cost.detailList!.entries.find((entry) =>
        entry.label.startsWith(role === 'main' ? 'Main agent' : 'Delegated work'),
      );
      if (entry) assert.equal(entry.value, `${formatCost(captured.dollars)}${captured.partial ? '+' : ''}`, root);
    }
    const children = manifest.sessions.filter((child) => child.key !== root);
    if (root === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91') {
      assert.deepEqual(children.map((child) => child.key).sort(), [
        'arc-demo-sketch',
        'arc-luna-read-state-tests',
        'arc-sol-read-state',
      ]);
    }
    for (const child of children) {
      const expected = sessionCostProjection(demoSessionCostParts(child.key)).total;
      assert.equal(child.numbers.combined.dollars, expected.dollars, child.key);
      const retained = session.numbers.parts.filter((part) => part.scope === child.key);
      assert.ok(retained.length, `${root} lost the cost parts for ${child.key}`);
      const priced = sessionCostProjection(
        retained.map((part) => ({
          ...part,
          scopeId: part.scope ?? undefined,
          recordedCost: part.recordedCost ?? undefined,
          costBasis: part.costBasis ?? undefined,
          requestCountExact: part.requestCountExact ? undefined : (false as const),
          waits: undefined,
          usage: {
            ...part.usage,
            requests: part.usage.requests ?? undefined,
            input: part.usage.input ?? 0,
            cacheRead: part.usage.cacheRead ?? 0,
            cacheWrite1h: part.usage.cacheWrite1h ?? 0,
            cacheWrite5m: part.usage.cacheWrite5m ?? 0,
            cacheWrite30m: part.usage.cacheWrite30m ?? 0,
            output: part.usage.output ?? 0,
            thinking: part.usage.thinking ?? 0,
          },
        })),
      ).total;
      assert.equal(priced.dollars, expected.dollars, child.key);
    }
    if (root === '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12') {
      assert.deepEqual(session.numbers.coverage, { usage: 'complete', cost: 'complete' });
      assert.doesNotMatch(cost.detail, /usage is incomplete|cost unavailable/);
      assert.deepEqual(cost.detailList!.entries, categories);
    }
    if (root === 'arc-sol-read-state') assert.ok(cost.partial);
    if (root !== 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43') continue;
    assert.equal(session.compactionCount, 1);
    const estimates = session.numbers.parts.filter((part) => part.estimated);
    assert.equal(estimates.length, 1);
    const estimate = demoSessionCostParts(root).find((part) => part.compactionEstimate)!;
    const amount = estimateCost(estimate.usage, estimate.model)!;
    assert.ok(amount > 0);
    assert.equal(
      cost.detailList!.entries.find((entry) => entry.label === '1 compaction')!.value,
      live.detailList!.entries.find((entry) => entry.label === '1 compaction')!.value,
    );
    assert.ok(cost.detailList!.footer?.length);
    assert.equal(DEMO_COMPACTIONS[root].length, 1);
    assert.ok(
      session.pages.some((page) =>
        page.cards?.some((ref) => (data.get(ref.id) as { card: CardView }).card.kind === 'compaction'),
      ),
    );
  }
});

test(
  'portable projection retains every body beyond previews and removes post-builder action metadata',
  { tags: ['subprocess'] },
  async () => {
    const directory = tempDir('arc-export-site-');
    const writer = await ExportTransaction.create(directory);
    const model = await sessionSiteFixture(writer);
    const assets = exportBrowserAssets();
    await projectSessionSite(model, writer, assets);
    const result = await writer.publish(async () => {});
    const { manifest, data } = exportedSiteData(result.directory);
    assert.equal((await fs.readdir(result.directory)).length, 2);
    assert.ok(manifest);
    assert.equal(manifest.sessions[0].pages.length, 2);
    assert.equal(manifest.sessions[0].pages[0].keys.length, 20);
    assert.equal(JSON.stringify(manifest.relationships), JSON.stringify(model.relationships));
    assert.equal(JSON.stringify(manifest.omissions), JSON.stringify(model.omissions));
    const cards = manifest.sessions[0].pages[0].cards!.map(
      (asset) => data.get(asset.id) as { card: CardView; blocks: ExportBlock[] },
    );
    assert.equal(cards[0].card.statusWord, 'Unfinished at capture');
    assert.equal(cards[0].card.fileCount, 1);
    assert.match(cards[0].card.dispatched![0].description, /Arc could not find the linked session\./);
    assert.equal(cards[0].card.added, 5);
    assert.equal(cards[0].card.removed, 2);
    const blocks = cards[0].blocks;
    assert.equal(blocks.filter((block) => block.kind === 'prompt').length, 14);
    const answer = blocks.find((block) => block.kind === 'answer')!;
    assert.ok(answer.text.endsWith('![image](https://example.invalid/image)'));
    assert.ok(cards[0].card.summary.includes('final sentinel'));
    assert.equal(cards[0].card.laterPrompts?.length, 13);
    assert.equal(cards[0].card.saidMessages?.[0].text, 'Commentary 21');
    for (const html of [
      cards[0].card.summaryHtml,
      ...(cards[0].card.saidMessages ?? []).map((message) => message.summaryHtml),
    ])
      assert.doesNotMatch(html ?? '', /<(?:a|button|img|script|iframe)\b|data-(?:link|image|visualization)|on\w+=/i);
    const unsafe = {
      ...toCard(turn(), false, model.capturedAt),
      headlineHtml: '<a href="file:///private">x</a>',
      resume: '/private',
      activity: [{ title: '/private/raw-tool' }],
      chips: [
        { kind: 'plain', label: '$1', detail: 'Numeric fact', detailList: { actions: true }, record: '/private' },
      ],
    };
    const safe = exportCard(unsafe as unknown as ReturnType<typeof toCard>);
    assert.doesNotMatch(JSON.stringify(safe), /private|"record"|headlineHtml|resume/);
    await writer.dispose();
  },
);

test('script JSON preserves literal content', () => {
  const text = '</script><img src=x onerror=alert(1)>\u2028\u2029' + '\u{1f642}\u{1f680}\u20ac'.repeat(20000);
  assert.doesNotMatch(exportScriptJson(text), /<|\u2028|\u2029/);
  assert.equal(JSON.parse(exportScriptJson(text)), text);
});

test('projection cancellation stops before publication and removes its staging assets', async () => {
  const directory = tempDir('arc-export-cancel-');
  const controller = new AbortController();
  const writer = await ExportTransaction.create(directory, controller.signal);
  const model = await sessionSiteFixture(writer);
  const original = writer.readSpool.bind(writer);
  let writes = 0;
  writer.readSpool = async <T>(...args: Parameters<typeof writer.readSpool>) => {
    const result = await original(...args);
    if (++writes === 3) controller.abort();
    return result as T;
  };
  await assert.rejects(projectSessionSite(model, writer, { script: '', stylesheet: '' }), ExportCancelled);
  await writer.dispose();
  assert.deepEqual(await fs.readdir(directory), []);
});

test(
  'static bundle uses the production panel entry and an exhaustive local host policy',
  { tags: ['subprocess'] },
  () => {
    const assets = exportBrowserAssets();
    for (const owner of ['main.ts', 'bootstrap.ts', 'panel.ts', 'export-host.ts'])
      assert.ok(
        assets.inputs.some((file) => file.endsWith(path.join('webview', owner))),
        owner,
      );
    assert.ok(!assets.inputs.some((file) => file.endsWith(path.join('webview', 'export-main.ts'))));
  },
);

test('recorded opening prompts remain complete and later non-response answers cannot replace the response', async () => {
  const writer = await ExportTransaction.create(tempDir('arc-site-response-'));
  try {
    const model = await sessionSiteFixture(writer);
    const page = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
    const value = page.turns[0];
    value.blocks = [
      {
        key: 'p1',
        kind: 'prompt',
        text: 'opening '.repeat(8000),
        at: 1,
        sourceOrder: 0,
        opening: true,
        notResponse: null,
      },
      { key: 'p2', kind: 'prompt', text: 'second opening', at: 1, sourceOrder: 1, opening: true, notResponse: null },
      {
        key: 'a1',
        kind: 'answer',
        text: 'response '.repeat(10000),
        at: 2,
        sourceOrder: 2,
        notResponse: null,
        response: true,
      },
      {
        key: 'a2',
        kind: 'answer',
        text: 'interrupted answer',
        at: 3,
        sourceOrder: 3,
        notResponse: 'no-response-requested',
      },
    ];
    const projected = exportTurn(value, 'codex', 'root');
    assert.equal(projected.prompt, value.blocks[0].text + '\n\nsecond opening');
    assert.equal(projected.summary, value.blocks[2].text);
    assert.deepEqual(
      projected.answers.map((answer) => answer.sourceOrder),
      [2, 3],
    );
    assert.equal(projected.answers[1].notResponse, 'no-response-requested');
    const card = exportCard(toCard(projected, false, model.capturedAt));
    assert.equal(card.prompt, projected.prompt);
    assert.equal(card.summary, projected.summary);
    // A saved page counts every message.
    assert.deepEqual(card.activityCounts, ['1 message', '1 reply']);
    assert.match(card.activityName!, /^Activity, 1 message, 1 reply(,|$)/);
  } finally {
    await writer.dispose();
  }
});

// Records at whole seconds, read once as the panel reads them and once as export capture does.
const savedAt = (second: number) => new Date(Date.UTC(2026, 8, 29, 12, 0, second)).toISOString();
const codexSaid = (second: number, text: string, extra: object = {}) => ({
  type: 'event_msg',
  timestamp: savedAt(second),
  payload: {
    type: 'item_completed',
    item: {
      type: 'AgentMessage',
      id: `message-${second}`,
      phase: 'final_answer',
      content: [{ type: 'Text', text }],
      ...extra,
    },
  },
});
const codexSaved = (second: number, type: string, payload: object) => ({
  type,
  timestamp: savedAt(second),
  payload,
});
const codexOpening = [
  codexSaved(0, 'event_msg', { type: 'task_started', turn_id: 'turn' }),
  codexSaved(1, 'event_msg', { type: 'user_message', message: 'Fix it' }),
];
const codexCall = (second: number) =>
  codexSaved(second, 'response_item', {
    type: 'function_call',
    name: 'exec_command',
    call_id: `call-${second}`,
    arguments: JSON.stringify({ cmd: 'npm test' }),
  });
const codexComplete = (second: number, text: string) =>
  codexSaved(second, 'event_msg', {
    type: 'task_complete',
    turn_id: 'turn',
    last_agent_message: text,
  });
const claudeOpening = {
  type: 'user',
  uuid: 'p',
  timestamp: savedAt(0),
  message: { role: 'user', content: 'Fix it' },
};
const claudeSaid = (second: number, texts: string[], stop: string | null, call?: { name: string; input: object }) => ({
  type: 'assistant',
  uuid: `line-${second}`,
  timestamp: savedAt(second),
  message: {
    id: `message-${second}`,
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    stop_reason: stop,
    content: [
      ...texts.map((text) => ({ type: 'text', text })),
      ...(call ? [{ type: 'tool_use', id: `call-${second}`, ...call }] : []),
    ],
  },
});
const bash = { name: 'Bash', input: { command: 'npm test' } };

for (const { name, agent, records, replies, messages = [] } of [
  {
    name: 'a Codex completion that repeats an older answer',
    agent: 'codex',
    records: [...codexOpening, codexSaid(2, 'A'), codexCall(3), codexSaid(4, 'B'), codexComplete(5, 'A')],
    replies: ['answer:1 A', 'answer:0 B', 'summary A'],
    messages: ['answer A', 'answer B'],
  },
  {
    name: 'an open Codex turn with a final answer',
    agent: 'codex',
    records: [...codexOpening, codexCall(2), codexSaid(3, 'A')],
    replies: ['answer:0 A'],
    messages: ['answer A'],
  },
  {
    name: 'a Codex completion that matches no answer, after tool calls',
    agent: 'codex',
    records: [...codexOpening, codexCall(2), codexCall(3), codexComplete(4, 'Done')],
    replies: ['summary Done'],
  },
  {
    name: 'a Codex message sent to the reader before the final answer',
    agent: 'codex',
    records: [
      ...codexOpening,
      codexSaid(2, 'Told you', { delivery: 'async' }),
      codexCall(3),
      codexSaid(4, 'Done'),
      codexComplete(5, 'Done'),
    ],
    replies: [`said:commentary:${Date.parse(savedAt(2))}:0 Told you`, 'summary Done'],
    messages: ['commentary Told you'],
  },
  {
    name: 'Codex answers whose clock runs backward',
    agent: 'codex',
    records: [
      ...codexOpening,
      codexCall(2),
      codexSaid(30, 'First'),
      codexCall(31),
      codexSaid(20, 'Second'),
      codexComplete(40, 'Second'),
    ],
    replies: ['answer:0 First', 'summary Second'],
    messages: ['answer First'],
  },
  {
    name: 'a Codex response without a time',
    agent: 'codex',
    records: [
      ...codexOpening,
      codexSaid(2, 'First'),
      codexCall(3),
      { ...codexSaid(4, 'Second'), timestamp: undefined },
      codexComplete(5, 'Second'),
    ],
    replies: ['answer:0 First', 'summary Second'],
    messages: ['answer First'],
  },
  {
    name: 'two Claude text blocks in one record',
    agent: 'claude',
    records: [
      claudeOpening,
      claudeSaid(1, ['Earlier'], 'end_turn'),
      claudeSaid(2, [], 'tool_use', bash),
      claudeSaid(3, ['Replaced', 'Done'], 'end_turn'),
    ],
    replies: ['answer:0 Earlier', 'summary Done'],
    messages: ['answer Earlier', 'commentary Replaced'],
  },
  {
    name: 'unclosed Claude text that is the response',
    agent: 'claude',
    records: [
      claudeOpening,
      claudeSaid(1, ['Earlier'], 'end_turn'),
      claudeSaid(2, ['Older open text'], null),
      claudeSaid(3, ['Open text'], null),
    ],
    replies: ['answer:0 Earlier', 'summary Open text'],
    messages: ['answer Earlier', 'commentary Older open text'],
  },
  {
    name: 'unclosed Claude text before a closed reply',
    agent: 'claude',
    records: [claudeOpening, claudeSaid(1, ['Open text'], null), claudeSaid(2, ['Done'], 'end_turn')],
    replies: ['summary Done'],
    messages: ['commentary Open text'],
  },
] as {
  name: string;
  agent: 'claude' | 'codex';
  records: object[];
  replies: string[];
  messages?: string[];
}[]) {
  test(`a saved page keeps the response and the replies of ${name}`, () => {
    const read = (captureSessionText: boolean) => {
      const reducer =
        agent === 'claude'
          ? createClaudeSessionReducer('root', { captureSessionText })
          : createCodexSessionReducer('root', { captureSessionText });
      let start = 0;
      for (const record of records) {
        const text = JSON.stringify(record);
        const end = start + Buffer.byteLength(text) + 1;
        reducer.pushLine({ text, start, end });
        start = end;
      }
      return reducer.read().turns[0];
    };
    const ordinary = read(false);
    const saved = exportTurn(
      projectTurn(read(true), 'turn', { cwd: '/project' }, [], 'root', new Map()),
      agent,
      'root',
    );
    const now = Date.parse(savedAt(60));
    assert.deepEqual(
      repliesOf(ordinary, now).map((reply) => `${reply.part} ${reply.text}`),
      replies,
    );
    assert.deepEqual(repliesOf(saved, now), repliesOf(ordinary, now));
    assert.equal(saved.summary, ordinary.summary);
    assert.deepEqual(
      toCard(saved, false, now).saidMessages.map((message) => `${message.kind} ${message.text}`),
      messages,
    );
  });
}

test('readable exported facts preserve literal source values that match classification names', () => {
  for (const key of ['title', 'model', 'subject', 'description', 'scope', 'path', 'sha256', 'error']) {
    for (const value of ['main', 'partial', 'recorded', 'missing', 'reader-started'])
      assert.equal(exportFactValue(key, value), value);
  }
  assert.equal(exportFactValue('role', 'main'), 'Main agent');
  assert.equal(exportFactValue('ownership', 'navigation'), 'Navigation only, no delegated cost');
  assert.equal(exportFactValue('origin', 'claude-advisor'), 'claude-advisor');
  for (const inferenceClass of ['bedrock-regional', 'bedrock-govcloud'])
    assert.equal(exportFactValue('inferenceClass', inferenceClass), 'Amazon Bedrock regional');
  assert.match(exportFactValue('dollars', 1.23456789), /1\.23456789 USD/);
});

test('one admitted large card keeps its full text on a separate decoded page', async () => {
  const writer = await ExportTransaction.create(tempDir('arc-site-large-'));
  try {
    const model = await sessionSiteFixture(writer);
    const page = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
    const answer = page.turns[0].blocks.find((block) => block.kind === 'answer')!;
    const commentary = page.turns[0].blocks.find((block) => block.kind === 'commentary')!;
    answer.text = 'x'.repeat(4 * 1024 * 1024) + 'answer end';
    commentary.text = 'y'.repeat(4 * 1024 * 1024) + 'commentary end';
    assert.ok(
      page.turns[0].blocks.reduce((bytes, block) => bytes + Buffer.byteLength(block.text), 0) < EXPORT_LIMITS.turnBytes,
    );
    model.sessions[0].pages = [await writer.spool(page), model.sessions[0].pages[1]];
    model.sessions = [model.sessions[0]];
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { directory } = await writer.publish(async () => {});
    const { manifest, data } = exportedSiteData(directory);
    const first = manifest.sessions[0].pages[0];
    assert.equal(first.cards!.length, 1);
    assert.ok(first.bytes > EXPORT_LIMITS.retainedBytes);
    assert.equal(manifest.sessions[0].pages.length, 2);
    const retained = data.get(first.cards![0].id) as { card: CardView; blocks: ExportBlock[] };
    assert.equal(retained.card.summary, answer.text);
    assert.equal(retained.card.saidMessages![0].text, commentary.text);
  } finally {
    await writer.dispose();
  }
});

test('matched native agent rows retain completion and figures with missing or ambiguous child qualifications', async () => {
  for (const [reason, sentence] of [
    ['missing', 'Arc could not find the linked session.'],
    ['ambiguous', 'Arc found more than one matching session.'],
    ['unreadable', 'Arc could not read the linked session.'],
    ['conflicting', 'The records disagree about which session started this work.'],
  ] as const) {
    const writer = await ExportTransaction.create(tempDir('arc-site-child-'));
    try {
      const model = await sessionSiteFixture(writer);
      const page = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
      const value = page.turns[0];
      value.agents = [
        {
          key: 'tool-use-launch',
          relationships: ['missing-link'],
          description: 'Native task',
          agentType: null,
          model: 'claude-sonnet-4-5',
          effort: 'high',
          status: 'completed',
          startedAt: 1,
          durationMs: 1000,
          tokens: 30,
          toolUses: 2,
          partial: false,
        },
      ];
      const expected = exportCard(toCard(exportTurn(value, 'claude', 'root'), false, model.capturedAt)).agents![0];
      model.relationships[1] = { ...model.relationships[1], kind: 'subagent', reason };
      model.sessions[0].pages[0] = await writer.spool(page);
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { directory } = await writer.publish(async () => {});
      const { manifest, data } = exportedSiteData(directory);
      const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
      assert.equal(card.agents!.length, 2);
      const native = card.agents![0];
      assert.equal(native.description, expected.description);
      assert.equal(native.state, expected.state);
      assert.equal(native.stateWord, expected.stateWord);
      assert.deepEqual(native.figures, JSON.parse(JSON.stringify(expected.figures)));
      assert.equal(native.sessionId, null);
      assert.ok(native.hintDetail?.includes(sentence));
    } finally {
      await writer.dispose();
    }
  }
});

test('static cost figures use captured catalog names and speed identities', async () => {
  const writer = await ExportTransaction.create(tempDir('site-speed-labels-'));
  try {
    const model = await sessionSiteFixture(writer);
    model.modelLabels = { 'claude-opus-5': 'Captured Opus' };
    for (const session of model.sessions)
      session.numbers.parts = [
        costPartOf({
          role: 'main',
          model: 'claude-opus-5',
          provider: null,
          contextWindow: 1000000,
          serviceTier: 'fast',
          usage: {
            requests: 1,
            input: 100000,
            cacheRead: 0,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheWrite30m: 0,
            output: 1000,
            thinking: 0,
          },
        }),
      ];
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest } = exportedSiteData((await writer.publish(async () => {})).directory);
    const cost = manifest.stats.root.find((chip) => chip.metric === 'cost');
    assert.match(JSON.stringify(cost), /Captured Opus Fast/);
  } finally {
    await writer.dispose();
  }
});

test('dispatched cost notes use own tiers when a descendant has the largest model usage', async () => {
  for (const evidence of ['known', 'mixed', 'unknown', 'missing', 'other-model-unknown'] as const) {
    const writer = await ExportTransaction.create(tempDir('site-dispatched-speed-'));
    try {
      const model = await sessionSiteFixture(writer);
      const own = {
        role: 'main' as const,
        model: 'gpt-6.1-sol',
        provider: 'openai',
        contextWindow: 1000000,
        contextBand: 'short' as const,
        serviceTier: 'default',
        usage: { requests: 1, input: 1000, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, output: 0, thinking: 0 },
      };
      const descendant = {
        ...own,
        role: 'delegated' as const,
        model: 'gpt-6-astra',
        usage: { ...own.usage, input: 10000 },
      };
      const root = model.sessions[0];
      const child = model.sessions[1];
      root.agent = 'codex';
      child.agent = 'codex';
      root.numbers = { ...root.numbers, parts: [costPartOf(own)] };
      child.numbers = { ...child.numbers, parts: [costPartOf(own), costPartOf(descendant)] };
      child.ownModelTiers = [own];
      if (evidence === 'mixed') child.ownModelTiers.push({ ...own, serviceTier: 'priority' });
      if (evidence === 'unknown') child.ownModelTiers.push({ ...own, serviceTier: null });
      if (evidence === 'other-model-unknown')
        child.ownModelTiers.push({ ...own, model: descendant.model, serviceTier: null });
      if (evidence === 'missing') delete child.ownModelTiers;
      for (const session of [root, child]) {
        const page = await writer.readSpool<import('./exportdata').ExportPage>(session.pages[0]);
        Object.assign(page.turns[0], {
          model: own.model,
          provider: own.provider,
          usage: own.usage,
          usageParts: [costPartOf(own)],
          finished: true,
          relationships: session === root ? ['reader-link'] : [],
        });
        session.pages = [await writer.spool(page)];
        session.turnCount = 1;
      }
      model.relationships = [
        { ...model.relationships[0], kind: 'dispatched', ownership: 'delegated', requestedByReader: false },
      ];
      // Captured names that differ from the hyphenated fallback reach the dispatched row and its records.
      model.modelLabels = { 'gpt-6.1-sol': 'GPT-6.1-Sol Captured', 'gpt-6-astra': 'GPT-6-Astra Captured' };
      await projectSessionSite(model, writer, { script: '', stylesheet: '' });
      const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
      const card = (data.get(manifest.sessions[0].pages[0].cards![0].id) as { card: CardView }).card;
      const cost = card.chips!.find((chip) => chip.metric === 'cost')!.detailList!;
      assert.equal(
        cost.notes!.includes('Some usage does not record its speed setting.'),
        !['known', 'mixed'].includes(evidence),
        evidence,
      );
      assert.equal(cost.heading!.value, formatCost(sessionCostProjection([own, own, descendant]).total.dollars));
      assert.equal(card.dispatched!.length, 1);
      assert.equal(card.dispatched![0].model, 'GPT-6-Astra Captured', evidence);
      assert.match(JSON.stringify(card.dispatched![0].figures), /GPT-6-Astra Captured/, evidence);
      assert.doesNotMatch(JSON.stringify(card), /GPT-6\.1-Sol(?! Captured)|GPT-6-Astra(?! Captured)/, evidence);
    } finally {
      await writer.dispose();
    }
  }
});

test('an exported scheduled turn keeps the scheduled heading', async () => {
  const folder = tempDir('scheduled-export-');
  const writer = await ExportTransaction.create(folder);
  try {
    const model = await sessionSiteFixture(writer);
    const session = model.sessions[0];
    const scheduled = projectTurn(
      turn({ startedAt: 1, endedAt: 2, prompt: 'Loop tick', origin: 'scheduled' }),
      'wake',
      {},
      [],
      session.key,
      new Map(),
    );
    session.pages = [await writer.spool({ key: 'page', session: session.key, turns: [scheduled], compactions: [] })];
    await projectSessionSite(model, writer, { script: '', stylesheet: '' });
    const { manifest, data } = exportedSiteData((await writer.publish(async () => {})).directory);
    const card = manifest.sessions[0].pages[0]
      .cards!.map((entry) => (data.get(entry.id) as { card: CardView }).card)
      .find((value) => value.key === 'wake');
    assert.equal(card?.promptHeading, 'Scheduled wake');
  } finally {
    await writer.dispose();
  }
});
