// The state line, the cache bolt and the labels that a session list row and its hover box both draw.
// The parts carry no native title, because the hover box is all that a row opens on hover.

import { h, type ComponentChildren } from 'preact';
import {
  railAgeFormat,
  railCacheState,
  railRunningWord,
  railStatusClass,
  railTimeSlot,
  type RailCacheState,
  type RailDensity,
} from '../view/rail.ts';
import { inlineText } from './inline-text.ts';
import type { RailCardView } from './payload-contracts.ts';

// The bolt is hidden from assistive technology. A row's accessible name says its cache state.
// The Active count draws the bolt at its own size.
export function RailCacheBolt({ state, count = false }: { state: RailCacheState; count?: boolean }): ComponentChildren {
  return h(
    'svg',
    {
      class: `railcache${count ? ' railcountcache' : ''} is-${state}`,
      viewBox: '0 0 12 12',
      width: count ? undefined : '12',
      height: count ? undefined : '12',
      'aria-hidden': 'true',
      focusable: 'false',
      'data-cache-state': state,
    },
    h('path', { d: 'M6.9 1.3 2.6 7h2.8L5 10.7 9.4 5H6.6z' }),
  );
}

// `agent` is false for a row under an agent group's heading, which already names the agent.
export function RailMeta({
  card,
  agent,
  density,
  now,
}: {
  card: RailCardView;
  agent: boolean;
  density: RailDensity;
  now: number;
}): ComponentChildren {
  const slot = railTimeSlot(card.status, !!card.unsentWord, card.subagents, card.commands);
  const cache = railCacheState(card.cache, now);
  const bolt = cache ? h(RailCacheBolt, { state: cache }) : null;
  const running =
    card.status === 'running' && card.runningSince !== null ? railRunningWord(card.runningSince, now) : null;
  return h(
    'div',
    { class: 'railmeta' },
    inlineText([
      agent ? h('span', { class: 'railagent' }, card.agent || card.agentWord) : null,
      h('span', { class: railStatusClass(card.status) }, [
        slot.word || '',
        running ? [' ', h('span', { class: 'railfor' }, running)] : null,
      ]),
      slot.time ? null : bolt,
      h('span', { class: 'railunsent' }, card.unsentWord || ''),
      h(RailWhen, { at: card.at, density, now, hidden: !slot.time }),
      slot.time ? bolt : null,
    ]),
  );
}

// A comfortable row holds both ages, and the stylesheet draws the short one in a narrow list.
// The two change at the same instants, so a redraw for the long age keeps both current.
function RailWhen({ at, density, now, hidden }: { at: number; density: RailDensity; now: number; hidden: boolean }) {
  const age = railAgeFormat(density)(at, now);
  const short = railAgeFormat('compact')(at, now);
  return h(
    'span',
    { class: 'railwhen', 'data-at': String(at), 'data-short': density === 'compact' ? undefined : short, hidden },
    density === 'compact' ? age : h('span', {}, age),
  );
}

export function RailLabels({ names, more }: { names: readonly string[]; more: string | null }): ComponentChildren {
  return h(
    'div',
    { class: 'raillabels', hidden: !names.length && !more },
    inlineText([
      ...names.map((name, index) => h('span', { class: 'raillabel', key: `label:${index}:${name}` }, name)),
      more ? h('span', { class: 'raillabel raillabelmore', key: 'more' }, more) : null,
    ]),
  );
}
