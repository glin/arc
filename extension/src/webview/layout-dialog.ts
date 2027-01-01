// One Settings dialog serves every session-heading gear in the panel.
// Its option pills post a setting change and reflect the latest host settings. Each hint is the explanation that the
// Settings editor shows, or says what the choice does.

import { Fragment, h, render } from 'preact';
import {
  CARD_LAYOUTS,
  PROMPT_POSITIONS,
  RESPONSE_TEXTS,
  TIMELINE_LAYOUT_WORDS,
  type TimelineLayout,
  type TimelineLayoutKey,
} from '../view/timeline-layout.ts';
import {
  AUTO_COMPACT_WORDS,
  WHEN_IDLE_CHOICES,
  idleMinimumChoices,
  type AutoCompactSettings,
} from '../view/idle-compaction.ts';
import { placeFloat } from './dom.ts';
import type { PanelToHost } from './protocol.ts';
import { keepRadioFocus, wireRadioPopover } from './radio-popover.ts';

export const LAYOUT_DIALOG_ID = 'layoutpop';

export const SETTINGS_DIALOG_WORDS = {
  title: 'Settings',
  hintDetail: 'Timeline layout and idle compaction, for all sessions',
  // The dialog of a saved page has no Response section and no idle compaction.
  savedHintDetail: 'How an open turn shows its subagents, commits, files, and prompt',
  openEditor: 'Open in Settings',
} as const;

export interface LayoutDialogOptions {
  document: Document;
  events: {
    document(type: string, listener: EventListener, options?: boolean | AddEventListenerOptions): void;
    window(type: string, listener: EventListener, options?: boolean | AddEventListenerOptions): void;
  };
  layout(): TimelineLayout;
  autoCompact(): AutoCompactSettings;
  // A saved page draws its response in one way and compacts nothing, so its dialog has only the first two sections.
  readOnly?: boolean;
  // False where no editor can open its settings, so the dialog has no row for them.
  editor?: boolean;
  post(message: PanelToHost): void;
  // Focus that opens the dialog shows no hint, which would cover the pills.
  withoutHint(target: HTMLElement): void;
}

export interface LayoutDialog {
  // Opens the dialog under a gear, or closes it when that gear already holds it open.
  toggle(gear: HTMLElement): void;
  // Redraws the chosen pills and the gears' expanded state after a render.
  sync(): void;
  close(returnFocus: boolean): void;
  isOpen(): boolean;
}

const VALUES = {
  cardLayout: CARD_LAYOUTS,
  promptPosition: PROMPT_POSITIONS,
  response: RESPONSE_TEXTS,
} satisfies Record<TimelineLayoutKey, readonly string[]>;

interface Pill {
  value: string;
  label: string;
  hint: string;
  checked: boolean;
  press(): void;
}

// The visible name of one setting, and its values as pills.
function pillGroup(key: string, control: string, name: string, pills: readonly Pill[]) {
  const nameId = `${LAYOUT_DIALOG_ID}-${key}`;
  return [
    h('div', { class: 'railfiltersectionname', id: nameId, key: nameId }, name),
    h(
      'div',
      { class: 'railfiltermatch', role: 'radiogroup', 'aria-labelledby': nameId, key },
      pills.map((pill) =>
        h(
          'button',
          {
            type: 'button',
            class: 'railfilterlabel',
            role: 'radio',
            'aria-checked': String(pill.checked),
            tabIndex: pill.checked ? 0 : -1,
            'data-control': `${control}:${key}:${pill.value}`,
            'data-hint': pill.hint,
            'aria-description': pill.hint,
            key: pill.value,
            onClick: pill.press,
          },
          pill.label,
        ),
      ),
    ),
  ];
}

function LayoutSection(props: {
  setting: TimelineLayoutKey;
  layout: TimelineLayout;
  post(message: PanelToHost): void;
}) {
  const { setting, layout, post } = props;
  const words = TIMELINE_LAYOUT_WORDS.values[setting] as Record<string, string>;
  const explanations = TIMELINE_LAYOUT_WORDS.explanations[setting] as Record<string, string>;
  return h(
    'div',
    { class: 'railfiltersection layoutsection' },
    pillGroup(
      setting,
      'layout',
      TIMELINE_LAYOUT_WORDS.sections[setting],
      VALUES[setting].map((value) => ({
        value,
        label: words[value],
        hint: explanations[value],
        checked: layout[setting] === value,
        press: () => post({ type: 'setLayout', key: setting, value } as PanelToHost),
      })),
    ),
  );
}

// The size applies only while idle compaction is on, so its row shows only then.
function IdleSection(props: { settings: AutoCompactSettings; post(message: PanelToHost): void }) {
  const { settings, post } = props;
  return h('div', { class: 'railfiltersection' }, [
    ...pillGroup(
      'whenIdle',
      'autocompact',
      AUTO_COMPACT_WORDS.names.whenIdle,
      WHEN_IDLE_CHOICES.map(({ value, label, hint }) => ({
        value: String(value),
        label,
        hint,
        checked: settings.whenIdle === value,
        press: () => post({ type: 'setAutoCompact', key: 'whenIdle', value }),
      })),
    ),
    ...(settings.whenIdle
      ? pillGroup(
          'idleMinimum',
          'autocompact',
          AUTO_COMPACT_WORDS.names.idleMinimum,
          idleMinimumChoices(settings.idleMinimum).map(({ value, label, hint }) => ({
            value: String(value),
            label,
            hint,
            checked: settings.idleMinimum === value,
            press: () => post({ type: 'setAutoCompact', key: 'idleMinimum', value }),
          })),
        )
      : []),
  ]);
}

export function createLayoutDialog(options: LayoutDialogOptions): LayoutDialog {
  const { document } = options;
  const pop = document.createElement('div');
  pop.id = LAYOUT_DIALOG_ID;
  pop.className = 'pop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', SETTINGS_DIALOG_WORDS.title);
  pop.tabIndex = -1;
  document.body.appendChild(pop);
  let anchor: HTMLElement | null = null;

  const draw = () => {
    render(
      anchor
        ? h(Fragment, {}, [
            h('div', { class: 'launchhead', key: 'head' }, SETTINGS_DIALOG_WORDS.title),
            ...(Object.keys(VALUES) as TimelineLayoutKey[])
              .filter((setting) => setting !== 'response' || !options.readOnly)
              .map((setting) =>
                h(LayoutSection, { setting, layout: options.layout(), post: options.post, key: setting }),
              ),
            ...(options.readOnly
              ? []
              : [
                  h(IdleSection, { settings: options.autoCompact(), post: options.post, key: 'idle' }),
                  options.editor === false
                    ? null
                    : h(
                        'button',
                        {
                          type: 'button',
                          class: 'launchrow railfilterchoice',
                          'data-control': 'settings-open',
                          key: 'open',
                          onClick() {
                            close(true);
                            options.post({ type: 'openSettings' });
                          },
                        },
                        h('span', { class: 'launchname' }, SETTINGS_DIALOG_WORDS.openEditor),
                      ),
                ]),
          ])
        : null,
      pop,
    );
  };

  const markGears = () => {
    for (const gear of Array.from(document.querySelectorAll<HTMLElement>('[aria-controls="layoutpop"]'))) {
      gear.setAttribute('aria-expanded', String(gear === anchor));
    }
  };

  // Align the dialog's right edge with the gear to keep it inside the panel.
  const place = () => {
    if (!anchor || pop.hidden) {
      return;
    }
    placeFloat(document.defaultView!, pop, anchor, { align: 'end' });
  };

  const close = (returnFocus: boolean) => {
    if (!anchor) {
      return;
    }
    const gear = anchor;
    anchor = null;
    pop.hidden = true;
    draw();
    markGears();
    if (returnFocus && gear.isConnected) {
      gear.focus();
    }
  };

  const open = (gear: HTMLElement) => {
    anchor = gear;
    pop.hidden = false;
    draw();
    markGears();
    place();
    const chosen = pop.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    if (chosen) {
      options.withoutHint(chosen);
      chosen.focus();
    }
  };

  wireRadioPopover(pop, close);
  // Focus moving to another control closes the dialog. A window blur with no focus target leaves it open.
  pop.addEventListener('focusout', (event) => {
    const to = event.relatedTarget as Node | null;
    if (!to || pop.contains(to) || anchor?.contains(to)) {
      return;
    }
    close(false);
  });
  // The gear moves when the panel resizes or scrolls, and the dialog follows it.
  options.events.window('resize', place);
  options.events.document('scroll', place, { capture: true, passive: true });
  options.events.document('pointerdown', (event) => {
    const target = event.target as Node | null;
    if (!anchor || (target && (pop.contains(target) || anchor.contains(target)))) {
      return;
    }
    close(false);
  });

  return {
    toggle(gear) {
      if (anchor === gear) {
        close(true);
        return;
      }
      if (anchor) {
        close(false);
      }
      open(gear);
    },
    sync() {
      if (anchor && !anchor.isConnected) {
        const section = anchor.closest<HTMLElement>('[data-session]')?.dataset.session;
        const replacement = section
          ? document.querySelector<HTMLElement>(
              `.sessionrow[data-session="${CSS.escape(section)}"] [aria-controls="layoutpop"]`,
            )
          : null;
        if (!replacement) {
          close(false);
          return;
        }
        anchor = replacement;
      }
      keepRadioFocus(pop, draw);
      markGears();
      place();
    },
    close,
    isOpen() {
      return anchor !== null;
    },
  };
}
