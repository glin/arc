# Panel accessibility

Read the section for the control you change. Session list controls and timeline controls use separate keyboard models.

## Keyboard and screen-reader contract

Every visible action must be keyboard reachable. Its accessible name must include its visible information. Use native controls where the layout permits. Inline prompt box skill marks use spans with the button role so they wrap with text. Disclosure controls carry `aria-expanded` and name what they open. Visible focus and words carry meaning independently of glyphs and color.

The Timeline landmark contains labelled session sections. Turn articles and compaction sections use their card heading as the accessible name. Turn body sections use visible subheadings. A session heading wraps buttons without becoming a control itself.

## Keyboard model

### Session list focus

The Sessions navigation landmark retains an accessible heading when the visible title does not fit. Groups have native headings and labelled lists. Each mounted session occurrence has one list item. Disclosure headings report total matches. Their `aria-controls` names the list only while it exists. Folded and empty groups omit that relation. Show more follows the list as a separate button. Its accessible name includes the section. [Header and scrolling](rail-and-navigation.md#header-and-scrolling) owns placement and scrolling.

Session selectors, sibling actions, disclosures, saved-view menus, and Show more retain native Tab stops. Up and Down move between disclosures, selectors, and Show more. Home and End reach their boundaries. Arrows from a sibling action start at its selector. Movement never selects a session. Modified, prevented, composing, and editable-field keys retain their behavior.

Shift+Tab from the first timeline stop reaches the separator, then the last session list control. Home returns to the first local navigation control. Shift+Tab then crosses header controls to Search. Native Tab reaches matching selectors and their actions. Enter or Space activates a focused native button.

Every displayed occurrence of the selected session carries `aria-current="true"`. Both densities retain the complete accessible name and full local activity timestamp. Figures and labels remain read-only. Clock updates do not announce changes.

When Arc updates the list, it keeps focus on the same action for the same session in the same group. If that occurrence goes away, Arc checks for another occurrence of that session, the group's disclosure, a nearby selector, then a visible header control. Folding a focused group returns focus to its disclosure. Show more retains focus while rows remain undrawn. Its final press focuses the last newly drawn selector. Either target scrolls into view after expansion. Unrelated updates preserve focus. Hiding the session list transfers focus from its controls or separator to compact navigation or the session view.

Session list cards accept `l`, `p`, and Delete for their own session. macOS also accepts Backspace and names only Backspace in the hint. Windows and Linux name Delete. Archived cards reject these keys.

### Session list width

The focusable vertical separator controls width. Left and Right change it by 10 CSS pixels. Home selects 160 pixels. End selects the viewport width minus the rendered separator width, floored and bounded below by 160 pixels. Its accessible range and value use those bounds. Keyboard changes save immediately. Pointer changes save on release or cancellation. As the viewport narrows, Arc caps the displayed width and keeps the saved preference. Arc restores the saved width when space permits. A deliberate resize updates the preference.

### Timeline navigation

The timeline has one independent roving Tab stop. Controls outside its navigation scope keep ordinary Tab stops. `webview/navigation.ts` owns the control walk.

Draw width-dependent actions as controls only where they work. Session heading labels are buttons while the session list fits. At narrower widths they are spans with native titles. Button labels use panel hints. The roving selector names the button tag so read-only labels never enter its walk. Session list labels stay inside their selector button and cannot contain buttons. Responsive replacement transfers focus and the navigation stop.

Each recorded card places a native Turn actions button after its disclosure in the roving walk. On a turn card, the bookmark button stands between them. It reports `aria-pressed`, keeps the name `Bookmark turn` with the turn in both states, and stays visible while the turn is bookmarked. A static heading stays outside that walk, so the first button after it is the card's first stop: the bookmark button on a turn card that has one, and otherwise the Turn actions button. The accessible name of each button identifies the turn. Whole-card hover or heading focus reveals both without moving content. They stay visible on devices without hover. Enter and Space on the Turn actions button open its native menu. Shift does not change its action. Updates preserve the focus identity of both. Closing the native menu returns focus to its surviving button unless another control owns focus.

The session heading contains sibling name, pin, menu, and Settings buttons in that order. On an archived session, Unarchive replaces the pin in the same button. A read-only panel draws neither. The name button contains only the title. Its press pins the selectable full name open and exposes `aria-pressed`. The other buttons follow it in the roving walk. An `.sr-only` span supplies the full local activity time.

Tab enters a pinned name's first Tab stop. Down enters its first action. Without Tab stops, either key enters the box only when its content overflows. Arrow, Page, Home, and End keys then scroll it. Escape, another name press, or an outside press closes it. Escape returns focus to the heading. Removing a focused worktree link keeps focus inside the popover.

Local heading changes preserve the keyboard stop. Update the shared keyboard order only when its controls or active Tab stop change. Archiving or unarchiving keeps focus on the button that holds the pin or Unarchive. Removing a focused label chooses that heading's Labels action. Full draws own final normalization.

Open popovers must rebuild only for their own content changes. Replacing a focused native control closes its option list even if focus returns. Activity command disclosures follow step identity when grouping changes. If retention removes the focused log row, the log restores focus locally while the card survives. When Codex records a live message, focus on a control in that message moves to the same control of the recorded one, or to the Activity word when that control does not show.

The Activity word controls disclosure. Message counts filter, and tool-category counts open raw-tool details. These controls keep ordinary Tab stops. Run and command controls share a separate roving stop inside the log. Shift+press on the Activity word changes every visible message together, in Activity and in the response. In a saved page, it also shows the earlier replies that the response holds back. Its hint describes that action through `aria-describedby` while focused. The bulk action returns focus to the word. Brief rows have no Tab stop. In a saved page, `Show N earlier replies` has one, and a press moves focus to the first reply it shows.

### Hints

Pressable controls use panel hints when they need information beyond visible text. Read-only text and rows inside open popovers use native titles. The times and the model inside a turn or live response head that opens have no native titles. A subagent name without a session link has no native title, and its row hint names it first. A commit row with a maker link puts its native title on the subject, the counts, the `made by` words, and a span around the hash, because the hash can be a button. The maker link hint repeats that title text. A session list row draws no native titles inside it. Its [hover box](rail-and-navigation.md#session-list) replaces them. The drawn box is hidden from assistive technology. The row's accessible description holds the box's fact lines that its accessible name lacks, normally the cache time left. A row that opens no box has no description. A hint gives the action and optional key, followed by its effect when available. The hint of a control that shows only its value gives the name of the setting instead. A hint with no accessible description of its own gives `aria-describedby` only to an available detail. Session-specific controls include the session title in their accessible names.

Plain pointer hints wait 300 ms. A session list row's hover box waits 500 ms. Moving between open plain hints opens the next immediately. While a hover box is open, moving to another row opens that row's box immediately, and a row with no box closes the open one. Entering a row from an open plain hint closes the hint and waits the row's full delay. Keyboard focus opens hints immediately. Pointer leave, focus leave, Escape, a press, session list scrolling, resizing, or control removal closes them. A change of the file icon theme or the color theme closes the hint of a file link. The scroll that brings a focused session list row or link into view leaves its hint open. An open hint takes the Escape that closes it. With focus outside the comment box and comment list, the press that closes the Stop hint also does what Escape does with no hint open, such as stopping the turn or the background subagents, or canceling the compaction.

A figure's popover waits 200 ms on hover. A press or keyboard focus opens it immediately, and so does hovering another figure while a popover of the same level is open and not pinned. The next turn price and the skill marks open on hover immediately.

A file link in a response, commentary message, compaction summary or question shows the path and any location. A location names a line or range in a text file or a heading in Markdown or HTML. A relative path stays relative, and backslashes in a Windows drive path show as forward slashes. A title written in the Markdown follows as detail, unless it repeats that path or the written address. A literal file citation shows its path with no location parsed from it. The path is a name hint. A file link's accessible description includes the displayed path with its location, then any such detail. A literal citation has none, because its accessible name holds the path. A link has no path hint when its words are already that path, the written address, or a literal citation's accessible name, unless it has a written title that says more. The file's icon stands before the path. A name without an extension has one only when the file icon theme or the letter badges name that file, and a path that ends in a separator has none. The panel asks the host for the theme's icon when a pointer or focus reaches the link, and shows the letter badge, when the file has one, until the answer arrives. The path keeps its place when the icon changes in an open hint. A hint that opened without an icon shows it the next time it opens, if the file has one.

A web link in the same places shows a globe and its address, with the host as the URL parser reads it. Spaces and control, format and other invisible characters in the rest of the address show percent-encoded. Long user information before the host is cut with an ellipsis. A written title follows as detail, unless it repeats the shown or the written address. The accessible description is the address with its full user information, then any such detail. A web link whose words are already its address has no hint, unless it has a written title that says more. The icons are hidden from assistive technology. Session links and links with other schemes, such as `mailto:`, have no hint.

The session name hint gives the full name, then the full local activity time when available. Another registered starting checkout adds `Started in`. Its hover shows plain worktree text. Its pinned name links the worktree and shows the complete selectable destination. The default checkout, ordinary subfolders, and unknown opening identities add no line. Name hints retain closing parentheses and break paths after internal slashes or backslashes. Their regular-weight name stops at eight lines.

Turn head hints give the plain action, the status, and the clock times, then describe Shift+click or Shift+Enter (Shift+click or ⇧Enter on a Mac) for every shown turn. Shift+Space performs that same action. A turn's clock times are its start and last activity. A compaction gives its compaction time. Keyboard focus reads a turn's accessible name, which holds the start time, then the status, last activity, and Shift lines of its hint. A live response hint gives the time its prompt was sent. Focus reads only its accessible name, which holds that time.

### Label editor

The label popover owns navigation outside the session list and timeline scopes. Arrows move between the find box, its clear button, the create row, and checkboxes. Home and End reach the boundaries outside the find box. Inside the box, they retain native caret movement. Clearing text returns focus to the box. Space and Enter toggle a focused checkbox. Enter in the box applies an exact existing label or takes the create offer.

Plain Tab with matching text applies the first visible unapplied existing label, clears the box, and retains focus. That row displays a Tab key before its count. The box describes the key for screen readers. Empty text or no matching unapplied label retains native Tab movement and displays no row key. Escape closes the editor and returns focus to its opener.

Keep the native find box mounted and uncontrolled during reconciliation. Its caret, undo history, and input-method composition survive row changes. Only explicit resets clear it.

### New session menu

The New session menu is a dialog of native buttons. Its triggers expose `aria-haspopup`. The empty timeline action has its own Tab stop outside the live region. Escape or pressing its expanded trigger returns focus to the action while it is present. An outside press or moving focus away leaves focus at its destination. Pinned and recent setups share one independent Tab stop. Each row contains sibling apply, Edit, and pin buttons. Tab enters from Same setup as current and leaves for Agent.

Up and Down wrap between rows, retaining button kind or falling back to the pin. Home and End reach boundary rows. Left and Right stay within a row. Unavailable pinned setups disable apply. Refreshes move a disabled stop to its pin. Removed rows use the same button in the next surviving row, then the previous row. Focus never remains disabled.

Opening focuses Same setup as current, then the list stop, then Agent. Edit and custom openings focus Agent. A confirmed pin moves focus to the new pinned row's pin. A confirmed unpin selects the next pin, then the previous pin. Before confirmation, focus stays on the pressed pin or its nearest surviving neighbor. Leaving that pin cancels pending focus movement. The field pin retains focus and follows refreshed pressed state. A hint on Edit or a pin consumes the first Escape. The next closes the menu.

Edit pinned setup names the dialog while the edit is open. Cancel focuses Edit on the pinned row. A successful save focuses the apply button on that row. Focus follows the setup list order if the target is missing or disabled.

While Save pin is pending, the fields and both actions are disabled. Arc focuses the dialog when focus is on one of its controls. A refused save returns focus from the dialog to Agent, or to Cancel if Agent is unavailable. A save result leaves focus alone when it has moved outside the dialog. Launching a pinned setup returns focus to the trigger. A new draft focuses the prompt box.

The New session fields, and Agent and Permissions in the prompt box, use shared select-only comboboxes. Each field retains DOM focus and one Tab stop. Arrows open options and move tentative selection without wrapping. Home and End reach boundaries. Page Up and Page Down move ten choices. Printable keys search names. Enter, Space, Alt+Up, Tab, or leaving accepts. Tab retains native movement. Escape or pressing the expanded trigger cancels. Hover never selects. Pressing an option accepts it. Disabling the focused field transfers focus forward to an enabled visible control, then backward if none follows.

The Model control and the gear in a session heading each open a dialog of radio groups. [`webview/radio-popover.ts`](../extension/src/webview/radio-popover.ts) owns their keys. Focus opens on the chosen radio of the first group. The arrow keys move focus inside a group, wrap, and choose nothing. Enter or Space chooses, and the dialog stays open. Tab moves to the chosen radio of the next group. Escape returns focus to the control. Past the last stop, Tab closes the dialog. From the Model menu, Tab then moves to the control after Model, and Shift+Tab from the first stop returns to Model. A letter in the model list moves to the next model whose name starts with it. The accessible name of the Model control says the model, the effort, and a speed other than Standard. A redraw keeps the focused control. When the control leaves, focus moves to the chosen radio of its group, or of the group that takes its place.

### Active window menu

The caret on the Active button is a native button that exposes `aria-haspopup`, `aria-expanded`, and `aria-controls`. Its accessible name and hint name the menu and the window the button counts, such as "Active window, 6 hours". While the reader names a view, the caret is disabled like the count buttons. Enter, Space, or Down on the caret opens the menu and focuses the checked row. With no checked row, focus lands on the first row.

The menu is a dialog holding one radio group of native buttons. Each row's accessible name includes its count, such as "6 hours, 8 sessions". Up, Down, Home, and End move between rows without wrapping. Enter or Space on a row chooses it, closes the menu, and returns focus to the caret. Escape closes the menu without a change and returns focus to the caret. An outside press closes the menu without a change. Tab from the last row closes the menu and moves focus to the control after the caret. Shift+Tab from the first row closes the menu and moves focus to the caret. Focus moving to any other control closes the menu and stays on that control. When the Active button leaves the header, the menu closes and focus follows the [Saved filters](rail-and-navigation.md#saved-filters) fallback, which never picks the caret. An unselected button leaves at a count of 0, and a selected one stays. A clock tick or a payload can then remove an unselected one. This can happen while the caret or a menu row holds focus. When the session list hides, the menu closes and focus moves to the panel's fallback outside the session list.

### Quick filters

In the View menu, the five `Filter` words are one radio group. An empty element owns them with `aria-owns`, because each pin sits beside its word on screen and a radio group owns radios only. A pin is a toggle button named `Quick filter.` and its lens, such as `Quick filter. Running`, and `aria-pressed` says whether that lens is a quick filter. Tab reaches each pin after its word. Up, Down, Home, and End pass over the pins, and from a focused pin they move as from its word. A press keeps focus on the pin.

Shift+Enter and Shift+Space on a quick filter button perform the same action as Shift+click. Holding the key performs the action once. While another lens is held, an unpressed button's hint and accessible description say "Shift+click or Shift+Enter adds it to the current filter", or "Shift+click or ⇧Enter adds it to the current filter" on a Mac.

### Filter terms

The filter box's query terms share one Tab stop before the input. Left and Right move between the remove buttons and `+N`. Enter or Space on a remove button removes its term. Delete removes it too, and so does Backspace on macOS. After a removal, focus moves to the next term, then the previous term, then the input. When every term comes to fit while `+N` holds focus, focus moves to the last remove button, then the input. Escape on a term folds an unfolded line and returns focus to `+N`. Otherwise Escape changes neither the query nor the box. The terms hide while the input holds focus, so Shift+Tab from the input leaves the box. The reader reaches the terms with Tab from the control before the box. A remove button names its term and its action, such as "Remove Active in the last 6 hours". `+N` reads as "3 more terms in the filter" and exposes `aria-expanded`.

### Agent request focus

The question tab strip stays outside the timeline walk. Tabs and the fold precede request actions. Focus movement after resolution excludes both. [Agent requests](agent-requests.md) owns question tabs and announcements. [Text editing](composer.md#text-editing) owns prompt recall.
