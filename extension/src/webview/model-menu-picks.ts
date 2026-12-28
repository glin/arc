// The reader's presses in the Model menu that the host has not answered. The menu shows each one at once and keeps it
// until the host applies or refuses it. A state that the host sent before it saw a press still holds the older choice.

import type { AnsweredPicks, Menu, ModelMenuControl } from './protocol.ts';

type Item = Menu['items'][number];

export interface ModelMenus {
  model?: Menu;
  effort?: Menu;
  speed?: Menu;
}

export interface ModelMenuPicks {
  // Forgets each press that the host answered.
  settle(answered: AnsweredPicks | undefined): void;
  clear(): void;
  // Holds the press and returns its number.
  press(control: ModelMenuControl, value: string): number;
  // The menus as they stand once the held presses apply.
  shown(menus: ModelMenus): ModelMenus;
}

function choose(menu: Menu | undefined, value: string | undefined): Menu | undefined {
  if (!menu || value === undefined || !menu.items.some((item) => item.value === value)) return menu;
  return { ...menu, items: menu.items.map((item) => ({ ...item, checked: item.value === value })) };
}

export function createModelMenuPicks(now: () => number = Date.now): ModelMenuPicks {
  const held = new Map<ModelMenuControl, { press: number; value: string }>();
  let last = 0;
  return {
    settle(answered) {
      for (const [control, { press }] of held) if ((answered?.[control] ?? 0) >= press) held.delete(control);
    },
    clear: () => held.clear(),
    press(control, value) {
      // A clock keeps the presses of two panels in order.
      last = Math.max(now(), last + 1);
      held.set(control, { press: last, value });
      return last;
    },
    shown(menus) {
      const model = held.get('model');
      const speed = held.get('speed');
      const row = model && menus.model?.items.find((item) => item.value === model.value && !item.checked);
      const under = (control: 'effort' | 'speed', head: string): Menu | undefined => {
        const choices = row?.picked?.[control];
        if (!choices || !menus.model) return menus[control];
        const { agent, session } = menus.model;
        const items = choices.map((choice): Item => ({
          ...choice,
          name: choice.label,
          description: '',
          caution: false,
          kind: 'radio',
        }));
        return { control, agent, session, model: row.value, head, items, empty: '' };
      };
      // A Claude model pick turns off the Fast that an earlier press asked for.
      const overruled = row && speed && speed.press < model.press && menus.model?.agent === 'claude';
      return {
        model: choose(menus.model, model?.value),
        effort: choose(under('effort', 'Effort'), held.get('effort')?.value),
        speed: choose(under('speed', 'Speed'), overruled ? undefined : speed?.value),
      };
    },
  };
}
