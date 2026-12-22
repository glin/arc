// The CLI file behind each agent's model list, and the model reads that a changed file starts.
import * as fs from 'node:fs';
import type { AgentPlan, ModelBook } from './agenthost';
import { sameCliFile, type CliFile, type ModelList } from './agentwire';
import { launchFile, type Launch, type Machine } from './composerview';

// The file that a launch starts from, with its links followed, or null when it is unknown or missing.
export function cliFile(
  machine: Machine,
  launch: Launch,
  cwd: string | null,
  stat: (file: string) => { size: number; mtimeMs: number } = fs.statSync,
): CliFile | null {
  const named = launchFile(machine, launch, cwd);
  if (!named) return null;
  const file = machine.realPath?.(named) ?? named;
  try {
    const { size, mtimeMs } = stat(file);
    return { path: file, size, modifiedAt: mtimeMs };
  } catch {
    return null;
  }
}

export interface ModelListSteps {
  // The file that the agent's next child starts from, or null when it is unknown.
  file(agent: string): CliFile | null;
  // The plan of an idle child that can answer for models, or null when the agent cannot start.
  plan(agent: string): AgentPlan | null;
  ask(plan: AgentPlan): Promise<ModelList | null>;
  readPath(agent: string): string;
  // The agent's CLI file changed, so its applied defaults need a new read.
  changed(agent: string): void;
  publish(): void;
}

// Binds each model answer to the CLI file that gave it. A changed file drops the held list and starts one read through a
// new idle child, apart from account reads that can wait for a busy session.
export class ModelListReads {
  private readonly reading = new Map<string, { file: CliFile | null; work: Promise<void> }>();
  // Agents that this run has read or tried to read.
  private readonly tried = new Set<string>();
  // The CLI file at each agent's last check, or null when it was unknown.
  private readonly current = new Map<string, CliFile | null>();

  constructor(
    private readonly models: ModelBook,
    private readonly steps: ModelListSteps,
  ) {}

  // Finds and checks the agent's CLI file. Each request does this once, before it can wait for a busy session.
  check(agent: string): void {
    this.see(agent, this.steps.file(agent));
  }

  // Checks the file that a new child starts from. An agent that this run has not read yet waits for the first request.
  see(agent: string, file: CliFile | null): void {
    if (this.record(agent, file) && this.tried.has(agent)) void this.read(agent);
  }

  // Whether the caller asks for the agent's list. A list that a changed file dropped is read here instead, because the
  // caller can wait for a busy session.
  wants(agent: string, now: number, force: boolean): boolean {
    if (this.models.toAsk([agent], now, force).length === 0 || this.reading.has(agent)) return false;
    if (!this.tried.has(agent) || !this.models.dropped(agent)) return true;
    void this.read(agent);
    return false;
  }

  // Whether a running child that started from `file` can answer for the file at the last check.
  serves(agent: string, file: CliFile | null | undefined): boolean {
    const current = this.current.get(agent);
    return !current || sameCliFile(file, current);
  }

  // Takes the answer of a child that started from `file`, or null for a failed read. The file is checked again first, so
  // an answer from a replaced file is discarded, and so is an answer from an unknown file when the current one is known.
  // The list of a replaced file is read again at once when the current file has none. Any other discarded answer waits
  // for the next request, because a CLI that is being written can fail many times.
  answer(agent: string, list: ModelList | null, readPath: string, file: CliFile | null | undefined): void {
    const current = this.steps.file(agent);
    this.tried.add(agent);
    this.record(agent, current);
    if (!list) this.models.noteSilent(agent, file, current);
    else if (file || !current) {
      if (!this.models.note(agent, list, readPath, file) && !this.models.get(agent)) void this.read(agent);
    }
    this.steps.publish();
  }

  // Reads the list through a new idle child. Requests for the same file share one read.
  read(agent: string): Promise<void> {
    this.tried.add(agent);
    const readPath = this.steps.readPath(agent);
    const plan = this.steps.plan(agent);
    const file = plan?.cliFile ?? null;
    const held = this.reading.get(agent);
    if (held && (sameCliFile(held.file, file) || (!held.file && !file))) return held.work;
    if (!plan) {
      this.answer(agent, null, readPath, null);
      return Promise.resolve();
    }
    const work = this.steps
      .ask(plan)
      .catch(() => null)
      .then((list) => {
        if (this.reading.get(agent)?.work === work) this.reading.delete(agent);
        this.answer(agent, list, readPath, file);
      });
    this.reading.set(agent, { file, work });
    return work;
  }

  private record(agent: string, file: CliFile | null): boolean {
    this.current.set(agent, file);
    if (!this.models.see(agent, file)) return false;
    this.steps.changed(agent);
    this.steps.publish();
    return true;
  }
}
