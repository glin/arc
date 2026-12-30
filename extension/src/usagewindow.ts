import { askIdle, type AgentPlan, type Spawner, type UsageReadQueue } from './agenthost';
import type { UsageAccount } from './usageaccount';
import { SharedUsageFile, SHARED_CODEX_REFRESH_MS, sharedUsageIsBehind, sharedUsageLocation } from './usageshared';
import {
  USAGE_TIMER_HOST,
  validUsageTime,
  type AgentUsage,
  type SavedAgentUsage,
  type UsageBook,
  type UsageResetTimer,
  type UsageTimerHost,
} from './usageview';

export const SHARED_USAGE_POLL_MS = 30_000;
const MAX_SHARED_USAGE_REPAIR_CHECKS = 3;

export class UsageLoginChecks {
  private readonly revisions = new Map<string, number>();
  private readonly pending = new Set<string>();
  private readonly readers = new Map<string, number>();
  onSettled?: () => Promise<void>;

  // A check that reads the account notes its change here. A window without figures or a key starts none.
  noteReader(agent: string, revision: number): void {
    this.readers.set(agent, revision);
  }

  hasReader(agent: string): boolean {
    return this.readers.get(agent) === this.revision(agent);
  }

  revision(agent: string): number {
    return this.revisions.get(agent) ?? 0;
  }

  accepts(agent: string): boolean {
    return !this.pending.has(agent);
  }

  async run(agent: string, check: (revision: number) => Promise<unknown>): Promise<void> {
    const revision = this.revision(agent) + 1;
    this.revisions.set(agent, revision);
    this.pending.add(agent);
    try {
      await check(revision);
    } catch {
      // A failed login check keeps the current key and figures.
    } finally {
      if (revision === this.revision(agent)) {
        this.pending.delete(agent);
        await this.onSettled?.();
      }
    }
  }
}

export class UsagePublication {
  constructor(
    private readonly book: Pick<UsageBook, 'snapshot' | 'nextReset' | 'clear'>,
    private readonly timer: UsageResetTimer,
    private readonly render: () => void,
    private readonly saveSnapshot: (snapshot: SavedAgentUsage[]) => void,
    private readonly now = Date.now,
  ) {}

  schedule(): void {
    const now = this.now();
    this.timer.schedule(this.book.nextReset(now), now, () => {
      this.render();
      this.schedule();
    });
  }

  save(): void {
    this.saveSnapshot(this.book.snapshot());
  }

  publish(): void {
    this.render();
    this.schedule();
    this.save();
  }

  async reset(confirm: () => Promise<boolean>, saveReset: (at: number) => Promise<void>): Promise<void> {
    if (!(await confirm())) return;
    const at = this.now();
    this.book.clear(at);
    this.timer.dispose();
    await saveReset(at);
  }
}

interface SharedUsageWindowOptions {
  now?: () => number;
  timers?: UsageTimerHost;
  configs?: Readonly<Record<string, string>>;
  login?: UsageLoginChecks;
  publication?: Pick<UsagePublication, 'publish'>;
  queue?: Pick<UsageReadQueue, 'admitted' | 'result' | 'runBackground'>;
  codex?: { plan: () => AgentPlan | null; spawner: Spawner; ask?: typeof askIdle };
}

export class SharedUsageWindow {
  private readonly stopped = new AbortController();
  private readonly now: () => number;
  private readonly timers: UsageTimerHost;
  private timer: unknown = null;
  private repairTimer: unknown = null;
  private repairChecks = 0;
  private visible = false;
  private focused = false;
  private stamp: string | undefined;
  private rows: Awaited<ReturnType<SharedUsageFile['readAll']>> = [];
  private readonly locations;
  private checking: { done: Promise<void>; importFigures: boolean } | null = null;
  private refreshing: Promise<void> | null = null;
  private retry: { key: string; at: number; stamp?: string } | undefined;

  constructor(
    private readonly store: SharedUsageFile,
    private readonly book: UsageBook,
    private readonly options: SharedUsageWindowOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? USAGE_TIMER_HOST;
    this.locations = Object.entries(options.configs ?? {}).map(([agent, config]) => ({
      agent,
      config,
      name: sharedUsageLocation(agent, config).name,
    }));
    if (options.login) options.login.onSettled = () => (this.visible ? this.check(true) : this.compare());
  }

  private accepts(agent: string): boolean {
    return !this.stopped.signal.aborted && this.options.login?.accepts(agent) !== false;
  }

  write(usage: AgentUsage, account: UsageAccount): void {
    this.repairChecks = 0;
    this.writeShared(usage, account);
  }

  private writeShared(usage: AgentUsage, account: UsageAccount): void {
    const { agent } = usage;
    const revision = this.options.login?.revision(agent);
    this.store.write(
      usage,
      account,
      () =>
        this.accepts(agent) &&
        this.book.accepts(agent) &&
        this.options.login?.revision(agent) === revision &&
        this.book.accountKey(agent) === account.key,
      () => this.scheduleRepair(),
    );
  }

  private scheduleRepair(): void {
    if (this.repairTimer !== null || this.repairChecks >= MAX_SHARED_USAGE_REPAIR_CHECKS || this.stopped.signal.aborted)
      return;
    this.repairTimer = this.timers.set(async () => {
      this.repairTimer = null;
      if (this.stopped.signal.aborted) return;
      this.repairChecks++;
      await this.compare();
    }, SHARED_USAGE_POLL_MS);
  }

  private async compare(): Promise<void> {
    try {
      await this.scan(true, false);
    } catch {
      // Shared files are optional. The book keeps its current readings.
    }
  }

  visibility(visible: boolean): void {
    if (this.stopped.signal.aborted || this.visible === visible) return;
    this.visible = visible;
    if (visible) {
      void this.check(true);
      this.schedule();
    } else this.stopTimer();
  }

  focus(focused: boolean): void {
    this.focused = focused;
    if (focused && this.visible) void this.check(true);
  }

  panelFocus(): void {
    if (this.visible) void this.check(true);
  }

  private schedule(): void {
    this.timer = this.timers.set(() => {
      this.timer = null;
      if (!this.visible || this.stopped.signal.aborted) return;
      void this.check();
      this.schedule();
    }, SHARED_USAGE_POLL_MS);
  }

  private stopTimer(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  async check(force = false): Promise<void> {
    if (this.stopped.signal.aborted) return;
    try {
      await this.scan(force);
      this.refreshing ??= this.refresh().finally(() => {
        this.refreshing = null;
      });
      await this.refreshing;
    } catch {
      // Shared files are optional. The panel keeps its current readings.
    }
  }

  private scan(force: boolean, importFigures = true): Promise<void> {
    if (this.stopped.signal.aborted) return Promise.resolve();
    if (this.checking) {
      const { done, importFigures: imports } = this.checking;
      if (!force && (!importFigures || imports)) return done;
      return done.catch(() => undefined).then(() => this.scan(force, importFigures));
    }
    const done = this.load(force, importFigures).finally(() => {
      this.checking = null;
    });
    this.checking = { done, importFigures };
    return done;
  }

  private async load(force: boolean, importFigures: boolean): Promise<void> {
    const stamp = await this.store.stamp();
    if (force || this.stamp !== stamp) {
      this.rows = stamp ? await this.store.readAll(this.locations.map(({ name }) => name)) : [];
      this.stamp = stamp;
    }
    if (this.stopped.signal.aborted) return;
    if (importFigures) this.importRows();
    this.repair();
  }

  private importRows(): void {
    let changed = this.book.discardInvalidReadings();
    for (const { usage, accountKey } of this.rows) {
      if (this.accepts(usage.agent) && this.book.importUsage(usage, accountKey)) {
        this.options.queue?.admitted(usage.agent);
        changed = true;
      }
    }
    if (changed) this.options.publication?.publish();
  }

  private repair(): void {
    for (const { agent, config, name } of this.locations) {
      const key = this.book.accountKey(agent);
      if (!key || !this.accepts(agent) || !this.book.accepts(agent)) continue;
      const usage = this.book.currentUsage(agent);
      const row = this.rows.find(
        ({ usage, folder, defaultFolder }) =>
          sharedUsageLocation(usage.agent, defaultFolder ? 'default' : folder).name === name,
      );
      if (usage && sharedUsageIsBehind(row, usage, key, this.now())) {
        // The book identifies the login. The configured path also keeps the case used on disk.
        this.writeShared(usage, { key, folder: config });
      }
    }
  }

  private async refresh(): Promise<void> {
    const { queue, codex } = this.options;
    if (!queue || !codex) return;
    const due = () =>
      this.visible && this.focused && this.accepts('codex')
        ? this.book.codexRefreshDue(this.now(), SHARED_CODEX_REFRESH_MS)
        : null;
    const key = due();
    if (!key) return;
    const retry = this.retry;
    if (
      retry?.key === key &&
      this.now() < retry.at &&
      validUsageTime(retry.at - SHARED_CODEX_REFRESH_MS, this.now()) &&
      (retry.stamp === undefined || retry.stamp === this.stamp)
    )
      return;
    await queue.runBackground('codex', async (signal) => {
      const readSignal = AbortSignal.any([signal, this.stopped.signal]);
      const current = () => !readSignal.aborted && due() === key;
      const plan = codex.plan();
      if (!plan || !current()) return;
      const stamp = this.stamp;
      const { release, retryAt } = await this.store.claim(key, this.now, current);
      if (!release) {
        // A change in the folder clears the wait if the other window releases its claim.
        if (retryAt !== undefined) this.retry = { key, at: retryAt, stamp };
        return;
      }
      let started = false;
      try {
        // A writer can publish after the check and before this window wins the claim.
        await this.scan(true);
        if (!current()) return;
        started = true;
        if (retryAt !== undefined) this.retry = { key, at: retryAt };
        await this.readCodex(codex, plan, key, readSignal);
      } finally {
        if (!started) await release();
      }
    });
  }

  private async readCodex(
    codex: NonNullable<SharedUsageWindowOptions['codex']>,
    plan: AgentPlan,
    key: string,
    signal: AbortSignal,
  ): Promise<void> {
    const revision = this.options.login?.revision('codex');
    let expectedKey: string | null = key;
    const current = () =>
      !signal.aborted &&
      this.accepts('codex') &&
      revision === this.options.login?.revision('codex') &&
      this.book.accountKey('codex') === expectedKey;
    await (codex.ask ?? askIdle)(
      plan,
      codex.spawner,
      undefined,
      (reading, _failure, account) => {
        if (!current() || !reading || reading === 'unavailable' || !this.book.admit('codex', account, reading)) return;
        this.options.queue?.admitted('codex');
        this.options.publication?.publish();
      },
      current,
      (supported, source, account, confirmed = true) => {
        if (!current() || !this.book.matchesFolder('codex', account)) return false;
        if (supported === null) return true;
        if (!confirmed) return false;
        expectedKey = supported ? account.key : null;
        const changed = this.book.setAccount('codex', expectedKey);
        if (!supported) {
          const discovery = this.book.beginDiscovery('codex', source);
          if (!discovery || !this.book.resolveDiscovery('codex', source, discovery, false)) return false;
          this.options.queue?.result('codex', undefined, 'excluded');
        }
        if (changed || !supported) {
          this.options.publication?.publish();
          this.panelFocus();
        }
        return supported && current();
      },
      false,
      { usageOnly: true, signal },
    );
  }

  dispose(): void {
    this.stopped.abort();
    this.stopTimer();
    if (this.repairTimer !== null) this.timers.clear(this.repairTimer);
    this.repairTimer = null;
  }

  async closed(): Promise<void> {
    this.dispose();
    await Promise.allSettled([this.checking?.done, this.refreshing]);
    await this.store.drain();
  }
}
