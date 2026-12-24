// Session list rows open one hover box in the shared hint box, beside the list.
// `railHoverBox` in `view/rail.ts` decides what the box holds. The box draws the row's own lines.
// The box is built when it opens, so a row stores none. The hint box accepts no pointer actions.

import { h, render } from 'preact';
import { contextClass } from '../view/card-presentation.ts';
import {
  railCacheState,
  railHoverBox,
  type RailDensity,
  type RailHoverRow,
  type RailHoverWords,
} from '../view/rail.ts';
import { element } from './dom.ts';
import type { HintBody } from './hints.ts';
import { appendNameText } from './inline-text.ts';
import type { RailCardView, RailStat } from './payload-contracts.ts';
import { RailCacheBolt, RailLabels, RailMeta } from './rail-lines.ts';
import { RailStats, WarningSign } from './stat-chip.ts';

// Whether an element cuts its own text. A range measures the whole text in fractional pixels.
// `scrollWidth` rounds, and misses a cut under one pixel.
function cutsText(node: Element): boolean {
  const range = node.ownerDocument.createRange();
  range.selectNodeContents(node);
  const style = getComputedStyle(node);
  const sides = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth];
  const room = sides.reduce((left, side) => left - Number.parseFloat(side), node.getBoundingClientRect().width);
  return range.getBoundingClientRect().width > room + 0.05;
}

// Whether a drawn line cuts one of its parts, or runs past its own edge.
function cutsLine(row: Element, line: string): boolean {
  const node = row.querySelector(line);
  return !!node && [node, ...node.querySelectorAll(':scope > span')].some(cutsText);
}

export function railRowCuts(row: Element): RailHoverRow['cut'] {
  return {
    name: cutsLine(row, '.railname'),
    meta: cutsLine(row, '.railmeta'),
    figures: cutsLine(row, '.railstats'),
    labels: cutsLine(row, '.raillabels'),
  };
}

export function railHoverBody(
  document: Document,
  card: RailCardView,
  row: Omit<RailHoverRow, 'figures'> & {
    figures: readonly RailStat[];
    // Whether the row's state line names the agent.
    agent: boolean;
    list: HTMLElement;
  },
  now: number,
  words: RailHoverWords,
): HintBody | null {
  const box = railHoverBox(card, row, now, words);
  if (!box) {
    return null;
  }
  const cache = railCacheState(card.cache, now);
  const full: RailDensity = 'comfortable';
  const root = element(document, 'div');
  const name = element(document, 'div', 'hintname');
  appendNameText(document, name, card.name ?? card.label);
  const lines = element(document, 'div', 'hintlines');
  root.append(name, lines);
  render(
    [
      box.meta ? h(RailMeta, { card, agent: row.agent || row.density !== full, density: full, now }) : null,
      box.figures ? h(RailStats, { stats: row.figures, contextClass }) : null,
      box.labels ? h(RailLabels, { names: box.labels.shown, more: box.labels.more }) : null,
      box.facts.length
        ? h(
            'div',
            { class: 'hintfacts' },
            box.facts.map((fact) =>
              h('div', { class: 'hintfact', key: fact.text }, [
                fact.kind === 'cache' && cache ? h(RailCacheBolt, { state: cache }) : null,
                fact.kind === 'warning' ? h(WarningSign, {}) : null,
                h('span', null, fact.text),
              ]),
            ),
          )
        : null,
    ],
    lines,
  );
  return { card: root, description: box.description, beside: row.list };
}
