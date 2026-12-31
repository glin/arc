import { requestClock as clock, requestSpans, spanHolding } from './agentspend';
import { turnKey } from './domain/read';
import {
  pricedNativeCacheReturns,
  publicProjectSpendPrice,
  type CacheExpiryCost,
  type CacheExpiryFacts,
  type CacheExpiryReturn,
  type NativeChildCacheFacts,
  type ProjectSpendPricer,
} from './projectspend';
import type { Turn, TurnOutcome } from './transcript';
import { CHILD_CLOSE_MARGIN_MS } from './turnrail';
import { publicPricingValidUntil } from './pricing';

export interface ChildExpiryAgent extends CacheExpiryCost {
  childId: string;
  count: number;
  longestGapMs: number;
}

export interface ChildExpiryCost extends CacheExpiryCost {
  count: number;
  longestGapMs: number;
  // One entry per child, which sum to the turn's total. An array keeps child ids out of object keys.
  agents?: ChildExpiryAgent[];
}

interface Span {
  turn: Turn;
  start: number;
  end: number;
  cap: number;
  closures: Map<string, number>;
}

// Prices survive a different card batch while their accepted source revision stays unchanged.
export class ChildCacheExpiryAttribution {
  private prices = new Map<
    string,
    {
      revision: NativeChildCacheFacts['revision'];
      facts: CacheExpiryFacts;
      pricer: ProjectSpendPricer;
      validUntil: number;
      returns: ReturnType<typeof pricedNativeCacheReturns>;
    }
  >();

  read(
    turns: readonly Turn[],
    facts: Readonly<Record<string, Readonly<CacheExpiryFacts>>>,
    now: number,
    outcomes: ReadonlyMap<string, TurnOutcome | null> = new Map(),
    ongoing: ReadonlySet<string> = new Set(),
    pricer: ProjectSpendPricer = publicProjectSpendPrice,
    inspect: (item: CacheExpiryReturn) => void = () => {},
    beforeGap: (turn: Turn) => boolean = () => false,
  ): Map<string, ChildExpiryCost> {
    const validUntil = publicPricingValidUntil();
    const bySession = new Map<string, Turn[]>();
    for (const turn of turns) {
      const group = bySession.get(turn.sessionId) ?? [];
      group.push(turn);
      bySession.set(turn.sessionId, group);
    }
    const result = new Map<string, ChildExpiryCost>();
    const retained = new Set<string>();
    for (const [sessionId, group] of bySession) {
      const closures = new Map<string, number>();
      const untimed = new Set<string>();
      for (const child of outcomes.get(sessionId)?.closedChildren ?? []) {
        if (typeof child === 'string') untimed.add(child);
        else if (clock(child.closedAt)) closures.set(child.id, child.closedAt);
      }
      const outcome = outcomes.get(sessionId);
      // The same spans place each child request in a turn for the subagent rows.
      const spans: Span[] = requestSpans(group, outcome, beforeGap).map(({ turn, start, cap }, at, all) => {
        const matching = outcome?.startedAt === turn.startedAt ? outcome : null;
        const recordedEnd = Math.max(turn.endedAt ?? turn.startedAt, matching?.endedAt ?? 0);
        const liveEnd = at === all.length - 1 && ongoing.has(sessionId) ? now : recordedEnd;
        return {
          turn,
          start,
          end: Math.min(Math.max(recordedEnd, liveEnd), cap),
          cap,
          closures: new Map(
            (turn.agents ?? []).flatMap((agent) =>
              clock(agent.closedAt) ? [[agent.childSessionId ?? agent.id ?? '', agent.closedAt] as const] : [],
            ),
          ),
        };
      });
      for (const source of facts[sessionId]?.childSources ?? []) {
        retained.add(source.source);
        let priced = this.prices.get(source.source);
        if (
          !priced ||
          priced.revision !== source.revision ||
          priced.facts !== source.facts ||
          priced.pricer !== pricer ||
          priced.validUntil !== validUntil
        ) {
          priced = {
            revision: source.revision,
            facts: source.facts,
            pricer,
            validUntil,
            returns: pricedNativeCacheReturns(source, pricer),
          };
          this.prices.set(source.source, priced);
        }
        const childId =
          source.childId ??
          source.source
            .replaceAll('\\', '/')
            .split('/')
            .pop()!
            .replace(/^agent-/, '')
            .replace(/\.jsonl$/, '');
        for (const { item, cost } of priced.returns) {
          inspect(item);
          if (!clock(item.timestamp)) continue;
          const span = spanHolding(spans, item.timestamp);
          if (!span || span.end < span.start) continue;
          const closedAt = Math.max(closures.get(childId) ?? 0, span.closures.get(childId) ?? 0) || undefined;
          const legacyClosed = untimed.has(childId);
          // Recorded work beyond the shared closure margin reopens that child's work episode.
          const reopened =
            clock(closedAt) && clock(source.endedAt) && source.endedAt > closedAt + CHILD_CLOSE_MARGIN_MS;
          if (
            (legacyClosed && item.timestamp > (span.turn.endedAt ?? span.start)) ||
            (clock(closedAt) &&
              item.timestamp > closedAt &&
              (!reopened || item.timestamp <= closedAt + CHILD_CLOSE_MARGIN_MS))
          )
            continue;
          // A retained return establishes historical child activity independently of write freshness.
          const key = turnKey(span.turn);
          const held: ChildExpiryCost = result.get(key) ?? {
            count: 0,
            longestGapMs: 0,
            dollars: null,
            status: 'exact',
            agents: [],
          };
          const entries = held.agents!;
          let entry = entries.find((one) => one.childId === childId);
          if (!entry) {
            entry = { childId, count: 0, longestGapMs: 0, dollars: null, status: 'exact' };
            entries.push(entry);
          }
          for (const total of [held, entry]) {
            total.count++;
            total.longestGapMs = Math.max(total.longestGapMs, item.gapMs);
            if (cost.dollars !== null) total.dollars = (total.dollars ?? 0) + cost.dollars;
            if (cost.status !== 'exact' || source.facts.truncated || facts[sessionId]?.incompleteSources)
              total.status = 'atLeast';
          }
          result.set(key, held);
        }
      }
    }
    for (const source of this.prices.keys()) if (!retained.has(source)) this.prices.delete(source);
    for (const value of result.values())
      for (const total of [value, ...value.agents!]) if (total.dollars === null) total.status = 'unknown';
    return result;
  }
}
