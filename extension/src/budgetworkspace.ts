import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { ARC_IDENTITY, MULTI_ROOT_SPEND_WORKSPACE_PREFIX } from './identity';
import { compressedFactsFromDerivation, RolloutDerivation } from './compressedbackfill';
import { streamCompressedRollout } from './compressedrollouts';
import {
  COMPRESSED_FACTS_STORE,
  compressedFactDisplay,
  CompressedStoreHolder,
  type CompressedFactEntry,
} from './compressedstore';
import { DispatchReceipts, type StandaloneStartup } from './dispatchreceipts';
import { projectSpendWorkspace } from './projectspend';
import { payloadSha256 } from './sessionwrites';
import { projectSlug } from './transcript';

type ZstdZlib = typeof zlib & { zstdCompressSync(bytes: Buffer): Buffer };

// A synthetic workspace for the count budget test. The seed decides every size and link, so two calls with one seed and
// one clock write the same bytes and the same timestamps under different roots.

export const BUDGET_SEED = 20261108;
export const BUDGET_CLOCK = Date.parse('2026-10-20T12:00:00.000Z');

const PARENTS = 75;
const CHILDREN = 30;
const ROLLOUTS = 15;
const COLLISIONS = 3;
const DISPATCHES = 6;
const FOLDERS = ['alpha', 'beta', 'gamma'];

export interface BudgetSource {
  agent: 'claude' | 'codex';
  sessionId: string;
  file: string;
  cwd: string;
}

export interface BudgetChild extends BudgetSource {
  parent: BudgetSource;
}

export interface BudgetDispatch {
  requester: BudgetSource;
  target: BudgetSource;
}

export interface BudgetWorkspace {
  root: string;
  home: string;
  projects: string;
  codexSessions: string;
  folders: string[];
  derivedCacheFile: string;
  codexOpeningsFile: string;
  parents: BudgetSource[];
  children: BudgetChild[];
  rollouts: BudgetSource[];
  dispatches: BudgetDispatch[];
  // The dispatched rollout whose last turn has no end. A final reply completes it.
  runningRollout: BudgetSource;
  completeRunningRollout(at: number): void;
  growSource(source: BudgetSource, at: number): void;
  // Appends a reply inside the newest turn of a Claude parent. The reply opens no turn.
  growTurn(source: BudgetSource, at: number): void;
  // Adds rollouts that share a session id with a Claude parent, so the next walk reads their qualified openings.
  addCollisions(at: number): void;
}

export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function sessionId(kind: number, index: number): string {
  return `${kind.toString(16).padStart(8, '0')}-${index.toString(16).padStart(4, '0')}-4000-8000-000000000000`;
}

function stamp(at: number): string {
  return new Date(at).toISOString();
}

function writeRecords(file: string, records: Iterable<unknown>, at: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Array.from(records, (record) => JSON.stringify(record)).join('\n') + '\n');
  fs.utimesSync(file, new Date(at), new Date(at));
}

function appendRecords(file: string, records: unknown[], at: number): void {
  fs.appendFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  fs.utimesSync(file, new Date(at), new Date(at));
}

// One Claude turn. Each filler text becomes an assistant step before the closing reply, so a transcript can reach a size
// without a longer prompt. A later turn of a session passes its own `id` for the record and the session's id as
// `session`. Each of the `requests` model requests follows the filler as an assistant record with its own message id,
// request id and token usage, so the spend reader counts each one and the closing reply.
export function* claudeRecords(
  id: string,
  cwd: string,
  at: number,
  padding: number,
  childIds: string[],
  prompt: string,
  filler: Iterable<string> = [],
  session = id,
  requests = 0,
): Generator {
  const launches = childIds.flatMap((child, index) => [
    {
      type: 'assistant',
      timestamp: stamp(at + 10 + index),
      message: {
        id: `${id}-launch-${index}`,
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'tool_use', id: `toolu-${index}`, name: 'Agent', input: { prompt: 'Review.' } }],
      },
    },
    {
      type: 'user',
      timestamp: stamp(at + 20 + index),
      toolUseResult: { agentId: child, status: 'completed' },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu-${index}`, content: 'Done.' }] },
    },
  ]);
  yield {
    type: 'user',
    uuid: id,
    sessionId: session,
    cwd,
    timestamp: stamp(at),
    message: { role: 'user', content: `${prompt} ${'x'.repeat(padding)}` },
  };
  yield* launches;
  let step = 0;
  for (const text of filler)
    yield {
      type: 'assistant',
      timestamp: stamp(at + 30),
      message: {
        id: `${id}-step-${step++}`,
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text }],
      },
    };
  for (let request = 0; request < requests; request++)
    yield {
      type: 'assistant',
      timestamp: stamp(at + 35),
      requestId: `req-${id}-${request}`,
      message: {
        id: `${id}-request-${request}`,
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'Working.' }],
        usage: {
          input_tokens: 1000 + request,
          output_tokens: 200,
          cache_read_input_tokens: 500,
          cache_creation_input_tokens: 100,
        },
      },
    };
  yield {
    type: 'assistant',
    timestamp: stamp(at + 40),
    message: {
      id: `${id}-reply`,
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: 'Complete.',
      stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 200 },
    },
  };
}

// The opening record of a Codex rollout and its first turn, which takes the session's id.
export function* rolloutRecords(
  id: string,
  cwd: string,
  at: number,
  complete: boolean,
  filler: Iterable<string> = [],
  meta: Record<string, unknown> = {},
): Generator {
  yield rolloutOpening(id, cwd, at, meta);
  yield* rolloutTurn(id, at, complete, filler);
}

function rolloutOpening(id: string, cwd: string, at: number, meta: Record<string, unknown>) {
  return {
    type: 'session_meta',
    timestamp: stamp(at),
    payload: { id, cwd, source: 'exec', model_provider: 'openai', ...meta },
  };
}

// One Codex turn. Each filler text becomes a reasoning item inside the turn.
export function* rolloutTurn(turn: string, at: number, complete: boolean, filler: Iterable<string> = []): Generator {
  yield { type: 'event_msg', timestamp: stamp(at + 1), payload: { type: 'user_message', message: 'Review the work.' } };
  yield { type: 'event_msg', timestamp: stamp(at + 2), payload: { type: 'task_started', turn_id: turn } };
  yield { type: 'turn_context', timestamp: stamp(at + 3), payload: { turn_id: turn, model: 'gpt-6-sol' } };
  for (const text of filler)
    yield {
      type: 'response_item',
      timestamp: stamp(at + 3),
      payload: { type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text }] },
    };
  if (complete) yield* rolloutEnd(turn, at + 4);
}

// One Codex turn with `requests` model requests. The model comes before the first request, and each request carries input
// tokens and a total that grows, so the spend reader counts every request.
export function* rolloutRequestTurn(turn: string, at: number, requests: number): Generator {
  yield { type: 'event_msg', timestamp: stamp(at + 1), payload: { type: 'user_message', message: 'Review the work.' } };
  yield { type: 'event_msg', timestamp: stamp(at + 2), payload: { type: 'task_started', turn_id: turn } };
  yield { type: 'turn_context', timestamp: stamp(at + 3), payload: { turn_id: turn, model: 'gpt-6-sol' } };
  const total = {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
  for (let request = 0; request < requests; request++) {
    const last = {
      input_tokens: 1000 + request,
      cached_input_tokens: 500,
      output_tokens: 200,
      reasoning_output_tokens: 50,
      total_tokens: 1200 + request,
    };
    for (const name of Object.keys(total) as (keyof typeof total)[]) total[name] += last[name];
    yield {
      type: 'event_msg',
      timestamp: stamp(at + 4 + request),
      payload: {
        type: 'token_count',
        info: { last_token_usage: last, total_token_usage: { ...total }, model_context_window: 258400 },
      },
    };
  }
  yield { type: 'event_msg', timestamp: stamp(at + 4 + requests), payload: { type: 'task_complete', turn_id: turn } };
}

function rolloutEnd(id: string, at: number) {
  return [
    {
      type: 'event_msg',
      timestamp: stamp(at),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 },
          total_token_usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 },
        },
      },
    },
    { type: 'event_msg', timestamp: stamp(at + 1), payload: { type: 'task_complete', turn_id: id } },
  ];
}

// Reserve one standalone dispatch from `requester` to `target`, and record the target's startup and session.
export function writeDispatchReceipt(
  receipts: DispatchReceipts,
  { requester, target }: BudgetDispatch,
  index: number,
  roots: { projects: string; codex: string },
): void {
  const launchId = reserveDispatchReceipt(receipts, requester, index, roots, target);
  receipts.startup(launchId, dispatchStartup(target));
  receipts.standaloneSession(launchId, target.sessionId);
}

export function reserveDispatchReceipt(
  receipts: DispatchReceipts,
  requester: BudgetSource,
  index: number,
  roots: { projects: string; codex: string },
  target?: BudgetSource,
  background = false,
): string {
  const { launchId } = receipts.reserve({
    origin: 'a'.repeat(24),
    requester: { provider: requester.agent, id: requester.sessionId },
    policy: null,
    promptSha256: payloadSha256('Review the assigned work.'),
    completion: 'manual',
    alias: null,
    transport: target ? 'standalone' : 'hosted',
    ...(target && {
      standalone: {
        provider: target.agent,
        command: target.agent,
        args: [],
        cwd: target.cwd,
        model: 'test',
        effort: 'high',
        name: `Review ${index}`,
        agentRun: true,
        background,
        env: {
          [`${ARC_IDENTITY.environmentPrefix}PROJECTS_ROOT`]: roots.projects,
          [`${ARC_IDENTITY.environmentPrefix}CODEX_ROOT`]: roots.codex,
        },
        sessionHint: null,
        logAlias: null,
        deadlineMs: 1000,
      },
    }),
  });
  return launchId;
}

export function dispatchStartup(target: BudgetSource): StandaloneStartup {
  const bytes = fs.readFileSync(target.file);
  const opening = bytes.subarray(0, bytes.indexOf(10) + 1);
  const stat = fs.statSync(target.file, { bigint: true });
  const ancestor = path.dirname(target.file);
  const directory = fs.statSync(ancestor, { bigint: true });
  return {
    file: target.file,
    identity: `${stat.dev}:${stat.ino}`,
    ancestor,
    directory: `${directory.dev}:${directory.ino}`,
    cwd: fs.realpathSync.native(target.cwd),
    bytes: opening.length,
    sha256: payloadSha256(opening.toString()),
  };
}

const COMPRESSED_REQUESTS = 48;
const DAY_MS = 86_400_000;

// Writes `count` compressed Codex rollouts of one turn with request usage, and returns their paths. Each file time lies
// two days or more before the clock.
export function writeCompressedRollouts(workspace: BudgetWorkspace, count: number, clock = BUDGET_CLOCK): string[] {
  const directory = path.join(workspace.codexSessions, '2026', '10', '20');
  fs.mkdirSync(directory, { recursive: true });
  const files: string[] = [];
  for (let index = 0; index < count; index++) {
    const id = sessionId(8, index);
    const cwd = workspace.folders[index % workspace.folders.length];
    const file = path.join(directory, `rollout-2026-10-20T00-00-00-${id}.jsonl.zst`);
    const at = clock - 2 * DAY_MS - (index + 1) * 60_000;
    const records = [
      rolloutOpening(id, cwd, at, { source: 'cli' }),
      ...rolloutRequestTurn(id, at, COMPRESSED_REQUESTS),
    ];
    const text = records.map((record) => JSON.stringify(record)).join('\n') + '\n';
    fs.writeFileSync(file, (zlib as ZstdZlib).zstdCompressSync(Buffer.from(text, 'utf8')));
    fs.utimesSync(file, new Date(at), new Date(at));
    files.push(file);
  }
  // The touched directories take the settled time again, so a poll that compares their times reads no move.
  const settled = new Date(clock - 3_600_000);
  for (let at = directory; at.length > workspace.root.length; at = path.dirname(at))
    fs.utimesSync(at, settled, settled);
  return files;
}

// Stores the facts of each compressed rollout in the facts store of the host, derived as the backfill derives them.
export async function seedCompressedFacts(workspace: BudgetWorkspace, files: readonly string[]): Promise<void> {
  const key = projectSpendWorkspace(workspace.folders, MULTI_ROOT_SPEND_WORKSPACE_PREFIX);
  const entries: CompressedFactEntry[] = [];
  for (const file of files) {
    const derivation = new RolloutDerivation(file, key);
    const read = await streamCompressedRollout(file, (chunk) => derivation.push(chunk));
    assert.ok(read.kind === 'decoded', `${file} did not decode`);
    // The backfill derives facts only from a read that ends on a frame boundary.
    assert.ok(read.complete, `${file} ended inside a frame`);
    const entry = compressedFactsFromDerivation(file, read, derivation);
    const full = Buffer.byteLength(JSON.stringify(entry));
    const display = Buffer.byteLength(JSON.stringify(compressedFactDisplay(entry)));
    assert.ok(
      full - display >= 16 * 1024,
      `The entry of ${file} holds ${full - display} bytes more than its display form, fewer than 16 KiB.`,
    );
    entries.push(entry);
  }
  const holder = new CompressedStoreHolder(path.join(workspace.root, COMPRESSED_FACTS_STORE));
  try {
    const written = await holder.append(entries);
    assert.ok(
      written.every(Boolean),
      `The facts store did not write ${written.filter((ok) => !ok).length} of ${entries.length} entries.`,
    );
  } finally {
    holder.dispose();
  }
}

// Writes the workspace beneath `root`.
export function budgetWorkspace(root: string, seed = BUDGET_SEED, clock = BUDGET_CLOCK): BudgetWorkspace {
  const random = randomFrom(seed);
  const pick = (count: number) => Math.floor(random() * count);
  const home = path.join(root, 'arc');
  const projects = path.join(root, 'projects');
  const codexSessions = path.join(root, 'sessions');
  const folders = FOLDERS.map((name) => path.join(root, name));
  for (const folder of folders) fs.mkdirSync(folder, { recursive: true });

  // The children go to parents the seed picks, so some parents hold several and most hold none.
  const childrenOfParent = new Map<number, number[]>();
  for (let child = 0; child < CHILDREN; child++) {
    const parent = pick(PARENTS);
    childrenOfParent.set(parent, [...(childrenOfParent.get(parent) ?? []), child]);
  }
  const childId = (child: number) => `child${child.toString(16).padStart(4, '0')}`;

  const parents: BudgetSource[] = [];
  const children: BudgetChild[] = [];
  for (let index = 0; index < PARENTS; index++) {
    const cwd = folders[index % folders.length];
    const id = sessionId(1, index);
    const directory = path.join(projects, projectSlug(cwd));
    const file = path.join(directory, `${id}.jsonl`);
    const at = clock - (index + 1) * 60_000;
    const owned = childrenOfParent.get(index) ?? [];
    writeRecords(file, claudeRecords(id, cwd, at, pick(2048), owned.map(childId), `Parent task ${index}.`), at);
    const parent: BudgetSource = { agent: 'claude', sessionId: id, file, cwd };
    parents.push(parent);
    for (const child of owned) {
      const agentId = childId(child);
      const childFile = path.join(directory, id, 'subagents', `agent-${agentId}.jsonl`);
      const childAt = at + 5_000 + child;
      writeRecords(childFile, claudeRecords(agentId, cwd, childAt, pick(1024), [], `Child task ${child}.`), childAt);
      children.push({ agent: 'claude', sessionId: agentId, file: childFile, cwd, parent });
    }
  }

  const rollouts: BudgetSource[] = [];
  for (let index = 0; index < ROLLOUTS; index++) {
    const id = sessionId(2, index);
    const cwd = folders[index % folders.length];
    const file = path.join(codexSessions, '2026', '10', '20', `rollout-2026-10-20T00-00-00-${id}.jsonl`);
    const at = clock - (index + 1) * 90_000;
    writeRecords(file, rolloutRecords(id, cwd, at, index !== COLLISIONS + DISPATCHES - 1), at);
    rollouts.push({ agent: 'codex', sessionId: id, file, cwd });
  }

  const receipts = new DispatchReceipts(home);
  const dispatches: BudgetDispatch[] = [];
  for (let index = 0; index < DISPATCHES; index++) {
    const requester = parents[COLLISIONS + index];
    const target = rollouts[COLLISIONS + index];
    writeDispatchReceipt(receipts, { requester, target }, index, { projects, codex: codexSessions });
    dispatches.push({ requester, target });
  }
  // A directory takes a time of the fixed clock, so a poll that compares its time reads no move.
  const directories = new Set<string>([projects, codexSessions]);
  for (const source of [...parents, ...children, ...rollouts])
    for (let directory = path.dirname(source.file); directory.length > root.length; directory = path.dirname(directory))
      directories.add(directory);
  const settled = new Date(clock - 3_600_000);
  for (const directory of directories) fs.utimesSync(directory, settled, settled);

  const runningRollout = rollouts[COLLISIONS + DISPATCHES - 1];
  return {
    root,
    home,
    projects,
    codexSessions,
    folders,
    derivedCacheFile: path.join(root, 'derived-session-cache.json'),
    codexOpeningsFile: path.join(root, 'codex-openings.json'),
    parents,
    children,
    rollouts,
    dispatches,
    runningRollout,
    completeRunningRollout(at) {
      appendRecords(runningRollout.file, rolloutEnd(runningRollout.sessionId, at), at);
    },
    growSource(source, at) {
      appendRecords(
        source.file,
        [{ type: 'user', timestamp: stamp(at), message: { role: 'user', content: 'One more step.' } }],
        at,
      );
    },
    growTurn(source, at) {
      appendRecords(
        source.file,
        [
          {
            type: 'assistant',
            timestamp: stamp(at),
            message: {
              id: `${source.sessionId}-step-${at}`,
              role: 'assistant',
              model: 'claude-sonnet-4-6',
              content: 'Still complete.',
              stop_reason: 'end_turn',
              usage: { input_tokens: 1100, output_tokens: 10 },
            },
          },
        ],
        at,
      );
    },
    addCollisions(at) {
      for (const parent of parents.slice(0, COLLISIONS)) {
        const file = path.join(
          codexSessions,
          '2026',
          '10',
          '20',
          `rollout-2026-10-20T00-00-01-${parent.sessionId}.jsonl`,
        );
        writeRecords(file, rolloutRecords(parent.sessionId, parent.cwd, at, true), at);
      }
    },
  };
}
