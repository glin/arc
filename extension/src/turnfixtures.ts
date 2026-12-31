import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { DispatchReceipts } from './dispatchreceipts';
import { payloadSha256 } from './sessionwrites';
import type { SiteManifest } from './webview/export-model';
import type { RepositoryKeyFs } from './repositorykey';
// Shared turn and session fixtures for tests. Production code must not import this module.
// Keep a builder in its test file until another test file or shared builder needs it.
import {
  Compaction,
  ToolCounts,
  Turn,
  TurnAgent,
  TurnCommit,
  TurnLanding,
  TurnSkillUse,
  HEX_SHA,
  normalizeFsPath,
  projectSlug,
  revisionOf,
} from './transcript.ts';
import { type GitRunner, IDENTITY_ARGS, exactCommitArgs } from './gitcommits.ts';

// A native compaction completes before Codex records the prompt it prepares.
// The records of one `/compact` in the order that Claude writes them: the boundary, the summary, then the command.
export function claudeCompactCommandRecords(second: number, uuid: string): Record<string, unknown>[] {
  const at = (offset: number) => new Date(Date.parse('2026-06-01T08:00:00Z') + (second + offset) * 1000).toISOString();
  const promptId = `prompt-${second}`;
  const user = (offset: number, content: string, over: object) => ({
    type: 'user',
    timestamp: at(offset),
    promptId,
    message: { role: 'user', content },
    ...over,
  });
  return [
    {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: `boundary-${second}`,
      timestamp: at(9.02),
      compactMetadata: { trigger: 'manual', preTokens: 60_000, postTokens: 4_000, durationMs: 9_000 },
    },
    user(9, `Summary of ${second}`, { uuid: `summary-${second}`, isCompactSummary: true }),
    user(0, '<local-command-caveat>The command below was run directly.</local-command-caveat>', {
      uuid: `caveat-${second}`,
      isMeta: true,
    }),
    user(0, '<command-name>/compact</command-name>\n<command-message>compact</command-message>', { uuid }),
    user(9.1, '<local-command-stdout>Compacted </local-command-stdout>', { uuid: `stdout-${second}` }),
  ];
}

export function codexLeadingCompactionRecords(
  options: { prompt?: boolean; gapMinutes?: number; snapshotBeforeCompaction?: boolean; duplicateBill?: boolean } = {},
) {
  const id = 'leading-compaction-session';
  const turnId = 'leading-compaction-turn';
  const start = Date.parse('2026-10-29T21:14:00Z');
  const returned = start + (options.gapMinutes ?? 364) * 60_000 + 23_000;
  const row = (type: string, at: number, payload: Record<string, unknown>) => ({
    type,
    timestamp: new Date(at).toISOString(),
    payload,
  });
  const event = (type: string, at: number, payload: Record<string, unknown> = {}) =>
    row('event_msg', at, { type, ...payload });
  const usage = (input: number, cached: number, output: number) => ({
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    cache_write_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: input + output,
  });
  const bill = (at: number, turn: string, response: string, value: ReturnType<typeof usage>) =>
    row('token_usage_record', at, { thread_id: id, turn_id: turn, response_id: response, usage: value });
  const settings = (at: number) =>
    event('thread_settings_applied', at, {
      thread_settings: {
        model: 'gpt-6.1-sol',
        model_provider_id: 'openai',
        service_tier: 'priority',
        reasoning_effort: 'xhigh',
      },
    });
  const context = (at: number, turn: string) =>
    row('turn_context', at, {
      turn_id: turn,
      model: 'gpt-6.1-sol',
      effort: 'xhigh',
      current_date: '2026-10-29',
    });
  const snapshot = (at: number, value: ReturnType<typeof usage>, total = value) =>
    event('token_count', at, {
      info: { last_token_usage: value, total_token_usage: total, model_context_window: 1_050_000 },
    });
  const prior = usage(360_000, 350_000, 100);
  const compact = usage(367_579, 8_320, 4_388);
  const response = { thread_id: id, turn_id: turnId, response_id: 'leading-compaction-response', usage: compact };
  const prompt = row('response_item', returned + 725, {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: '/close-session ?' }],
  });
  const records = [
    row('session_meta', start, { id, cwd: '/fixture', source: 'vscode', model_provider: 'openai' }),
    event('task_started', start + 1, { turn_id: 'previous' }),
    context(start + 2, 'previous'),
    settings(start + 3),
    event('user_message', start + 4, { message: 'finish the earlier work' }),
    bill(start + 1_000, 'previous', 'previous-response', prior),
    snapshot(start + 1_001, prior),
    event('task_complete', start + 2_000, { turn_id: 'previous', last_agent_message: 'Complete.' }),
    event('task_started', returned - 57_600, { turn_id: turnId, model_context_window: 475_000 }),
    bill(returned + 644, turnId, response.response_id, compact),
    ...(options.snapshotBeforeCompaction ? [snapshot(returned + 645, compact, usage(727_579, 358_320, 4_488))] : []),
    row('compacted', returned + 657, {
      compaction_response_id: response.response_id,
      latest_token_usage_record: response,
      replacement_history: [],
    }),
    context(returned + 658, turnId),
    settings(returned + 659),
    ...(options.duplicateBill ? [bill(returned + 660, turnId, response.response_id, compact)] : []),
    event('item_completed', returned + 678, {
      turn_id: turnId,
      item: { type: 'ContextCompaction', status: 'completed' },
    }),
    ...(options.prompt === false
      ? []
      : [
          prompt,
          row('response_item', returned + 4_000, {
            type: 'message',
            role: 'assistant',
            phase: 'commentary',
            content: [{ type: 'output_text', text: 'Closing the session.' }],
          }),
          snapshot(returned + 5_000, usage(30_000, 29_000, 50), usage(390_000, 379_000, 150)),
        ]),
    event('task_complete', returned + 63_000, {
      turn_id: turnId,
      last_agent_message: options.prompt === false ? '' : 'Closed.',
    }),
  ];
  return { id, turnId, responseId: response.response_id, records, promptAt: returned + 725, compactAt: returned + 657 };
}

export function receiptDispatchFixture(root: string, parentAgent: 'claude' | 'codex', childAgent: 'claude' | 'codex') {
  const home = path.join(root, 'arc');
  const projects = path.join(root, 'projects');
  const codexSessions = path.join(root, 'sessions');
  const ids = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map((part) => `${part}-1111-2222-3333-444444444444`);
  const write = (agent: 'claude' | 'codex', id: string, launch = false) => {
    const file =
      agent === 'claude'
        ? path.join(projects, projectSlug(root), `${id}.jsonl`)
        : path.join(codexSessions, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
    const timestamp = '2026-01-01T00:00:00Z';
    const rows =
      agent === 'claude'
        ? [
            {
              type: 'user',
              uuid: id,
              sessionId: id,
              cwd: root,
              timestamp,
              message: { role: 'user', content: 'Review the assigned work.' },
            },
            ...(launch
              ? claudeDispatchTranscript('python dispatch.py --arc-dispatch --wait', '', 'dispatch-1', true)
              : []),
            {
              type: 'assistant',
              timestamp: '2026-01-01T00:00:02Z',
              message: {
                id,
                role: 'assistant',
                model: 'claude-sonnet-4-6',
                content: 'Complete.',
                stop_reason: 'end_turn',
                usage: { input_tokens: 10000, output_tokens: 2000 },
              },
            },
          ]
        : [
            { type: 'session_meta', timestamp, payload: { id, cwd: root, source: 'exec', model_provider: 'openai' } },
            { type: 'event_msg', timestamp, payload: { type: 'task_started', turn_id: id } },
            { type: 'turn_context', timestamp, payload: { turn_id: id, model: 'gpt-6-sol' } },
            {
              type: 'event_msg',
              timestamp: '2026-01-01T00:00:02Z',
              payload: {
                type: 'token_count',
                info: {
                  last_token_usage: { input_tokens: 10000, output_tokens: 2000, total_tokens: 12000 },
                  total_token_usage: { input_tokens: 10000, output_tokens: 2000, total_tokens: 12000 },
                },
              },
            },
            { type: 'event_msg', timestamp: '2026-01-01T00:00:03Z', payload: { type: 'task_complete', turn_id: id } },
          ];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return {
      file,
      sessionId: id,
      agent,
      cwd: root,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      dev: stat.dev,
      ino: stat.ino,
    };
  };
  const parent = write(parentAgent, ids[0], true);
  const child = write(childAgent, ids[1]);
  const grandchild = write(parentAgent, ids[2]);
  const receipts = new DispatchReceipts(home);
  const accept = (id: string, target = child, cwd = root) => {
    const bytes = fs.readFileSync(target.file);
    const opening = bytes.subarray(0, bytes.indexOf(10) + 1);
    const stat = fs.statSync(target.file, { bigint: true });
    const ancestor = path.dirname(target.file);
    const directory = fs.statSync(ancestor, { bigint: true });
    receipts.startup(id, {
      file: target.file,
      identity: `${stat.dev}:${stat.ino}`,
      ancestor,
      directory: `${directory.dev}:${directory.ino}`,
      cwd: fs.realpathSync.native(cwd),
      bytes: opening.length,
      sha256: payloadSha256(opening.toString()),
    });
    return receipts.standaloneSession(id, target.sessionId);
  };
  const launch = (requester = parent, target = child, agentRun = true, accepted = true, padding = 0, cwd = root) => {
    const result = receipts.reserve({
      origin: 'a'.repeat(24),
      requester: { provider: requester.agent, id: requester.sessionId },
      policy: null,
      promptSha256: payloadSha256('Review the assigned work.'),
      completion: 'manual',
      alias: null,
      transport: 'standalone',
      standalone: {
        provider: target.agent,
        command: target.agent,
        args: padding ? ['x'.repeat(padding)] : [],
        cwd,
        model: 'test',
        effort: 'high',
        name: 'Review',
        agentRun,
        background: target.agent === 'claude',
        env: {
          [`${ARC_IDENTITY.environmentPrefix}PROJECTS_ROOT`]: projects,
          [`${ARC_IDENTITY.environmentPrefix}CODEX_ROOT`]: codexSessions,
        },
        sessionHint: null,
        logAlias: null,
        deadlineMs: 1000,
      },
    });
    if (accepted) accept(result.launchId, target, cwd);
    return result;
  };
  // A launch that a window hosts. Without `options` its receipt holds no working folder, name or ownership.
  const hosted = (
    requester = parent,
    target = child,
    options?: import('./dispatchreceipts').HostedOptions,
    accepted = true,
  ) => {
    const result = receipts.reserve({
      origin: 'a'.repeat(24),
      requester: { provider: requester.agent, id: requester.sessionId },
      policy: null,
      promptSha256: payloadSha256('Review the assigned work.'),
      completion: 'manual',
      alias: null,
      ...(options ? { hosted: options } : {}),
    });
    const bind = () =>
      receipts.bind(result.launchId, {
        provider: target.agent,
        sessionId: target.sessionId,
        submissionId: 1,
        nativeTurnId: '1',
      });
    if (accepted) bind();
    return { ...result, bind };
  };
  return {
    home,
    projects,
    codexSessions,
    ids,
    parent,
    child,
    grandchild,
    receipts,
    launch,
    hosted,
    accept,
    write,
    catalog: [parent, child, grandchild],
  };
}

export function candidateGitRunner(
  matches: Record<string, { sha: string; common?: string; subject?: string } | null | undefined>,
  reads: string[] = [],
): GitRunner {
  return {
    async run(dir, args) {
      const key = normalizeFsPath(dir);
      reads.push(`${key} ${args.join(' ')}`);
      if (!(key in matches)) return null;
      const match = matches[key];
      if (args.length === IDENTITY_ARGS.length && args.every((arg, index) => arg === IDENTITY_ARGS[index])) {
        const common = match?.common ?? `${key}/.git`;
        return `${common}\n${common}\n${dir}\n`;
      }
      if (args.length === 2 && args[0] === 'rev-parse' && args[1].startsWith('--disambiguate=')) {
        const sha = args[1].slice('--disambiguate='.length);
        if (!HEX_SHA.test(sha)) return null;
        return match?.sha.startsWith(sha) ? match.sha : '';
      }
      const sha = args.at(-2) ?? '';
      const exact = exactCommitArgs(sha);
      if (
        !HEX_SHA.test(sha) ||
        !match?.sha.startsWith(sha) ||
        args.length !== exact.length ||
        !args.every((arg, index) => arg === exact[index])
      )
        return null;
      return `\x1e${match.sha}\x002026-09-02T04:08:19Z\x00${match.subject ?? ''}\n\n 1 file changed, 1 insertion(+), 1 deletion(-)\n`;
    },
  };
}

export const MARKDOWN_LINK_RESPONSE =
  '```markdown\n' +
  'Codex’s [60-second wait guidance](https://github.com/openai/codex/issues/31935) causes repeated parent-model requests while subagents work, charging to process the conversation again.\n' +
  '```';

export const SESSION_LINK_RESPONSE =
  String.raw`Launched [code\-coordinate\-1\-native\-session\-skills\-sol](${ARC_IDENTITY.sessionScheme}01a137a5-3d93-71d0-9492-965abeb0fa32), pinned under **packaging**.` +
  '\n\n- **Coordinator:** Sol xhigh, verified on OpenAI.' +
  '\n- **Implementers:** one fresh Sol high writer per round, with fresh Opus high and Sol high reviews.' +
  '\n- **Budget:** USD250 accumulated hard cap, including prior spend.' +
  '\n- **Task:** implement, test and land native skill installation into main. Keep **Label**, with `tag` clarified in the skill.';

export function claudeCostState(modelUsage: Record<string, Record<string, number>>, startTime = 1, sessionId = 's') {
  return { type: 'cost-state', sessionId, startTime, totalDuration: 1, modelUsage };
}

export function worktreeCreationCommand(repositories: readonly string[], suffix = '/.claude/worktrees/worker'): string {
  const quote = (value: string) => "'" + value.replace(/'/g, "''") + "'";
  return (
    "$ErrorActionPreference='Stop'\n$specs=@(" +
    repositories
      .map((repository) => '@{repository=' + quote(repository) + ";base='" + '1'.repeat(40) + "'}")
      .join(',') +
    ')\nforeach($spec in $specs) {\n$spec.worktree=$spec.repository+' +
    quote(suffix) +
    "\n$spec.branch='ship/worker'\nif((git -C $spec.repository rev-parse HEAD).Trim() -ne $spec.base) { throw 'HEAD changed' }\ngit -C $spec.repository worktree add -b $spec.branch $spec.worktree $spec.base\nif($LASTEXITCODE -ne 0){throw 'Worktree creation failed'}\n}"
  );
}
import type { ChildFileChange } from './childartifacts.ts';
import type { TurnComment } from './turncomments.ts';
import type { searchTurns } from './turnsearch.ts';
import type { LivePress } from './composerview.ts';
import { toCard, type TurnCard } from './turncard.ts';
import { ARC_IDENTITY } from './identity.ts';
import type { SessionExport, ExportPage, ExportTurn, ExportNumbers } from './exportdata.ts';
import type { ExportTransaction } from './exportwriter.ts';

export async function sessionSiteFixture(writer: ExportTransaction): Promise<SessionExport> {
  const capturedAt = Date.parse('2026-09-29T12:00:00Z');
  const usage = {
    requests: 2,
    input: 10,
    cacheRead: 20,
    cacheWrite1h: 0,
    cacheWrite5m: 4,
    cacheWrite30m: 0,
    output: 30,
    thinking: 3,
  };
  const numbers: ExportNumbers = {
    parts: [],
    main: { dollars: 2, partial: false },
    delegated: { dollars: 1, partial: false },
    combined: { dollars: 3, partial: false },
    coverage: { usage: 'complete', cost: 'complete' },
  };
  const sessions: SessionExport['sessions'] = [];
  for (const key of ['root', 'child']) {
    const pages: string[] = [];
    const count = key === 'root' ? 22 : 1;
    for (let index = count - 1; index >= 0; index--) {
      const startedAt = capturedAt - 100000 + index * 1000;
      const blocks: ExportTurn['blocks'] = [
        {
          key: `${key}-${index}-prompt`,
          kind: 'prompt',
          text: `Prompt ${index}`,
          at: startedAt,
          sourceOrder: 1,
          notResponse: null,
        },
      ];
      if (index === count - 1)
        for (let prompt = 0; prompt < 13; prompt++)
          blocks.push({
            key: `${key}-${index}-later-${prompt}`,
            kind: 'prompt',
            text: `Later prompt ${prompt}`,
            at: startedAt,
            sourceOrder: prompt + 2,
            notResponse: null,
          });
      blocks.push({
        key: `${key}-${index}-answer`,
        kind: 'answer',
        text:
          index === count - 1
            ? 'Complete answer ' +
              'x'.repeat(70000) +
              ' final sentinel <script>window.attacked=true</script> [outside](https://example.invalid/attack) ![image](https://example.invalid/image)'
            : `Answer ${index}`,
        at: startedAt + 100,
        sourceOrder: 20,
        notResponse: null,
        response: true,
      });
      blocks.push({
        key: `${key}-${index}-commentary`,
        kind: 'commentary',
        text: `Commentary ${index}`,
        at: startedAt + 100,
        sourceOrder: 21,
        notResponse: null,
      });
      const turn: ExportTurn = {
        key: `${key}-${index}`,
        startedAt,
        endedAt: startedAt + 100,
        finished: index !== count - 1,
        interrupted: false,
        model: 'claude-sonnet-4-5',
        provider: null,
        effort: 'high',
        blocks,
        usage,
        usageParts: [],
        relationships: key === 'root' && index === count - 1 ? ['reader-link', 'missing-link'] : [],
        context: { tokens: 34, window: 200000, request: null },
        outputRate: { output: 30, milliseconds: 500 },
        error: null,
        activity: {
          calls: 2,
          failures: 1,
          categories: ['read', 'edit'],
          counts: { edits: 1, reads: 1, searches: 0, commands: 0, agents: 0, coordination: 0, web: 0, other: 0 },
        },
        agents: [],
        files: [{ path: 'src/example.ts', added: 5, removed: 2, isNew: false, reason: null }],
        commits: [],
        changes: 'complete',
      };
      pages.push(
        await writer.spool({
          key: `${key}-page-${index}`,
          session: key,
          turns: [turn],
          compactions: [],
        } satisfies ExportPage),
      );
    }
    sessions.push({
      key,
      agent: key === 'root' ? 'claude' : 'codex',
      title: key === 'root' ? 'Review export' : 'Linked session',
      archived: false,
      agentRun: false,
      pages,
      turnCount: count,
      compactionCount: 0,
      firstRequestCachedTokens: 20,
      numbers,
      parentOutsideExport: false,
      provenance: { sourceBytes: 100, sha256: 'a'.repeat(64) },
      coverage: {
        text: 'complete',
        relationships: key === 'root' ? 'partial' : 'complete',
        context: 'recorded',
        changes: 'recorded',
      },
    });
  }
  return {
    version: 1,
    root: 'root',
    capturedAt,
    sessions,
    relationships: [
      {
        key: 'reader-link',
        from: 'root',
        to: 'child',
        kind: 'reader-started',
        ownership: 'navigation',
        requestedByReader: true,
        coverage: 'complete',
        turn: 'root-21',
      },
      {
        key: 'missing-link',
        from: 'root',
        to: null,
        kind: 'dispatched',
        ownership: 'delegated',
        requestedByReader: false,
        coverage: 'partial',
        reason: 'missing',
        label: 'Missing research',
        turn: 'root-21',
      },
    ],
    omissions: [{ session: 'root', relationship: null, reason: 'missing' }],
    coverage: { text: 'complete', relationships: 'partial', inventory: 'complete' },
    deliberatelyOmitted: ['raw tools', 'reasoning', 'attachments'],
  };
}

// The Codex session of `sessionSiteFixture` as a turn that is still open: one recorded final answer, no completion that
// names the response, and an ordinary message. Both texts hold an image and a link. `ending` changes how the turn ended.
export async function openCodexTurn(
  writer: ExportTransaction,
  model: SessionExport,
  ending: Partial<Pick<ExportTurn, 'error' | 'interrupted'>> = {},
): Promise<string> {
  const session = model.sessions.find((value) => value.agent === 'codex')!;
  const page = await writer.readSpool<ExportPage>(session.pages[0]);
  const [open] = page.turns;
  const rich = '![a shot](shot.png) and [a file](src/a.ts)';
  Object.assign(open, { finished: false }, ending);
  open.blocks = open.blocks.map(({ response: _response, ...block }) =>
    block.kind === 'answer'
      ? { ...block, text: `The final answer.\n\n${rich}` }
      : block.kind === 'commentary'
        ? { ...block, text: `An ordinary message.\n\n${rich}` }
        : block,
  );
  session.pages[0] = await writer.spool(page);
  return open.key;
}

// Records that carry a subagent's returned text into a Claude parent session, one per shape.
// The hand-back attachment follows Claude Code 2.1.304, whose tool result then holds only a pointer.
export const claudeSubagentResult = {
  // A finished foreground `Agent` call: its tool result is the returned text.
  foreground(at: string, launchId: string, agentId: string, description: string, text: string) {
    return {
      type: 'user',
      timestamp: at,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: launchId, content: [{ type: 'text', text }] }],
      },
      toolUseResult: {
        agentId,
        status: 'completed',
        description,
        totalToolUseCount: 3,
        totalTokens: 1000,
        totalDurationMs: 1000,
        content: [{ type: 'text', text }],
      },
    };
  },
  // A background subagent's completion notice, written as a user record.
  notice(at: string, launchId: string, taskId: string, result: string) {
    return {
      type: 'user',
      timestamp: at,
      origin: { kind: 'task-notification' },
      message: {
        role: 'user',
        content: `<task-notification><tool-use-id>${launchId}</tool-use-id><task-id>${taskId}</task-id><status>completed</status><result>${result}</result></task-notification>`,
      },
    };
  },
  // A `SubagentHandback` report queued while the parent works. `rendered` holds the frame the
  // request carried around the report.
  handbackAttachment(at: string, from: string, name: string, report: string, uuid?: string) {
    return {
      type: 'attachment',
      timestamp: at,
      ...(uuid ? { uuid } : {}),
      rendered: [
        {
          content: `<system-reminder id="r1">
Another Claude session sent a message while you were working:
<agent-message from="${from}">
${report}
</agent-message>
</system-reminder id="r1">`,
        },
      ],
      attachment: {
        type: 'queued_command',
        prompt: `<agent-message from="${from}">
${report}
</agent-message>`,
        commandMode: 'prompt',
        origin: {
          kind: 'peer',
          from,
          senderTaskId: from,
          name,
          body: report,
          handback: true,
          handbackReportText: report,
        },
        isMeta: true,
      },
    };
  },
  // A `SubagentHandback` report delivered while the parent is idle.
  handbackMeta(at: string, from: string, report: string, uuid?: string) {
    return {
      type: 'user',
      timestamp: at,
      ...(uuid ? { uuid } : {}),
      isMeta: true,
      origin: { kind: 'peer', from, body: report, handback: true },
      message: {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `<agent-message from="${from}">
${report}
</agent-message>`,
          },
        ],
      },
    };
  },
};

// Synthetic clocks reproduce transcript closure, delayed writes, and resumed work.
export function timelineCheckRecords(
  cwd: string,
  options: {
    close?: number;
    resume?: number;
    lastWork?: number;
    foreground?: boolean;
    noId?: boolean;
    carried?: boolean;
  } = {},
) {
  const start = Date.parse('2026-10-03T03:00:00Z');
  const stamp = (at: number) => new Date(at).toISOString();
  const assistant = (at: number, content: unknown[]) => ({
    type: 'assistant',
    cwd,
    timestamp: stamp(at),
    message: { role: 'assistant', content, stop_reason: 'end_turn' },
  });
  const prompt = (at: number, text: string) => ({
    type: 'user',
    cwd,
    timestamp: stamp(at),
    message: { role: 'user', content: text },
  });
  const parent: object[] = [
    prompt(start, 'Run the synthetic worker'),
    assistant(start + 1000, [
      {
        type: 'tool_use',
        id: 'launch',
        name: 'Agent',
        input: { description: 'Synthetic worker', subagent_type: 'general-purpose' },
      },
    ]),
  ];
  if (!options.noId)
    parent.push({
      type: 'user',
      cwd,
      timestamp: stamp(start + 2000),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'launch', content: 'launched' }] },
      toolUseResult: {
        agentId: 'child',
        status: options.foreground ? 'completed' : 'running',
        description: 'Synthetic worker',
        totalToolUseCount: 0,
        isAsync: !options.foreground,
      },
    });
  if (!options.noId) parent.push(assistant(start + 3000, [{ type: 'text', text: 'The worker started.' }]));
  if (options.close !== undefined)
    parent.push({
      type: 'user',
      cwd,
      timestamp: stamp(options.close),
      origin: { kind: 'task-notification' },
      message: {
        role: 'user',
        content:
          '<task-notification><tool-use-id>launch</tool-use-id><task-id>child</task-id><status>completed</status></task-notification>',
      },
    });
  if (options.carried)
    parent.push(
      prompt(start + 5000, 'Another synthetic turn'),
      assistant(start + 6000, [{ type: 'text', text: 'Finished.' }]),
    );
  const child: object[] = [
    prompt(start + 2000, 'Synthetic child work'),
    assistant(options.lastWork ?? start + 4000, [{ type: 'text', text: 'Child result.' }]),
  ];
  if (options.resume !== undefined) child.push(prompt(options.resume, 'Resume synthetic work'));
  child.push({ type: 'system', subtype: 'turn_duration', timestamp: stamp(start + 7000), durationMs: 1 });
  return { parent, child, start };
}

export const counts = (over: Partial<ToolCounts> = {}): ToolCounts => ({
  edits: 0,
  reads: 0,
  searches: 0,
  commands: 0,
  agents: 0,
  coordination: 0,
  web: 0,
  other: 0,
  ...over,
});

export const turn = (over: Partial<Turn> = {}): Turn => ({
  agent: 'claude',
  sessionId: 'sess',
  sessionTitle: null,
  promptId: 'p',
  startedAt: new Date(2026, 7, 23, 14, 32).getTime(),
  endedAt: new Date(2026, 7, 23, 14, 44).getTime(),
  prompt: 'address the review findings',
  summary: '',
  answers: [],
  model: 'claude-opus-5',
  effort: null,
  files: [],
  agents: [],
  commits: [],
  usage: { requests: 0, input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
  contextTokens: 0,
  contextWindow: null,
  toolUses: 0,
  toolCounts: counts(),
  toolTally: {},
  laterPrompts: [],
  steps: [],
  updates: [],
  stepCount: 0,
  stepKinds: [],
  failedOrdinals: [],
  failures: [],
  skillUses: [],
  skillUseCount: 0,
  interrupted: false,
  finished: true,
  error: null,
  ...over,
});

// One finished subagent with the spend its transcript read gave.
export const subagent = (over: Partial<TurnAgent> = {}): TurnAgent => ({
  id: 'child-1',
  description: 'Parser reviewer',
  agentType: 'general-purpose',
  model: 'claude-opus-5',
  effort: null,
  spend: [],
  spendFound: true,
  spendPartial: false,
  durationMs: 1_000,
  tokens: null,
  toolUses: 1,
  status: 'completed',
  ...over,
});

export const subagentCommitTurn = (): Turn => {
  const shared: TurnCommit = {
    sha: 'abc1234',
    subject: 'Share the parser fix',
    files: 1,
    added: 4,
    removed: 1,
    at: NOW,
    place: null,
    dir: 'c:/repo',
  };
  const childOnly: TurnCommit = {
    sha: 'def5678',
    subject: 'Cover the parser fix',
    files: 1,
    added: 7,
    removed: 0,
    at: NOW + 1,
    place: null,
    dir: 'c:/repo',
  };
  const child: TurnAgent = {
    id: 'child-1',
    description: 'Parser reviewer',
    agentType: 'general-purpose',
    model: 'claude-opus-5',
    effort: null,
    spend: [],
    spendFound: true,
    spendPartial: false,
    durationMs: 1_000,
    tokens: null,
    toolUses: 1,
    status: 'completed',
    commits: [{ ...shared, sha: 'abc1234a' }, childOnly],
    artifacts: {
      files: [],
      commits: ['abc1234a', 'def5678'],
      complete: true,
      revision: 'child-1',
    },
  };
  return turn({ agents: [child], commits: [shared] });
};

// Commit fixtures include repository identity so grouping and payload-size checks use complete rows.
export const COMMIT_FOLDERS = ['c:/repo'];
const OWN_REPOSITORY = { key: 'c:/repo/.git', root: 'c:/repo', own: true };

// Representative repository path length for the heavy fixture's payload-size checks.
const HEAVY_ROOT = 'c:/users/developer/source/repos/agent-diff-review';
const HEAVY_REPOSITORY = { key: `${HEAVY_ROOT}/.git`, root: HEAVY_ROOT, own: true };

// Builds a large subagent turn for per-figure payload-size checks.
// Each subagent has files, full 40-character commit hashes, its own branch, and a linked session.
// The defaults exercise a heavy turn rather than estimate an average turn.
export const heavySubagentTurn = (subagentCount = 4, commitsPerAgent = 13, filesPerAgent = 5): Turn => {
  const agents: TurnAgent[] = [];
  for (let a = 0; a < subagentCount; a++) {
    const commits: TurnCommit[] = [];
    const commitIds: string[] = [];
    for (let c = 0; c < commitsPerAgent; c++) {
      const body = 'a1b2c3d4e5f6a7b8c9d0'.repeat(2);
      const sha = `${a.toString(16).padStart(2, '0')}${c.toString(16).padStart(2, '0')}${body}`.slice(0, 40);
      commits.push({
        sha,
        subject: `Fix the edge case subagent ${a} found while auditing the parser, part ${c}`,
        files: 1,
        added: 12,
        removed: 3,
        at: NOW + a * 10_000 + c,
        place: null,
        dir: HEAVY_ROOT,
        head: { kind: 'branch', name: `ship/audit-parser-${a}` },
        repository: HEAVY_REPOSITORY,
      });
      commitIds.push(sha);
    }
    const files: ChildFileChange[] = [];
    for (let f = 0; f < filesPerAgent; f++) {
      files.push({
        path: `extension/src/deeply/nested/module-${a}-${f}/component-implementation.ts`,
        added: 18,
        removed: 4,
        isNew: false,
      });
    }
    agents.push({
      id: `child-${a}`,
      childSessionId: `5d0c2e7a-91b4-4c3f-8e6d-0a1b2c3d4e${a.toString(16).padStart(2, '0')}`,
      description: `Audit subagent ${a} for the parser regression`,
      agentType: 'general-purpose',
      model: 'claude-opus-5',
      effort: 'high',
      spend: [
        {
          model: 'claude-opus-5',
          usage: {
            requests: 12,
            input: 40_000,
            cacheWrite1h: 0,
            cacheWrite5m: 9_000,
            cacheRead: 300_000,
            output: 8_000,
            thinking: 2_000,
          },
        },
      ],
      spendFound: true,
      spendPartial: false,
      durationMs: 240_000,
      tokens: null,
      toolUses: 71,
      status: 'completed',
      commits,
      artifacts: { files, commits: commitIds, complete: true, revision: `child-${a}` },
    });
  }
  return turn({ agents, commits: [] });
};

// Nested repository identity for commit-record cases.
// Length-sensitive cases use representative subjects, branches, and subagent names.
// The repository key distinguishes this nested repository from the open folder's repository.
const PLANS_REPOSITORY = { key: 'c:/repo/.claude/plans/.git', root: 'c:/repo/.claude/plans', own: false };
const RECORD_AT = new Date(2026, 7, 23, 16, 0).getTime();

// A commit on main in the open folder's repository, written by the turn itself.
export const recordCommit = (
  sha: string,
  subject: string,
  minute: number,
  over: Partial<TurnCommit> = {},
): TurnCommit => ({
  sha,
  subject,
  head: { kind: 'branch', name: 'main' },
  files: 3,
  added: 24,
  removed: 6,
  at: RECORD_AT + minute * 60_000,
  place: null,
  dir: 'c:/repo',
  repository: OWN_REPOSITORY,
  ...over,
});

// A merge that moved main in the open folder's repository. `mergedBranch` is the branch the
// merge brought in, or null where nothing named one.
export const recordLanding = (
  sha: string,
  subject: string,
  minute: number,
  mergedBranch: string | null,
  over: Partial<TurnLanding> = {},
): TurnLanding => ({
  id: `merge-${sha}`,
  sha,
  subject,
  from: mergedBranch ?? sha,
  head: { kind: 'branch', name: 'main' },
  at: RECORD_AT + minute * 60_000,
  place: null,
  dir: 'c:/repo',
  repository: OWN_REPOSITORY,
  mergedBranch,
  ...over,
});

// A commit on main in the repository nested under the open folder.
const planCommit = (sha: string, subject: string, minute: number): TurnCommit =>
  recordCommit(sha, subject, minute, {
    place: null,
    dir: PLANS_REPOSITORY.root,
    repository: PLANS_REPOSITORY,
    files: 1,
    added: 12,
    removed: 2,
  });

// A subagent that made these commits. A null session is a child whose transcript the turn never
// linked, so its name has nothing to open.
export const recordMaker = (
  description: string,
  commits: TurnCommit[],
  session: string | null = `s-${commits[0]?.sha ?? 'none'}`,
): TurnAgent => ({
  id: `agent-${commits[0]?.sha ?? 'none'}`,
  ...(session ? { childSessionId: session } : {}),
  description,
  agentType: 'general-purpose',
  model: 'claude-opus-5',
  effort: 'high',
  spend: [],
  spendFound: true,
  spendPartial: false,
  durationMs: 60_000,
  tokens: null,
  toolUses: 12,
  status: 'completed',
  commits,
  artifacts: {
    files: [],
    commits: commits.map((one) => one.sha),
    complete: true,
    revision: `agent-${commits[0]?.sha ?? 'none'}`,
  },
});

export const LONGEST_COMMIT_SUBJECT =
  "test(payload): weigh a subagent row's own figures and bound a card's repeat pricing";
export const LONGEST_MAKER = 'Fold the Files rows behind a head line and prove the height guard goes red';

export type CommitRecordCase =
  | 'missing'
  | 'recordedZero'
  | 'positive'
  | 'partial'
  | 'longest'
  | 'common'
  | 'grouped'
  | 'fallback'
  | 'detached'
  | 'worktree'
  | 'makerWithoutSession'
  | 'subagentRecord'
  | 'landingOnly'
  | 'manyGroups';

export function commitRecordMatrix(): Record<CommitRecordCase, Turn> {
  const onRepairs = { head: { kind: 'branch', name: 'ship/commit-record-repairs' } } as const;
  const repair = recordCommit('184751b0', 'fix(timeline): repair four defects in the commits record', 6, {
    ...onRepairs,
    files: 9,
    added: 201,
    removed: 29,
  });
  const plan = planCommit('5e0c1d2a', 'plan(commit-record-repairs): record the repair and its follow-up work', 50);
  const repairLanding = (mergedBranch: string | null) =>
    recordLanding(
      'c36e7b5b',
      'fix(timeline): repair the landing row, the Commits heading and the maker clause',
      49,
      mergedBranch,
    );
  // The owner's turn: a topic branch that merged into main, and a commit in the nested repository.
  const owner = (mergedBranch: string | null): Turn =>
    turn({
      commits: [repair, plan],
      landings: [repairLanding(mergedBranch)],
      agents: [recordMaker('Fix the commit record rows', [repair])],
    });
  const longest = recordCommit('a3f9c21e', LONGEST_COMMIT_SUBJECT, 8, { ...onRepairs, added: 1284, removed: 1076 });
  const longestMade = recordCommit('7c41d0e2', LONGEST_COMMIT_SUBJECT, 9, { ...onRepairs, added: 96, removed: 4 });
  // The run: six topic branches that each merged into main, two of them with a second commit, and
  // one plans commit after each merge. Twenty facts in all.
  const phases = ['a', 'b', 'c', 'd', 'e', 'f'];
  const phaseCommits = (phase: string, index: number): TurnCommit[] => {
    const head = { kind: 'branch' as const, name: `ship/subagent-evidence-${phase}` };
    const name = phase.toUpperCase();
    return [
      recordCommit(`${index + 1}0e1d2c3`, `feat(subagents): build phase ${name} of the subagent evidence`, index * 20, {
        head,
      }),
      ...(index === 1 || index === 2
        ? [
            recordCommit(`${index + 1}1f2e3d4`, `fix(subagents): answer the review of phase ${name}`, index * 20 + 8, {
              head,
            }),
          ]
        : []),
    ];
  };
  const onEvidence = { head: { kind: 'branch', name: 'ship/subagent-evidence-b' } } as const;
  const childOwn = [
    recordCommit('9d7be30', 'test(card): measure the open card at the three panel widths', 4, onEvidence),
    recordCommit('b83e0d1', 'fix(rail): keep the pinned row in view when the rail narrows', 5, onEvidence),
  ];
  return {
    missing: turn(),
    recordedZero: turn({
      commits: [recordCommit('0d5b7a2', 'chore(release): retag the release', 1, { files: 0, added: 0, removed: 0 })],
    }),
    positive: turn({
      commits: [
        recordCommit('184751b0', 'fix(timeline): repair four defects in the commits record', 1, {
          added: 201,
          removed: 29,
        }),
      ],
    }),
    partial: turn({
      commits: [recordCommit('6816be3', 'feat(card): draw the added figure alone', 1, { added: 42, removed: 0 })],
    }),
    longest: turn({
      commits: [longest, longestMade, plan],
      landings: [repairLanding('ship/commit-record-repairs')],
      agents: [recordMaker(LONGEST_MAKER, [longestMade])],
    }),
    common: turn({
      agents: [
        recordMaker('Implement Phase B', [
          recordCommit('4f2a91c', 'feat(card): fold the Files, Subagents and Commits sections', 1),
        ]),
      ],
    }),
    grouped: owner('ship/commit-record-repairs'),
    fallback: owner(null),
    detached: turn({
      commits: [
        recordCommit('aa11bb2', 'fix(git): read a detached head', 1, { head: { kind: 'detached' } }),
        recordCommit('cc33dd4', 'test(git): cover the detached head', 2),
      ],
    }),
    worktree: turn({
      commits: [
        recordCommit('b83e0d1', 'fix(rail): keep the pinned row in view when the rail narrows', 1, {
          head: { kind: 'branch', name: 'fix/rail-pin' },
          place: { kind: 'worktree', dir: 'c:/repo-trees/rail-review' },
          dir: 'c:/repo-trees/rail-review',
        }),
      ],
    }),
    makerWithoutSession: turn({
      agents: [recordMaker('Read the reflog', [recordCommit('e5f6a7b', 'docs(git): name the reflog fields', 1)], null)],
    }),
    subagentRecord: turn({
      commits: [recordCommit('4f2a91c', 'feat(card): fold the Files, Subagents and Commits sections', 1)],
      agents: [recordMaker(LONGEST_MAKER, childOwn)],
    }),
    landingOnly: turn({ landings: [repairLanding(null)] }),
    manyGroups: turn({
      commits: phases.map((phase, index) =>
        planCommit(
          `${index + 1}a0b1c2d`,
          `plan(subagent-evidence): record phase ${phase.toUpperCase()}`,
          index * 20 + 15,
        ),
      ),
      landings: phases.map((phase, index) =>
        recordLanding(
          `${index + 1}c0d1e2f`,
          `Merge ship/subagent-evidence-${phase}`,
          index * 20 + 12,
          `ship/subagent-evidence-${phase}`,
        ),
      ),
      agents: phases.map((phase, index) =>
        recordMaker(`Implement Phase ${phase.toUpperCase()}`, phaseCommits(phase, index)),
      ),
    }),
  };
}

// The matrix as the host sends it, one card for each case. A browser test swaps a case's rows
// into the card it measures.
export function commitRecordCards(): Record<CommitRecordCase, TurnCard> {
  const turns = commitRecordMatrix();
  return Object.fromEntries(
    (Object.keys(turns) as CommitRecordCase[]).map((name) => [name, toCard(turns[name], false, NOW, COMMIT_FOLDERS)]),
  ) as Record<CommitRecordCase, TurnCard>;
}

export const livePress = (over: Partial<LivePress> = {}): LivePress => ({
  sessionId: 'sess',
  agent: 'claude',
  kind: 'prompt',
  text: 'Keep the live prompt visible.',
  reply: '',
  at: 2_000,
  midTurn: false,
  ran: true,
  started: true,
  failed: false,
  reason: '',
  ...over,
});

// Builds a recorded Claude skill use with a path. Fields can be overridden for either agent.
export const skillUse = (over: Partial<TurnSkillUse> = {}): TurnSkillUse => ({
  sourceId: 'call-skill',
  name: 'polish',
  path: 'C:/Users/dev/.claude/skills/polish/SKILL.md',
  at: new Date(2026, 7, 23, 14, 33).getTime(),
  evidence: 'recorded',
  ...over,
});

export const NOW = new Date(2026, 7, 23, 20, 0).getTime();

export const compaction = (over: Partial<Compaction> = {}): Compaction => ({
  sessionId: 'sess',
  at: new Date(2026, 7, 23, 15, 5).getTime(),
  contextBefore: 629_292,
  contextAfter: 14_172,
  droppedTokens: 615_120,
  durationMs: 147_691,
  trigger: 'manual',
  model: 'claude-opus-5',
  summary: '# What carried over',
  ...over,
});

export const MB = 1024 * 1024;

export const entry = (over: Partial<Parameters<typeof searchTurns>[0][0]> = {}) => ({
  key: 'k',
  sessionId: 's',
  sessionTitle: 'A session',
  agent: 'Claude',
  startedAt: 1000,
  prompt: '',
  summary: '',
  ...over,
});

// Shared turn timestamp used by the turn and comment fixtures.
export const TURN_AT = new Date(2026, 7, 23, 14, 32).getTime();

export const comment = (over: Partial<TurnComment> = {}): TurnComment => ({
  id: 'n1',
  sessionId: 'sess',
  turnKey: 'sess:' + TURN_AT,
  part: 'summary',
  quote: 'the tokenizer now walks a table',
  note: 'Measure this on the hot path first.',
  headline: 'Rewrote the tokenizer to be table driven.',
  sessionTitle: 'Fix the parser',
  turnAt: TURN_AT,
  at: TURN_AT + 60_000,
  ...over,
});

// A forward checkpoint after structured cloning at the progressive worker boundary.
// Structured clone keeps enumerable string-keyed properties. This helper rewraps two buffers. The worker also rewraps optional `skippedFragment`.
export function throughStructuredClone<
  Checkpoint extends {
    lineFragment: Buffer;
    contentAnchor: { bytes: Buffer };
  },
>(checkpoint: Checkpoint): Checkpoint {
  const copy = structuredClone(checkpoint);
  copy.lineFragment = Buffer.from(copy.lineFragment);
  copy.contentAnchor.bytes = Buffer.from(copy.contentAnchor.bytes);
  return copy;
}

// Finished `sdk-cli` transcript with one prompt and a file change.
// The classifier permits this entrypoint's file change in an agent run.
// Large `padding` exercises whole-file classification beyond a 256 KB tail.
export function sdkFileChangeTranscript(padding = 'ok'): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'p1',
      timestamp: at(0),
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'text', text: 'write the plan file' }] },
    },
    {
      type: 'assistant',
      timestamp: at(1),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: '.claude/plans/plan.md' } }],
      },
    },
    {
      type: 'user',
      timestamp: at(2),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: padding }] },
    },
    {
      type: 'assistant',
      timestamp: at(3),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Wrote the plan.' }],
      },
    },
  ];
}

// A finished sdk-cli transcript from `claude -p "/hello"`. Its slash command has no origin.
// Claude Code adds an `isMeta` expansion and an unattended `stop_hook_summary`.
// Padding above 256 KB exercises whole-file and tail readers.
export function sdkSlashCommandTranscript(padding = 'ok'): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'p1',
      timestamp: at(0),
      entrypoint: 'sdk-cli',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: '<command-message>hello</command-message>\n<command-name>/hello</command-name>' },
        ],
      },
    },
    {
      type: 'user',
      timestamp: at(1),
      isMeta: true,
      message: { role: 'user', content: [{ type: 'text', text: 'Say hello back' }] },
    },
    {
      type: 'assistant',
      timestamp: at(2),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'echo hi' } }],
      },
    },
    {
      type: 'user',
      timestamp: at(3),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: padding }] },
    },
    {
      type: 'assistant',
      timestamp: at(4),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Hello!' }],
      },
    },
    { type: 'system', timestamp: at(5), subtype: 'stop_hook_summary' },
  ];
}

// A finished `claude --bg` transcript. Its first prompt has `sessionKind: 'bg'` and a human origin.
// It includes a remote-control `bridge-session` record, an unattended `turn_duration`, and a changed file.
// Padding above 256 KB exercises whole-file and tail readers.
export function bgSessionTranscript(padding = 'ok'): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'p1',
      timestamp: at(0),
      entrypoint: 'cli',
      origin: { kind: 'human' },
      promptSource: 'typed',
      turnOrigin: 'human',
      sessionKind: 'bg',
      message: { role: 'user', content: [{ type: 'text', text: 'fix the failing lint rule' }] },
    },
    {
      type: 'bridge-session',
      timestamp: at(1),
      sessionId: 'sess',
      bridgeSessionId: 'bridge-1',
      lastSequenceNum: 1,
      ownerAccountUuid: 'acct-1',
      ownerOrganizationUuid: 'org-1',
    },
    { type: 'system', timestamp: at(2), subtype: 'stop_hook_summary' },
    {
      type: 'assistant',
      timestamp: at(3),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'lint.config.ts' } }],
      },
    },
    {
      type: 'user',
      timestamp: at(4),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: padding }] },
    },
    { type: 'system', timestamp: at(5), subtype: 'turn_duration' },
    {
      type: 'assistant',
      timestamp: at(6),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Fixed the rule.' }],
      },
    },
  ];
}

// A finished background session with a second prompt from its dispatching agent.
// The first prompt has a human origin. A `bridge-session` record and an `automode-blocked` denial follow.
// The follow-up has `entrypoint: 'sdk-cli'` and `promptSource: 'sdk'`, with no origin.
// Padding above 256 KB exercises whole-file and tail readers.
export function bgWorkerFollowUpTranscript(padding = 'ok'): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'p1',
      timestamp: at(0),
      entrypoint: 'cli',
      origin: { kind: 'human' },
      promptSource: 'typed',
      sessionKind: 'bg',
      message: { role: 'user', content: [{ type: 'text', text: 'review the saved-views prototype' }] },
    },
    {
      type: 'bridge-session',
      timestamp: at(1),
      sessionId: 'sess',
      bridgeSessionId: 'bridge-1',
      lastSequenceNum: 1,
      ownerAccountUuid: 'acct-1',
      ownerOrganizationUuid: 'org-1',
    },
    { type: 'system', timestamp: at(2), subtype: 'stop_hook_summary' },
    {
      type: 'user',
      timestamp: at(3),
      toolDenialKind: 'automode-blocked',
      message: { role: 'user', content: [] },
    },
    {
      type: 'user',
      promptId: 'p2',
      timestamp: at(4),
      entrypoint: 'sdk-cli',
      promptSource: 'sdk',
      message: { role: 'user', content: [{ type: 'text', text: 'continue the review and report back' }] },
    },
    { type: 'system', timestamp: at(5), subtype: 'turn_duration' },
    {
      type: 'assistant',
      timestamp: at(6),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: 'e1', name: 'Read', input: { file_path: 'saved-views.ts' } }],
      },
    },
    {
      type: 'user',
      timestamp: at(7),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: padding }] },
    },
    {
      type: 'assistant',
      timestamp: at(8),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Reviewed the prototype.' }],
      },
    },
  ];
}

// A finished background session that remained unattended past the stop hook.
// Its answer is Claude Code's `away_summary` recap.
// Padding above 256 KB exercises whole-file and tail readers.
export function bgAwaySummaryTranscript(padding = 'ok'): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'p1',
      timestamp: at(0),
      entrypoint: 'cli',
      origin: { kind: 'human' },
      promptSource: 'typed',
      sessionKind: 'bg',
      message: { role: 'user', content: [{ type: 'text', text: 'review the saved-views prototype' }] },
    },
    {
      type: 'assistant',
      timestamp: at(1),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: 'e1', name: 'Read', input: { file_path: 'saved-views.ts' } }],
      },
    },
    {
      type: 'user',
      timestamp: at(2),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: padding }] },
    },
    {
      type: 'assistant',
      timestamp: at(3),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Reviewed the prototype.' }],
      },
    },
    {
      type: 'system',
      timestamp: at(4),
      subtype: 'away_summary',
      content: 'Goal was to review the saved-views prototype and report back. (disable recaps in /config)',
    },
  ];
}

// A finished `claude -p --resume` transcript with two typed prompts. Neither prompt has a human origin.
// Padding above 256 KB exercises whole-file and tail readers.
export function resumedSdkTranscript(padding = 'ok'): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'p1',
      timestamp: at(0),
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'text', text: 'review the diff' }] },
    },
    {
      type: 'assistant',
      timestamp: at(1),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Looks fine.' }],
      },
    },
    {
      type: 'user',
      timestamp: at(2),
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'text', text: 'now check the tests' }] },
    },
    {
      type: 'assistant',
      timestamp: at(3),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test' } }],
      },
    },
    {
      type: 'user',
      timestamp: at(4),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: padding }] },
    },
    {
      type: 'assistant',
      timestamp: at(5),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Tests pass.' }],
      },
    },
  ];
}

// An sdk-cli transcript inside its first turn. It contains a typed prompt, tool call, and tool result, with no finished turn.
// `entrypoint` sets the entrypoint on every record. SDK entrypoints add `promptSource: 'sdk'` to the prompt.
// `origin` sets the prompt's origin. Padding above 256 KB exercises whole-file and tail readers.
export function runningSdkTranscript(
  options: { padding?: string; entrypoint?: string; origin?: { kind: string } } = {},
): object[] {
  const { padding = 'ok', entrypoint = 'sdk-cli', origin } = options;
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'p1',
      timestamp: at(0),
      entrypoint,
      ...(entrypoint.startsWith('sdk-') ? { promptSource: 'sdk' } : {}),
      ...(origin ? { origin } : {}),
      message: { role: 'user', content: [{ type: 'text', text: 'review the candidate commit' }] },
    },
    {
      type: 'assistant',
      timestamp: at(1),
      entrypoint,
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'git show HEAD' } }],
      },
    },
    {
      type: 'user',
      timestamp: at(2),
      entrypoint,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: padding }] },
    },
  ];
}

// A finished Claude transcript of `turns` turns with the prompts `turn 0` onward. Each answer holds more than 64 KiB of
// text, so 21 turns span more than 1 MiB and one older page reads at least two 1 MiB chunks.
export function largeClaudeTurns(turns = 60): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return Array.from({ length: turns }, (_, index) => [
    {
      type: 'user',
      promptId: `p${index}`,
      timestamp: at(2 * index),
      message: { role: 'user', content: [{ type: 'text', text: `turn ${index}` }] },
    },
    {
      type: 'assistant',
      timestamp: at(2 * index + 1),
      message: {
        role: 'assistant',
        id: `m${index}`,
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: `answer ${index} ${'x'.repeat(64 * 1024)}` }],
      },
    },
  ]).flat();
}

// Worker source text to put before the worker source. It runs `action` once, at the first open of `file` after a read
// of 1 MiB from a descriptor of `file` returns, and before that open. It then puts back the functions that it wrapped.
// `action` is JavaScript with `fs` and `file` in scope.
export function afterChunkReadPrelude(file: string, action: string): string {
  return `{
    const fs = require('node:fs');
    const file = ${JSON.stringify(file)};
    const readSync = fs.readSync;
    const openSync = fs.openSync;
    const closeSync = fs.closeSync;
    const descriptors = new Set();
    let armed = false;
    fs.readSync = function (...args) {
      const count = readSync.apply(this, args);
      if (descriptors.has(args[0]) && args[3] === 1024 * 1024) armed = true;
      return count;
    };
    fs.closeSync = function (descriptor, ...rest) {
      descriptors.delete(descriptor);
      return closeSync.call(this, descriptor, ...rest);
    };
    fs.openSync = function (target, ...rest) {
      if (String(target) !== file) return openSync.call(this, target, ...rest);
      if (armed) {
        fs.readSync = readSync;
        fs.openSync = openSync;
        fs.closeSync = closeSync;
        ${action}
        return openSync.call(this, target, ...rest);
      }
      const descriptor = openSync.call(this, target, ...rest);
      descriptors.add(descriptor);
      return descriptor;
    };
  }
`;
}

export const powershellDispatchCommand =
  "$runPath='C:/fixtures/arc/.claude/ship-logs/2026-09-30-rail-head-phase3-132913-758280594ce0090c'\n" +
  "python C:/tools/dispatch.py --runner claude --model claude-opus-5-5 --effort high --cwd 'C:/fixtures/arc/.claude/worktrees/2026-09-30-rail-head-phase3-132913-758280594ce0090c' --prompt (Join-Path $runPath 'implementation-prompt.md') --log (Join-Path $runPath 'implementation.log') --name rail-head-phase3-implement --add-dir C:/fixtures/arc --notify-thread 01a0eea1-3eec-7832-affb-83676f62b6a0 --arc-dispatch | Tee-Object -FilePath (Join-Path $runPath 'implementation-launch.txt')";

export const powershellDispatchExecution = {
  type: 'CommandExecution',
  id: 'exec-3b1ba415-d922-4de5-8953-f32c4e7d1dd3',
  command: ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '-Command', powershellDispatchCommand],
  cwd: 'file:///C:/fixtures/arc',
  parsed_cmd: [{ type: 'unknown', cmd: powershellDispatchCommand }],
  source: 'unified_exec_startup',
  status: 'completed',
  stdout: `${ARC_IDENTITY.environmentPrefix}DISPATCH_SESSION={"agent":"claude","session_id":"3f99580e","name":"rail-head-phase3-implement"}\r\n`,
  stderr: '',
  exit_code: 0,
};

export const CLAUDE_CLI_SESSION = '00000000-0000-4000-8000-0000000000c1';

// The one-line result of a `claude -p --output-format json` run, with made-up figures.
export const claudeCliResult = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 4_200,
  num_turns: 2,
  result: 'Example report',
  session_id: CLAUDE_CLI_SESSION,
  total_cost_usd: 0.25,
  usage: {
    input_tokens: 100,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: 20,
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
  },
  modelUsage: {
    'claude-haiku-5-5': {
      inputTokens: 100,
      outputTokens: 20,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      thinkingTokens: 0,
      costUSD: 0.25,
      contextWindow: 200_000,
      canonicalModel: 'claude-haiku-5-5',
      costBasis: 'list',
    },
  },
  permission_denials: [],
  ...over,
});

// The transcript record of a call that Claude's auto mode blocked, as Claude Code 2.1.358 writes it.
export function claudeDenialRecord({
  id = 'call-1',
  sessionId = CLAUDE_CLI_SESSION,
  reason = '[Example Category].',
  after = '',
}: { id?: string; sessionId?: string; reason?: string; after?: string } = {}) {
  const lead = 'Permission for this action was denied by the example classifier. Reason: ';
  const advice = ' Continue with other work. Ask before you try this action again.';
  const text = lead + reason + advice + after;
  return {
    type: 'user',
    uuid: `denial-${id}`,
    isSidechain: false,
    sessionId,
    message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: true, tool_use_id: id }] },
    toolUseResult: `Error: ${text}`,
    toolDenialKind: 'automode-blocked',
    toolRefusal: { lead, advice },
    permissionDecision: {
      decision: 'reject',
      source: 'config',
      reasonType: 'classifier',
      reasonCode: 'classifier:auto-mode',
      classifierCategory: 'example_category',
    },
  };
}

export const claudeCliHeredocCommand = `set -eu
claude -p --model claude-haiku-5-5 --output-format json <<'EOF'
Example prompt that isn't long.
claude -p is only a phrase in this prompt.
EOF`;

// A completed command as Codex 0.177.4 to 0.180 records it, with `aggregated_output` and no `stdout`.
export const claudeCliExecution = (
  output: string = JSON.stringify(claudeCliResult()),
  command = claudeCliHeredocCommand,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  type: 'CommandExecution',
  id: 'exec-claude-cli',
  command: ['/bin/bash', '-lc', command],
  cwd: 'file:///fixtures/repo',
  parsed_cmd: [{ type: 'unknown', cmd: command }],
  status: 'completed',
  aggregated_output: output,
  exit_code: 0,
  ...over,
});

// One finished Codex turn that ran the given commands.
export const claudeCliRollout = (...items: Record<string, unknown>[]): string => {
  const at = (second: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, second)).toISOString();
  return [
    { type: 'session_meta', timestamp: at(0), payload: { id: 'parent', source: 'cli', model_provider: 'openai' } },
    { type: 'event_msg', timestamp: at(1), payload: { type: 'task_started', turn_id: 'own' } },
    { type: 'turn_context', timestamp: at(2), payload: { turn_id: 'own', model: 'gpt-5.6-sol' } },
    { type: 'event_msg', timestamp: at(3), payload: { type: 'user_message', message: 'Example request' } },
    ...items.map((item, index) => ({
      type: 'event_msg',
      timestamp: at(4 + index),
      payload: { type: 'item_completed', turn_id: 'own', item },
    })),
    { type: 'event_msg', timestamp: at(50), payload: { type: 'task_complete', turn_id: 'own' } },
  ]
    .map((record) => JSON.stringify(record) + '\n')
    .join('');
};

export function claudeDispatchTranscript(
  command: string,
  output: string,
  toolUseId = 'dispatch-1',
  background = false,
): object[] {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  return [
    {
      type: 'user',
      promptId: 'dispatch-prompt',
      timestamp: at(0),
      message: { role: 'user', content: [{ type: 'text', text: 'start another session' }] },
    },
    {
      type: 'assistant',
      timestamp: at(1),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [
          {
            type: 'tool_use',
            id: toolUseId,
            name: 'Bash',
            input: { command, ...(background ? { run_in_background: true } : {}) },
          },
        ],
      },
    },
    {
      type: 'user',
      timestamp: at(2),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: output }] },
      toolUseResult: { stdout: output, stderr: '' },
    },
  ];
}

// Claude compaction requests with measured costs, each beside its preceding main request.
// The main request sends 2 uncached tokens. It reads `previousRead` and writes `previousWrite` at the supplied `lifetime`.
// It precedes compaction by `idleMinutes`. `firstRead` is the first request's cache read, when the row is cold.
// `summaryChars` gives the stored summary length. `postTokens` gives the recorded size when a boundary matches.
// `realCost` prices the measured request at published rates.
export interface CompactionCalibrationRow {
  name: string;
  model: string;
  trigger: 'auto' | 'manual';
  previousRead: number;
  previousWrite: number;
  firstRead: number | null;
  idleMinutes: number;
  lifetime: '5m' | '1h';
  summaryChars: number;
  postTokens: number | null;
  realCost: number;
}

// The input side of the request before a row's compaction.
export function previousContextOf(row: CompactionCalibrationRow): number {
  return 2 + row.previousRead + row.previousWrite;
}

export const COMPACTION_SAMPLES: readonly CompactionCalibrationRow[] = [
  {
    name: 'C3',
    model: 'claude-opus-5',
    trigger: 'auto',
    previousRead: 166_768,
    previousWrite: 113,
    firstRead: null,
    idleMinutes: 1 / 3,
    lifetime: '5m',
    summaryChars: 6_266,
    postTokens: 3_047,
    realCost: 0.1815,
  },
  {
    name: 'C10 a',
    model: 'claude-sonnet-5',
    trigger: 'auto',
    previousRead: 156_913,
    previousWrite: 21_907,
    firstRead: null,
    idleMinutes: 1 / 3,
    lifetime: '5m',
    summaryChars: 6_034,
    postTokens: 3_090,
    realCost: 0.1022,
  },
  {
    name: 'C10o a',
    model: 'claude-sonnet-5',
    trigger: 'auto',
    previousRead: 156_913,
    previousWrite: 21_702,
    firstRead: null,
    idleMinutes: 1 / 3,
    lifetime: '5m',
    summaryChars: 4_566,
    postTokens: 2_678,
    realCost: 0.0926,
  },
  {
    name: '630c5f4e cold on claude-opus-5',
    model: 'claude-opus-5',
    trigger: 'manual',
    previousRead: 259_151,
    previousWrite: 601,
    firstRead: 12_582,
    idleMinutes: 72,
    lifetime: '1h',
    summaryChars: 17_192,
    postTokens: null,
    realCost: 1.5671,
  },
  {
    name: '630c5f4e warm',
    model: 'claude-opus-5-5',
    trigger: 'manual',
    previousRead: 213_428,
    previousWrite: 1_072,
    firstRead: null,
    idleMinutes: 29,
    lifetime: '1h',
    summaryChars: 19_326,
    postTokens: null,
    realCost: 0.2078,
  },
  {
    name: '386c0253 cold',
    model: 'claude-opus-5-5',
    trigger: 'manual',
    previousRead: 228_615,
    previousWrite: 1_473,
    firstRead: 10_086,
    idleMinutes: 818,
    lifetime: '1h',
    summaryChars: 18_532,
    postTokens: null,
    realCost: 1.0501,
  },
  {
    name: '630c5f4e cold on claude-opus-5-5',
    model: 'claude-opus-5-5',
    trigger: 'manual',
    previousRead: 152_863,
    previousWrite: 898,
    firstRead: 12_582,
    idleMinutes: 996,
    lifetime: '1h',
    summaryChars: 18_003,
    postTokens: null,
    realCost: 0.737,
  },
  {
    name: '0d62124b warm',
    model: 'claude-opus-5-5',
    trigger: 'manual',
    previousRead: 84_939,
    previousWrite: 2_877,
    firstRead: null,
    idleMinutes: 2,
    lifetime: '5m',
    summaryChars: 6_380,
    postTokens: null,
    realCost: 0.0868,
  },
  {
    name: 'b8bab4d2 cold',
    model: 'claude-opus-5-5',
    trigger: 'manual',
    previousRead: 102_348,
    previousWrite: 419,
    firstRead: 10_086,
    idleMinutes: 1_309,
    lifetime: '1h',
    summaryChars: 5_177,
    postTokens: null,
    realCost: 0.413,
  },
  {
    name: 'fb1756cf warm after a cache miss',
    model: 'claude-opus-5-5',
    trigger: 'manual',
    previousRead: 10_086,
    previousWrite: 126_961,
    firstRead: null,
    idleMinutes: 1.5,
    lifetime: '5m',
    summaryChars: 10_634,
    postTokens: null,
    realCost: 0.714,
  },
];

export interface ClaudeCompactionTranscriptOptions {
  // How long after each answer its compaction record is written.
  gapMs?: number;
  answerOutput?: number;
  // How long the compaction request ran, as its boundary records it.
  durationMs?: number;
  // Write each summary before its boundary. Claude Code writes them in either order.
  summaryFirst?: boolean;
  // Leave every answer without a clock.
  untimedAnswers?: boolean;
  // How many prompt, answer and compaction rounds the session runs, each a minute after the last.
  rounds?: number;
  // Mark every line as a child agent's, as a child transcript records it.
  sidechain?: boolean;
}

// One Claude session that answers a prompt, compacts `gapMs` after that answer, and repeats that
// for each round. Each answer reads and writes what the row's previous request did. A row with a
// first read opens the session with a request that reads that prefix back.
export function claudeCompactionTranscript(
  row: CompactionCalibrationRow,
  {
    gapMs = row.idleMinutes * 60_000,
    answerOutput = 500,
    durationMs,
    summaryFirst = false,
    untimedAnswers = false,
    rounds = 1,
    sidechain = false,
  }: ClaudeCompactionTranscriptOptions = {},
): object[] {
  const iso = (ms: number) => new Date(ms).toISOString();
  const side = sidechain ? { isSidechain: true } : {};
  const base = Date.UTC(2026, 8, 20, 10, 0, 0);
  const summaryText = 'This session is being continued from a previous conversation.'.padEnd(row.summaryChars, '.');
  const answer = (id: string, at: number, usage: object) => ({
    type: 'assistant',
    uuid: id,
    ...(untimedAnswers ? {} : { timestamp: iso(at) }),
    ...side,
    message: { id, model: row.model, stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }], usage },
  });
  const opening =
    row.firstRead === null
      ? []
      : [
          {
            type: 'user',
            uuid: 'prompt-0',
            timestamp: iso(base - 120_000),
            ...side,
            message: { role: 'user', content: 'start' },
          },
          answer('answer-0', base - 119_000, {
            input_tokens: 2,
            cache_read_input_tokens: row.firstRead,
            output_tokens: 100,
          }),
        ];
  const compacted = Array.from({ length: rounds }, (_, index) => {
    const n = index + 1;
    const start = base + index * (gapMs + 60_000);
    const answerAt = start + 1_000;
    const compactedAt = answerAt + gapMs;
    const boundary = {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: `boundary-${n}`,
      timestamp: iso(compactedAt),
      ...side,
      compactMetadata: {
        trigger: row.trigger,
        preTokens: previousContextOf(row),
        // Missing measured `postTokens` uses `summaryChars / 4`, deliberately differing from pricing's `summaryChars / 2.2` to distinguish the output source.
        postTokens: row.postTokens ?? Math.round(row.summaryChars / 4),
        ...(durationMs === undefined ? {} : { durationMs }),
      },
    };
    const summary = {
      type: 'user',
      uuid: `summary-${n}`,
      timestamp: iso(compactedAt + 1),
      isCompactSummary: true,
      ...side,
      message: { role: 'user', content: summaryText },
    };
    return [
      {
        type: 'user',
        uuid: `prompt-${n}`,
        timestamp: iso(start),
        ...side,
        message: { role: 'user', content: 'keep going' },
      },
      answer(`answer-${n}`, answerAt, {
        input_tokens: 2,
        cache_read_input_tokens: row.previousRead,
        cache_creation_input_tokens: row.previousWrite,
        cache_creation:
          row.lifetime === '1h'
            ? { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: row.previousWrite }
            : { ephemeral_5m_input_tokens: row.previousWrite, ephemeral_1h_input_tokens: 0 },
        output_tokens: answerOutput,
      }),
      ...(summaryFirst ? [summary, boundary] : [boundary, summary]),
    ];
  }).flat();
  return [...opening, ...compacted];
}
export function codexContextRecords(session = 's1', compacted = false): Array<Record<string, any>> {
  const message = (role: string, text: string) => ({ type: 'message', role, content: [{ type: 'input_text', text }] });
  const history = [
    message('developer', 'Use the project instructions. '.repeat(40)),
    message('user', 'Explain the parser. '.repeat(200)),
    { type: 'function_call', call_id: 'read', name: 'exec_command', arguments: '{"cmd":"rg parser"}' },
    { type: 'function_call_output', call_id: 'read', output: 'Untruncated original output. '.repeat(400) },
    message('assistant', 'The parser reads the latest session. '.repeat(50)),
  ];
  const records = [
    {
      type: 'session_meta',
      payload: { id: session, cli_version: '0.160.0', base_instructions: { text: 'You are a coding assistant.' } },
    },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'context-turn', model_context_window: 20_000 } },
    { type: 'turn_context', payload: { turn_id: 'context-turn', model: 'gpt-6.1-sol' } },
    ...(compacted
      ? [
          { type: 'response_item', payload: message('user', 'Discarded input. '.repeat(10_000)) },
          {
            type: 'compacted',
            payload: {
              window_number: 2,
              replacement_history: [...history, { type: 'compaction', encrypted_content: 'opaque' }],
            },
          },
        ]
      : history.map((payload) => ({ type: 'response_item', payload }))),
    { type: 'turn_context', payload: { turn_id: 'context-turn', model: 'gpt-6.1-sol' } },
    {
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          model_context_window: 20_000,
          last_token_usage: { input_tokens: 10_000, cached_input_tokens: 9_000, output_tokens: 100 },
          total_token_usage: { input_tokens: 9_000_000 },
        },
      },
    },
  ];
  return records.map((record, index) => ({
    ...record,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  }));
}

// Native child billing shares the parent's session_id and keeps its own thread_id.
// The advisor probe session: Claude Code with `--model haiku --advisor sonnet`. One response
// consulted the advisor and was recorded as three content-block records with one shared usage.
export const ADVISOR_EXECUTOR = 'claude-haiku-5-5';
export const ADVISOR_MODEL = 'claude-sonnet-5-5';
// The cost-state `modelUsage` of the probe session, with the CLI's own prices.
export const ADVISOR_MODEL_USAGE = {
  [ADVISOR_EXECUTOR]: {
    inputTokens: 4,
    outputTokens: 41,
    cacheReadInputTokens: 43227,
    cacheCreationInputTokens: 43471,
    costUSD: 0.00912907,
  },
  [ADVISOR_MODEL]: {
    inputTokens: 44807,
    outputTokens: 492,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    costUSD: 0.094534,
  },
};

export interface AdvisorIteration {
  type: string;
  model?: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cache_creation: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number };
}

export function advisorIteration(over: Partial<AdvisorIteration> = {}): AdvisorIteration {
  const write5m = over.cache_creation?.ephemeral_5m_input_tokens ?? 0;
  const write1h = over.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return {
    type: 'message',
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: write5m + write1h,
    cache_creation: { ephemeral_5m_input_tokens: write5m, ephemeral_1h_input_tokens: write1h },
    ...over,
  };
}

// The probe response's iterations: an executor pass, the advisor consultation, then the executor's answer pass.
export const ADVISOR_ITERATIONS: readonly AdvisorIteration[] = [
  advisorIteration({
    input_tokens: 2,
    output_tokens: 26,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 43227 },
  }),
  advisorIteration({ type: 'advisor_message', model: ADVISOR_MODEL, input_tokens: 44807, output_tokens: 492 }),
  advisorIteration({
    input_tokens: 2,
    output_tokens: 15,
    cache_read_input_tokens: 43227,
    cache_creation: { ephemeral_5m_input_tokens: 244, ephemeral_1h_input_tokens: 0 },
  }),
];

export const PER_PASS_ITERATIONS: readonly AdvisorIteration[] = [
  advisorIteration({
    input_tokens: 2,
    output_tokens: 179,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 65580 },
  }),
  advisorIteration({ type: 'advisor_message', model: ADVISOR_MODEL, input_tokens: 67325, output_tokens: 516 }),
  advisorIteration({
    input_tokens: 2,
    output_tokens: 4,
    cache_read_input_tokens: 65580,
    cache_creation: { ephemeral_5m_input_tokens: 453, ephemeral_1h_input_tokens: 0 },
  }),
];

export const MIXED_PASS_ITERATIONS: readonly AdvisorIteration[] = [
  advisorIteration({ input_tokens: 100000, output_tokens: 7 }),
  advisorIteration({ input_tokens: 100001, output_tokens: 11 }),
];

export interface AdvisorResponseOptions {
  id?: string;
  // Seconds after the probe's first assistant record.
  at?: number;
  iterations?: readonly AdvisorIteration[];
  sidechain?: boolean;
  // How many of the three content-block records to write.
  blocks?: number;
  reportedCost?: number;
  thinking?: number;
}

const ADVISOR_PROBE_AT = Date.parse('2026-10-11T09:08:10.214Z');

// The content-block records of one advisor response. Top-level usage sums the executor passes
// and carries a cache-write split that names only the first pass's writes, as the probe recorded it.
export function advisorResponseRecords(options: AdvisorResponseOptions = {}): object[] {
  const id = options.id ?? 'msg_011CfvBmiDT7FY5p5pPVZ2WC';
  const iterations = options.iterations ?? ADVISOR_ITERATIONS;
  const passes = iterations.filter((item) => item.type === 'message');
  const sum = (field: 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens') =>
    passes.reduce((total, item) => total + item[field], 0);
  const usage = {
    ...(options.reportedCost === undefined ? {} : { cost_usd: options.reportedCost }),
    ...(options.thinking === undefined ? {} : { output_tokens_details: { thinking_tokens: options.thinking } }),
    input_tokens: sum('input_tokens'),
    cache_creation_input_tokens: sum('cache_creation_input_tokens'),
    cache_read_input_tokens: sum('cache_read_input_tokens'),
    output_tokens: sum('output_tokens'),
    cache_creation: passes[0]?.cache_creation ?? { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
    iterations,
  };
  const content = [
    { type: 'server_tool_use', id: `${id}-advisor`, name: 'advisor', input: {} },
    {
      type: 'advisor_tool_result',
      tool_use_id: `${id}-advisor`,
      content: { type: 'advisor_redacted_result', encrypted_content: 'redacted' },
    },
    { type: 'text', text: 'Canberra.' },
  ].slice(0, options.blocks ?? 3);
  const offsets = [0, 5257, 5281];
  return content.map((block, index) => ({
    type: 'assistant',
    uuid: `${id}-block-${index}`,
    sessionId: 'advisor-probe',
    isSidechain: options.sidechain === true,
    effort: 'medium',
    advisorModel: 'sonnet',
    timestamp: new Date(ADVISOR_PROBE_AT + (options.at ?? 0) * 1000 + offsets[index]).toISOString(),
    message: {
      id,
      type: 'message',
      role: 'assistant',
      model: ADVISOR_EXECUTOR,
      content: [block],
      stop_reason: 'end_turn',
      usage,
    },
  }));
}

// The probe session: its prompt, the advisor response, a later timed record, and the process-end record.
export function advisorProbeRecords(): object[] {
  return [
    {
      type: 'user',
      uuid: 'advisor-prompt',
      sessionId: 'advisor-probe',
      timestamp: '2026-10-11T09:08:09.292Z',
      message: { role: 'user', content: 'Before you answer, consult the advisor tool once.' },
    },
    ...advisorResponseRecords(),
    { type: 'system', subtype: 'stop_hook_summary', timestamp: '2026-10-11T09:08:15.629Z' },
    claudeCostState(ADVISOR_MODEL_USAGE, 1791709688209, 'advisor-probe'),
  ];
}

export function bedrockAstraRecords(child = false): object[] {
  const parentId = 'bedrock-astra-parent';
  const id = child ? 'bedrock-astra-plato' : parentId;
  const turnId = child ? 'plato-turn' : 'parent-turn';
  const count = child ? 11 : 33;
  const totals = child ? [462, 678_914, 100_169, 7882, 3688] : [1386, 2_854_856, 195_229, 12_416, 4455];
  const at = (second: number) => new Date(Date.UTC(2026, 9, 6, 20, child ? 1 : 0, second)).toISOString();
  const records: object[] = [
    {
      type: 'session_meta',
      timestamp: at(0),
      payload: {
        id,
        session_id: parentId,
        timestamp: at(0),
        model_provider: 'amazon-bedrock',
        cwd: '/workspace',
        ...(child
          ? {
              parent_thread_id: parentId,
              thread_source: 'subagent',
              agent_nickname: 'Plato',
              source: { subagent: { thread_spawn: { parent_thread_id: parentId, depth: 1, agent_nickname: 'Plato' } } },
            }
          : { source: 'cli' }),
      },
    },
    {
      type: 'event_msg',
      timestamp: at(1),
      payload: { type: 'task_started', turn_id: turnId, model_context_window: 258_400 },
    },
    {
      type: 'turn_context',
      timestamp: at(2),
      payload: { turn_id: turnId, model: 'openai.gpt-6-astra', effort: 'high' },
    },
    {
      type: 'response_item',
      timestamp: at(3),
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'price the work' }] },
    },
  ];
  const cumulative = {
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
  for (let index = 0; index < count; index += 1) {
    const [input, read, write, output, thinking] = totals.map(
      (total) => Math.floor(total / count) + (index < total % count ? 1 : 0),
    );
    const usage = {
      input_tokens: input + read + write,
      cached_input_tokens: read,
      cache_write_input_tokens: write,
      output_tokens: output,
      reasoning_output_tokens: thinking,
      total_tokens: input + read + write + output,
    };
    for (const key of Object.keys(cumulative) as (keyof typeof cumulative)[]) cumulative[key] += usage[key];
    records.push(
      {
        type: 'token_usage_record',
        timestamp: at(index * 2 + 4),
        payload: {
          thread_id: id,
          session_id: parentId,
          turn_id: turnId,
          response_id: `${id}-${index}`,
          usage,
          thread_token_usage: { ...cumulative },
          turn_token_usage: { ...cumulative },
        },
      },
      {
        type: 'event_msg',
        timestamp: at(index * 2 + 5),
        payload: {
          type: 'token_count',
          info: {
            model_context_window: 258_400,
            last_token_usage: usage,
            total_token_usage: { ...cumulative },
          },
        },
      },
    );
  }
  records.push({
    type: 'event_msg',
    timestamp: at(count * 2 + 6),
    payload: { type: 'task_complete', turn_id: turnId, last_agent_message: 'completed' },
  });
  return records;
}

export function exportedSiteData(directory: string): { manifest: SiteManifest; data: Map<string, unknown> } {
  const html = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');
  const data = new Map<string, unknown>();
  for (const match of html.matchAll(
    /<script type="application\/octet-stream" id="arc-data-([^"]+)">([^<]+)<\/script>/g,
  ))
    data.set(match[1], JSON.parse(Buffer.from(match[2], 'base64').toString('utf8')));
  return { manifest: data.get('manifest') as SiteManifest, data };
}

// A writer on its own thread appends a record to each file every `ms` milliseconds by its own clock, whatever the reader does, as
// a running agent would. Stopping it returns the time of each append.
export async function clockWriter(
  files: readonly string[],
  ms: number,
  line: string,
): Promise<() => Promise<number[]>> {
  const stop = new Int32Array(new SharedArrayBuffer(4));
  const thread = new Worker(
    `const fs=require('node:fs'),{workerData,parentPort}=require('node:worker_threads');const stop=new Int32Array(workerData.stop),times=[];let next=0;while(Atomics.load(stop,0)===0){const now=performance.now();if(now<next)continue;next=now+workerData.ms;times.push(now);for(const file of workerData.files)fs.appendFileSync(file,workerData.line);}parentPort.postMessage(times);`,
    { eval: true, workerData: { files, ms, line, stop: stop.buffer } },
  );
  const times = once(thread, 'message');
  await once(thread, 'online');
  return async () => {
    Atomics.store(stop, 0, 1);
    const [result] = await times;
    await thread.terminate();
    return result as number[];
  };
}

// The records of one turn ending in a `ScheduleWakeup` call: the text block and the call share
// one message id, on separate lines, and a result line follows. Pass `null` for no text block.
export function claudeWakeupCall(
  id: string,
  text: string | null,
  callAt: string,
  resultAt: string,
  failed = false,
): Record<string, unknown>[] {
  const line = (index: number, content: object) => ({
    type: 'assistant',
    uuid: `${id}-line-${index}`,
    timestamp: callAt,
    message: {
      id: `${id}-message`,
      role: 'assistant',
      model: 'claude-opus-5',
      stop_reason: 'tool_use',
      content: [content],
    },
  });
  return [
    ...(text === null ? [] : [line(0, { type: 'text', text })]),
    line(1, { type: 'tool_use', id, name: 'ScheduleWakeup', input: { delaySeconds: 60, reason: 'waiting' } }),
    {
      type: 'user',
      uuid: `${id}-result`,
      timestamp: resultAt,
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: id, content: 'Scheduled.', ...(failed ? { is_error: true } : {}) },
        ],
      },
      toolUseResult: failed ? 'Error: no scheduler' : { scheduledFor: 1, clampedDelaySeconds: 60, wasClamped: false },
    },
  ];
}

// The user-role record Claude Code writes when a `ScheduleWakeup` timer fires.
export function claudeLoopWake(text: string, at: string, uuid: string): Record<string, unknown> {
  return {
    type: 'user',
    uuid,
    promptId: `prompt-${uuid}`,
    timestamp: at,
    isMeta: true,
    promptSource: 'system',
    wakeupSource: 'loop_wakeup',
    turnOrigin: 'scheduled',
    turnPosition: { promptIndex: 1, turnIndex: 0 },
    message: { role: 'user', content: text },
  };
}

// The sequence is a typed prompt, a turn ended by a wakeup call, and the idle wait. Then a wake and a tick follow,
// and the tick ends the same way.
export function claudeWakeupSequence(at: (second: number) => string): Record<string, unknown>[] {
  return [
    {
      type: 'user',
      uuid: 'typed',
      promptId: 'typed',
      timestamp: at(0),
      message: { role: 'user', content: 'can we restart now' },
    },
    ...claudeWakeupCall('call-1', 'Yes, restart now.', at(10), at(11)),
    claudeLoopWake('Loop tick', at(1000), 'wake-1'),
    ...claudeWakeupCall('call-2', 'Still waiting.', at(1010), at(1011)),
  ];
}

// A filesystem of one platform in memory. A string is a file and null is a folder. Each ancestor of an entry is a folder.
// Each path of `others` is an entry that is neither, such as a FIFO. A link maps a path and everything under it to its
// target, and the path may be a drive root. Windows lookups ignore letter case and answer with the stored case. Other
// platforms match case exactly. Every path that a read reaches is recorded, and so is each path that a real path or a text
// read takes.
export function simulatedRepositoryFs(
  platform: 'win32' | 'darwin' | 'linux',
  entries: Record<string, string | null>,
  links: Record<string, string> = {},
  others: string[] = [],
): RepositoryKeyFs & { reached: string[]; realpaths: string[]; texts: string[] } {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const fold = (file: string) => (platform === 'win32' ? file.toLowerCase() : file);
  const nodes = new Map<string, { stored: string; text: string | null }>();
  for (const [file, text] of Object.entries(entries)) {
    nodes.set(fold(file), { stored: file, text });
    for (let parent = paths.dirname(file); !nodes.has(fold(parent)); parent = paths.dirname(parent)) {
      nodes.set(fold(parent), { stored: parent, text: null });
      if (paths.dirname(parent) === parent) break;
    }
  }
  for (const file of others) nodes.set(fold(file), { stored: file, text: '' });
  const other = new Set(others.map(fold));
  const reached: string[] = [];
  const realpaths: string[] = [];
  const texts: string[] = [];
  const resolve = (file: string) => {
    reached.push(file);
    let current = paths.resolve(file);
    for (const [from, to] of Object.entries(links)) {
      const base = from.endsWith(paths.sep) ? from.slice(0, -1) : from;
      const folded = fold(current);
      // A drive root that a link maps leaves a separator after the target, and the resolution drops it.
      if (folded === fold(from) || folded.startsWith(fold(base) + paths.sep))
        current = paths.resolve(to + current.slice(base.length));
    }
    return nodes.get(fold(current));
  };
  return {
    reached,
    realpaths,
    texts,
    realpath: (file) => {
      realpaths.push(file);
      return resolve(file)?.stored ?? null;
    },
    kind: (file) => {
      const node = resolve(file);
      return !node ? null : other.has(fold(node.stored)) ? 'other' : node.text === null ? 'directory' : 'file';
    },
    read: (file) => {
      texts.push(file);
      return resolve(file)?.text ?? null;
    },
  };
}

// Each path that a repository walk reached lies in a fixture under one of `roots`, or is an entry of a folder above one that
// the walk checks while it looks for a repository.
export function assertOwnedReads(
  platform: 'win32' | 'darwin' | 'linux',
  files: { reached: string[] },
  roots: string[],
) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const folded = (file: string) => (platform === 'win32' ? file.toLowerCase() : file);
  for (const file of files.reached) {
    const reached = folded(paths.resolve(file));
    const owned = roots.some((root) => {
      const base = folded(root);
      const folder = paths.dirname(reached);
      return (
        reached === base ||
        reached.startsWith(base.endsWith(paths.sep) ? base : base + paths.sep) ||
        base.startsWith(folder.endsWith(paths.sep) ? folder : folder + paths.sep)
      );
    });
    assert.ok(owned, `the walk read ${file}, outside the fixture`);
  }
}
