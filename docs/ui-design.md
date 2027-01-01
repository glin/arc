# UI design

## Character and hierarchy

Use compact controls, quiet surfaces, inherited typography, and restrained borders. Cards serve the reading jobs in [Design goals](design-goals.md), without copying a native tree view.

The session list directs attention across sessions. The timeline presents the agent's claim beside the record. The prompt box supports the reader's next action. Keep cost, context, and usage prominent. Each figure must support an action or a useful glance.

Use spacing, alignment, and existing text roles before adding enclosures or accents. Preserve meaningful names and complete figures at narrow widths. Treat priority changes that hide information as design decisions.

## Theme, type, and surfaces

[panel.css](../extension/src/webview/panel.css) owns exact colors, dimensions, and text roles. Reuse its semantic variables and component rules. Inherit VS Code typography and use editor theme tokens for new surfaces, controls, focus, and selection.

Do not introduce another palette. Derive a new tint from the theme's foreground or focus color, as `--chipbg` does. Explicit dark and light status tones limit palette inheritance. They permit no unrelated literal colors.

Target at least 4.5:1 contrast wherever the text appears. Use the theme foreground for either the text or its background when the other uses a status tone.

A session list group name reads in the foreground ink, and its count stays muted.

Use tabular numbers and right alignment for comparable figures. Never ellipsize a figure or let its label displace its value.

Fenced code takes its colors from the editor's debug token colors, because the editor gives a webview no syntax colors. Keywords, booleans, and constants use the boolean color. Strings and regular expressions use the string color. Numbers use the number color. Commands, functions, types, and tags use the name color. Comments and diff headers use the description foreground. Diff lines use the added and removed tones. Every other token keeps the text color, except the keys, selectors, attributes, and Markdown parts that [Fenced code colors](turn-cards.md#fenced-code-colors) names. `panel.css` mixes each color toward the text color for contrast on the code background and under the comment tint. A highlighted comment range uses the text color.

The editor writes the text of all code in its preformatted text color, which is white in High Contrast Light. In that theme, inline code in a response or a headline takes the editor's preformatted text background. Code blocks take the theme foreground, and so do commented words in inline code.

Text the reader selects, and words selected for a comment, take the editor's selection background. They take the editor's selection text color when the theme sets one. In a code block, a theme without that color draws selected words in the theme foreground.

## Figures and breakdowns

A reader skims a breakdown before reading it. Each figure must be findable at a glance, without reading a sentence.

- Write a fact line as short fragments separated by middle dots, as in `728 requests · 120k average input`. Do not join facts into a clause with commas. A dot joins facts of one kind, and a gap separates facts of different kinds. A figure that qualifies the count before it follows a comma, as in `6 tool calls, 2 failed`.
- A model, its effort and its speed join with spaces, as in `Opus 5 high`. A value that is a phrase of its own, `model not recorded` or `Mixed speeds`, keeps a middle dot, as in `model not recorded · Fast` and `Opus 5 high · Mixed speeds`. Middle dots stay the separator for a list of facts and for a full setup line. Every setup row in the New session menu shows the full setup line, including the agent and model that a pinned or recent row's name already says.
- Keep two figures apart. When a line holds two figures, lead with the one the reader acts on and set the other in a quieter text role or its own column.
- Lay out repeated rows as a table. Each field of a row, such as name, count, cost, bar, and share, sits in its own column, so the field aligns from row to row. Give a count its own column with space between it and the name.
- Keep each row's fields close together. In a wide popover, the eye must not travel from a label at the left edge to its figures at the right edge. Cap the width of the row's columns instead of stretching them across the surface.
- Show the hierarchy. A section heading uses a stronger text role than its rows. A divider or spacing separates sections that describe different subjects.
- Place a fact line inside the section it describes. A line under a shared chart reads as a fact about every part of that chart.
- Omit a chart that has one part. A split bar at 100 percent shows nothing.
- Pick the mark by the reader's question. A meter shows the share one part takes of one whole. Rows with bars compare parts of real size. Aligned rows without bars list parts whose digits already carry the comparison. One popover carries one kind of mark, except that a main bar can stand over short bars.
- Open a popover about one whole with one main bar in its heading. Its parts follow as rows with a name, a short bar, and a share, each in its own column. The main bar is longer and thicker, so the reader sees the whole first. The Context popover is the reference.
- Show a limit as a mark on the main bar, with its name and figure under the mark. The track past the limit is fainter.
- A short bar shows relative size. The share beside it gives the figure.
- Show the figures a reader acts on. Put the meaning of a term, the method of an estimate, and a caveat in the hover of the words they explain and in the accessible text. Do not collect them under a fold. A popover that has the About these figures fold keeps it.
- Before proposing a treatment for a figure, compare every surface that shows the same measurement. For the same reader question, match the units, the order of figures, and the mark. Keep labels that say when or over what period each figure was measured.
- When a figure covers more than the event on its card, make its scope clear. Propose removing a session total that a reader could take for the amount of one event.
- Keep every visible figure in a row of one kind. A cost row shows dollars and its share, and its hover gives the token count.
- In a cost or context breakdown, show the first three rows of a long list and fold the rest behind a `View N more` expander, which opens to `Show fewer`.

Follow the [project UI rules](../extension/AGENTS.md#ui-work) for text ownership, relative sizing, and shared treatments. Read production markup before reusing a CSS class.

## Turn card record lists

Use the [Files pattern](turn-cards.md#card-and-disclosure-contracts) for every record list on an interactive turn card. Keep the full figures in the section heading and show up to 20 rows in the list's own order. Each press of `Show N more` appends up to 20 rows. Give the number the next press adds and name the items. Use `rows` when the list mixes kinds of record. After the last batch, `Show fewer` returns that section to its first 20 rows. Keep sections independent. Show the complete list in the scrollable chip popover.

## Choose the pattern by its job

| Reader job | Pattern and production reference |
| --- | --- |
| Run an action | Use a filled or secondary button. See [Button kinds](#button-kinds) and [composer.ts](../extension/src/webview/composer.ts). |
| Open or close a section | Use that region's disclosure. See the section rendering in [card.ts](../extension/src/webview/card.ts). |
| Read a figure, with detail when available | Use `StatChip` for turn-card chips and session-heading figures. Use `StaticStatChip` for session list figures and inline figures in record rows. Both live in [stat-chip.ts](../extension/src/webview/stat-chip.ts). |
| Inspect detail near its source | Use [stat-detail.ts](../extension/src/webview/stat-detail.ts). Preserve its distinction between read-only detail and actionable content. |
| Filter or select a view | Follow the session list patterns in [rail.ts](../extension/src/webview/rail.ts) and [Session list](rail-and-navigation.md). |
| Change related settings | Follow the grouped controls in [layout-dialog.ts](../extension/src/webview/layout-dialog.ts). |

A link element serves navigation. The [link kind](#button-kinds) is a look for a button.

A read-only session list figure must not acquire an independent press target inside its row's button. A figure with available detail must retain its keyboard behavior and accessible state. [Panel accessibility](panel-accessibility.md#keyboard-and-screen-reader-contract) owns those contracts.

Use an X to close, a magnifying glass to search, and a gear for settings. Use words for unfamiliar actions and named choices, including periods and settings values. In new and changed UI, never draw a new icon and never write path data by hand. Reuse an icon that the panel has, or copy an official [VS Code icon](https://github.com/microsoft/vscode-codicons) without changes to its shape. When that set has no fitting shape, copy a [Fluent System Icon](https://github.com/microsoft/fluentui-system-icons) the same way. Never use a text character or a list marker as a chevron or a fold mark. Credit each copied icon in [the icon credits](../extension/icons/README.md). Give icon buttons accessible names and panel hints through the [keyboard and screen-reader contract](panel-accessibility.md#keyboard-and-screen-reader-contract). Hide decorative icons from the accessible name.

Show a file with the icon of the reader's file icon theme, and with the letter badge when the theme gives none. Show a web address with the globe, its host in the main ink and the rest in the muted ink.

`statusMark` in `webview/icons.ts` draws every status mark. The running dot is the VS Code icon `circle-filled`, because the system's fonts set the size of a text character and the circle character differs widely in size between macOS and Windows. The other status marks are text characters, so their size and shape follow those fonts. The VS Code check and X are thinner than the text beside them, and that set has no heavier version. Before replacing those marks too, compare the Fluent System Icons, which have heavier shapes.

Chevrons are the VS Code icons `chevron-down`, `chevron-up`, and `chevron-right`, from `webview/icons.ts`. A chevron on a control that opens a menu or a popover is `chevron-down` and stays while it is open. The account usage bar sits at the bottom edge of the window and its popover opens upward, so it shows `chevron-up` while closed and `chevron-down` while open. Collapse prompt box shows `chevron-down`, and Restore prompt box shows `chevron-up`. Do not add a chevron as decoration.

In a new or changed fold, put a fold mark before the words of the fold. It is `chevron-right` while closed and `chevron-down` while open. Group headings, request cards, queued prompts, tool call rows, and `details` lines in cards and popovers, including `View N more`, use it. A running or interrupted tool call group shows its status mark in place of the fold mark. Take the chevron from the value that sets `aria-expanded` or `open`. Turn card section headings, `Show more` under clamped text, and a link-colored `Show more` button under a list in a card or the session list are words only.

Give every new or changed control that a reader can press a change under the pointer. Use the hover of its kind. A control keeps its hover treatment while its menu is open. A disabled control does not change. Keep hover different from the focus outline, because both can show on one control. VS Code registers no toolbar hover ground for its high-contrast themes, so the gray fallback shows there. Add a `--vscode-contrastActiveBorder` border with the ground. The high-contrast themes set that color, and a custom theme can too. The high-contrast themes set the filled button hover ground to its rest ground and set no secondary button hover ground, so the gray fallback shows on a secondary button there. A filled or secondary button also takes a `--vscode-contrastActiveBorder` edge under the pointer.

A hover ground or border stays inside the surface that holds the control, including at a rounded corner.

Start a new or changed menu with a visible heading that names the setting when its trigger shows only the current value and no visible label names it. The Permissions menu of the prompt box is an example. Options with descriptions, such as permissions and models, share one row: a tick in its own column on the chosen one, a semibold name, and the whole description under it in the quiet tone. Rows run from edge to edge. The chosen row takes `--vscode-list-focusBackground`. A menu with several named sections, such as the Model menu, starts with the name of its first section.

### Button kinds

Make every new or changed control that a reader can press one of six kinds. Pick the kind by the job, and give a kind the same look in every region.

| Kind | Job | At rest | Under the pointer |
| --- | --- | --- | --- |
| Filled | The one main action of a surface, such as Send, Create draft, Allow, and Save | `--vscode-button-background` and `--vscode-button-foreground` | `--vscode-button-hoverBackground` |
| Secondary | An action beside a filled button, or a lesser action that stands alone, such as Cancel, Deny, and Copy | `--vscode-button-secondaryBackground` and `--vscode-button-secondaryForeground` | `--vscode-button-secondaryHoverBackground` |
| Icon | A button that shows only an icon. A field that opens a list takes the same hover | No ground | `--vscode-toolbar-hoverBackground` and the foreground ink. An icon that rests in the link color keeps it |
| Row | An item in a menu or a list, and a button with words in the session list head | No ground | `--vscode-list-hoverBackground` |
| Quiet | A small choice among peers: a prompt box picker, a label, a request tab, a period | A border in `--edge`, or none | The foreground ink. A missing border appears in `--edge`. A border in `--edge` takes `--vscode-focusBorder` |
| Link | Words with no ground and no border: a heading that folds, a fold line, an underlined action | The description or foreground ink | `--vscode-textLink-foreground`. Words that rest in that color gain an underline, or a thicker one when they rest underlined |

A small group of choice buttons, such as tabs, period headings or the View menu's option buttons, offers one choice among peers. Each draws a border in `--edge` with no ground at rest. The chosen one takes the list selection ground and foreground, a `--vscode-focusBorder` border and semibold words. Tabs and headings that choose what the content below shows have 3px corners. Buttons that set an option in a menu have pill corners. The options of a setting use these pills in every popover and dialog, except options with descriptions. One button for a choice that is on or off, such as Compact when idle in the Context popover, takes the chosen look while it is on and reports `aria-pressed`. A tick stands before its words while it is on, and the words and the button keep their place and width. An action that stands beside that button, such as Compact now, takes the same pill with foreground words, and never takes the chosen look.

Stop is a secondary button with the shape of Send. Its ground is the foreground color mixed at 16 percent, and at 24 percent under the pointer.

Give a filled or secondary button the pointer cursor. Draw a disabled button at reduced opacity with the default cursor. In a [starting draft](session-setup.md#session-controls), setup controls with choices keep full opacity.

Do not use an ink change from the description color to the foreground color as the only hover. Light Modern sets both to one color.

A figure with detail is not a button. Its hover opens its detail.

## Transient popovers

Dismiss a transient popover when the reader presses Escape, presses outside it, or presses its expanded trigger. Also dismiss it when focus moves outside the popover and trigger. Escape and trigger dismissal return focus to the visible trigger. If no trigger is visible, focus an existing surrounding control. An outside press or a change of focus leaves focus where the reader moved it.

Give a file list popover, and any new popover with a long list and an action, one scroll area. While it scrolls, keep the total at the top and the action at the bottom, with a line between the action and the rows. A note after the rows scrolls into view below the action. When there is no room for about two rows between the total and the action, let everything scroll together. That also happens in a browser without scroll-state container queries, which an exported page can open in.

Tab and Shift+Tab let focus leave at either end. Ignore a null focus destination when the window loses focus. Moving focus, selecting, or updating content within the popover keeps it open.

Focus the selected available control on opening. Otherwise, focus another usable control or the named dialog with `tabindex="-1"`. Preserve the focused element through updates. If an update removes it, focus a remaining control or the dialog. Move focus only while the popover still owns it.

A popover that holds only a text field and its buttons has no visible heading. The field has its own background and border inside the outer frame, and its accessible name says what it is for. The field border shows the focus line while the text has focus. The buttons stand below the field inside the outer frame.

Aim for at least 3:1 contrast against the panel for the outline of a floating surface for writing over panel text. Use `--vscode-contrastBorder` or fall back to mixing 60% of `--vscode-foreground` with transparent in sRGB. The mix can fall below 3:1 in themes with low text contrast. Menus and other popovers use the quiet border. The prompt box stays fixed in the panel with its inset style.

A popover the reader can move shows a grip. A popover with a heading has the grip at the end of the heading, and the heading drags it. A popover with a text field and no heading has its grip in the top right corner of the field, level with the first line of text. When the text scrolls, the scrollbar runs along the right edge of the field and the grip sits to its left. The grip and the empty part of the button row drag it. The arrow keys move the popover from the grip.

A popover the reader can resize has one resize control, at the bottom right corner of its outer frame. It changes the width, and the height of a field for longer text. Shift and the arrow keys on the grip change both from the keyboard. A field for longer text in a popover grows with its text to a limit and then scrolls. The corner and the keys set its height past that limit.

Omit a redundant Close button when these dismissal routes suffice. When an explicit Close action is necessary, use a recognizable X icon with an accessible name.

## State and language

Use [Glossary](glossary.md) terms for regions, actions, records, and states. [Panel navigation](panel-navigation.md#context-menus-and-copy) owns menu ordering and copy. The [project UI rules](../extension/AGENTS.md#ui-work) own hints, timestamps, compound text, and platform labels.

Distinguish focus, selection, unread state, and agent state. Pair color with visible text or another recognizable cue, plus its accessible name and state. Follow [Panel accessibility](panel-accessibility.md#keyboard-and-screen-reader-contract) for keyboard reachability and focus behavior.

### UI text

These rules cover every label, hover, menu, message, and accessible name a reader sees.

- Name the thing or the action instead of explaining what it is for. A menu heading is a noun, not a question.
- Before naming a control or a figure, trace the control to its effect and the figure to its calculation. Name the result as the reader meets it, even when the code calls it something else.
- Call an agent vendor's feature by the name in the vendor's current UI, such as MCP servers or Accept edits.
- Before writing a sentence, trace each state that reaches it, and keep it true in all of them. An empty list can also mean that no answer has arrived.
- Never write that a thing takes, offers, names or gives no other thing, as in `Haiku 4.5 takes no effort setting`. Say what is missing in plain words, as in `Effort is not available for Haiku 4.5`.
- Put a comma before the last `and` or `or` in a list of three or more, as in `subagents, commits, and files`. A title can list names with commas alone, as in `Model, effort, speed`.
- Use the words a reader would say. When an exact label reads awkwardly, keep the short plain one and put its limits in the popover, as `no file changes` does.
- Say it once. Drop a hint that repeats visible text, and a legend for a mark whose hover explains it. The hover of a menu button does not list the menu's items.
- When a sentence has to correct what a button's label implies, change the label. Keep an explanation of a condition or a consequence that the label leaves out.
- An error message says what failed, and gives the cause when Arc knows it. The reader must be able to understand it after a separate notification disappears.
- When a control shows only its value and has no visible label, its hover names the setting. Add a sentence only for something that neither the control nor its open menu shows.
- Map a known status code to words, or leave it out when the reader has nothing to do about it, and show an unrecognized value as reported. Never put an identifier or an internal name where a label belongs.
- Capitalize each main word in command titles and native menu items, as VS Code does. The words `a`, `an`, `the`, `and`, `as`, `at`, `in`, `of`, `on`, `to`, and `with` stay lowercase unless first or last, as in `Mark as Read` and `Set Up Claude Hooks`. End a menu title that opens a dialog with three dots. Use sentence case for text the panel draws, and start text after a middle dot in lowercase.
- Keep the case a reader typed in a name or a label. Write the capitals of Arc's own text in the text, and never set them in CSS.
- A short status beside or under figures, such as `resets in 2h` and `updated just now`, can start in lowercase.
- Read the label, hover, and accessible name together as composed.

## Review and enforcement

For implementation, follow [Development](development.md#fast-iteration) and its build and screenshot workflow. For a proposal or panel review, use [panel-mockup](../.claude/skills/panel-mockup/SKILL.md), including its production markup and data cases.

Compare the changed component with its rendered peers at wide and narrow widths in both default themes. For color changes, include dark and light high-contrast themes and a representative installed custom theme. The [isolated editor](isolated-editor.md#isolated-extension-host) offers only the built-in themes, so the owner checks the custom theme in their own window. Do not treat a missing theme check as a pass.

For a changed control, capture rest, hover, keyboard focus, open, and disabled. The screenshot driver's `focus` option reaches focus. Its `hover` option captures only a control that opens a hint. For the hover of another control, load `pageHtml()` from `panelfixture.ts` in a temporary Playwright script and hover the control there, as the browser tests do.

The [screenshot driver](../extension/scripts/panel-shots.ts) clears focus and marks cards read. Check focus and unread states separately when a change affects them. Static captures do not establish keyboard or screen-reader behavior.

The [tone-sheet generator](../.claude/skills/panel-mockup/tone-sheet.ts) and contrast tests share [tones.ts](../extension/src/tones.ts), so their agreement is not independent evidence. The contrast test in [panel.webview.test.ts](../extension/src/panel.webview.test.ts) models default themes and names known failures. `EXCLUDED_TONES` in `tones.ts` defines additional exclusions. Neither establishes contrast across every theme or rendered state.

Follow the [test rules](../AGENTS.md#tests) and [browser test limits](../extension/AGENTS.md#browser-tests) for automated guards.

Name the reader need when proposing an exception. Do not turn a known implementation deviation into a design rule. An approved mockup carries the fidelity and approval requirements in the mockup workflow.
