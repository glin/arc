# Session list

Use this guide for session rows, labels, saved filters, saved views, and read or status state. Source paths are relative to `extension/src/`.

Read [session queries](session-queries.md#session-query-syntax) for matching, [panel accessibility](panel-accessibility.md) for keyboard behavior, [panel navigation](panel-navigation.md) for menus and links, and [panel rendering](panel-rendering.md) for retained updates and loading.

## Session list

`turnrail.ts` projects session rows. Pinned sessions lead, and active work rises without reordering existing sessions on each activity event. Agent runs and archived sessions have separate buckets. Presentation changes do not determine transcript discovery.

When a non-archived agent run has a pin or label, the panel lists it as the reader's session. It leaves Run by agents and counts under Running, Active, Unread, and Needs input. Pins and labels count regardless of who applied them. Removing the pin and every label returns the session to Run by agents. Prompt box input or a Remote Control connection makes it the reader's own, as [card sources](timeline.md#card-sources) defines.

A saved view still shows a matching agent run with no pin or label. The counts still exclude that session. `panelAgentRun` in `domain/session-query.ts` owns the rule. A pinned agent run still shows "run by an agent" because that wording follows the underlying classification.

Use session IDs for actions and saved state. Titles are mutable display text.

The shared responsive breakpoint selects the wide session list or compact navigation, independently of row count. The wide list remains available with zero or one session. Returning from narrow layout restores the selected draft. `webview/chrome.ts` owns compact controls. Their visibility must settle before the timeline measures its sticky heading offset from their height. The timeline measures it after each render, after the session list shows or hides, and when their size changes. While the compact native picker has focus, defer option changes until blur.

### Figures and density

Session list and heading figures use the persisted incremental spend index for cost and whole-session turn count. Cost includes delegated work. Turn count covers the main session alone. Both require complete sources and must not change with selection. `view/rail.ts` owns figure order.

Context uses parsed facts or the bounded metadata tail that also supplies title and status. A tail without the newest turn supplies no context. Do not add a transcript read for a session list figure. Omit missing figures, including their gaps.

Every added metric needs a selection-independent source covering its caption's scope. Store current or tail source facts in the derived entry, then calculate display values when building rows. The ordinary parser replaces metadata facts. Whole-session aggregates belong in the persisted incremental index. Omit values when neither source covers their scope.

`sessionRunningSince` in `turnrail.ts` supplies the earliest active recorded turn or busy-child start. Without either, omit duration.

The heading's turns hover includes session span, available compaction counts, and the number drawn when fewer than the whole-session count. Its bulk action opens or closes only drawn cards. Its wording must name that scope.

Save `railDensity` beside `railWidth`, outside saved filters and views. `webview/rail.ts` owns the Rows controls. `view/rail.ts` owns density-specific ages and hover content.

[Session list focus](panel-accessibility.md#session-list-focus) owns accessible names and read-only figures and labels. A row's hover box completes the row, in Full and in Compact. A Compact row always has one. A Full row has one only when it cuts its name, state line, figures or labels, folds labels, or its cost figure has a warning or is partial. In a narrow list a Full row draws the Compact age, which the stylesheet picks by the list's width. A short age alone opens no hover box. The box starts with the session name, which stops at eight lines. It then draws whole the state line, the figures or the labels when the row cuts one or its density leaves it out. At most eight labels show before `+N more`. Fact lines come last. In Compact, one gives the last activity when the row hides its age. One gives the cache time left while the bolt shows, and one gives the short text of each warning on the cost figure. A partial cost adds one line for each reason: incomplete main agent usage, incomplete delegated usage, usage that could not be priced, and requests that could not be counted exactly. These lines draw the warning sign only when the cost figure has one. A figure's detail text is never in the box. `railHoverBox` in `view/rail.ts` owns these rules, and the host supplies the texts as `warningTexts` and `incompleteTexts` on the figure. `webview/rail-hover.ts` measures cut lines when the box opens. A list draw or clock tick measures only the row whose box is open. Never measure the other rows. The box opens beside the list, level with the row. With less than 16em there, it opens below the row, or above it when below has no room. The box can take the whole height of its place. When it needs more, the name gives up lines first, then the labels give up height. The panel clock keeps an open box current. [Hints](panel-accessibility.md#hints) defines delays, dismissal and the accessible description.

### Labels

`turnlabels.ts` owns reader-defined labels. Session rows carry all names in `labels` and the displayed subset in `labelChips`. Matching reads the complete list. Folding must not change stored names.

The session heading reads labels from authoritative session list rows, not its timeline session rows. It draws every label without folding. Pressing an available heading label writes its query term and focuses the filter box. The selected session stays open while its card follows the filter. [Timeline navigation](panel-accessibility.md#timeline-navigation) owns responsive controls and focus fallback.

Open the label editor from the card action, either session context menu, or the heading's label action. [Session list focus](panel-accessibility.md#session-list-focus) defines the shortcut that opens it, and [Label editor](panel-accessibility.md#label-editor) defines its keyboard routes. Below the breakpoint, use the heading action or context menu. Filing requires no parsed turn. Label actions remain available when read actions lack a boundary.

Each opening requests fresh label rows. The popover offers workspace labels with session counts and a find-or-create field. A new name is created and applied together. Submit the complete name list for that session. The extension checks spelling and limits, writes it, and replies with fresh rows. Preserve an open editor's row order so a checked label does not move. A new opening leads with applied labels.

Every label write updates every panel. An editor open on another session requests its own fresh rows because workspace counts and membership change. Refind its anchor after redraw, preferring its initiating occurrence, then the card action, heading label action, and heading. A comma makes a name sound like multiple labels when read aloud. Names equal through the name ceiling identify one label. Show these notes while the triggering name is typed.

The extension owns labels. Panel state saves exclude them so an older tab cannot overwrite them. Initial renders and session list updates carry the workspace catalog, counts, and count wording. Catalog changes participate in update comparison, including removal of a label's final holder.

### Provisional identity and rename

Adopting a provisional session moves labels, pinning, and archive membership to the durable ID. A bounded alias routes delayed actions. Browser replies retain provisional identity until a complete render supplies the exact mapping. The prompt box, heading, and open label editor adopt together at that render. Delayed label actions and replies must still reach that editor.

An incremental list update projects the durable row onto its provisional shell only with the same mapping. Otherwise, retain the last coherent provisional row. The provider owns durable pinning and archive membership, including delayed saves and native menu changes. Call `sweepDraftLabels` only when loading stored state. Normalization must retain labels belonging to live drafts.

Saved sessions offer Rename in card and heading context menus, including while running. Provisional sessions and rows projected onto provisional IDs offer none. Preserve `sessionPersisted` in menu context. Only the invoking panel opens the editor, beside the opening control. Start from the full name, not shortened card text. [Session rename](agent-protocols.md#session-rename) defines provider behavior.

Match rename answers by session and request ID. A reloaded panel must not reuse request IDs. Ignore replies for closed editors or later requests. Sending disables edits, Cancel, and Save name, but Escape, outside presses, and another popover still dismiss the editor. Dismissal does not cancel delivery. Success closes it. Failure retains the submitted name and error. A removed session closes its editor. Move focus on an answer only while focus remains in the editor or has fallen to the page body. Return to the live opener, or the timeline when narrow layout hides the card.

### Header and scrolling

`webview/panel.css` owns header placement. Sessions disappears at widths up to 14.8em. The filter box takes a separate line at widths up to 22.5em. Restored panels start with the box closed.

The magnifying glass opens the box. Its cross clears and closes it, returning focus to the magnifying glass. Escape first dismisses completion, then clears a nonempty query, then closes an empty box. Escape on a filter button changes neither query nor box. A filter press preserves box visibility.

While the box is open and its input does not hold focus, the query draws as terms on one line. The input also counts as losing focus when its window loses focus. `railQueryTerms` in `view/session-query.ts` splits the query into terms, and `railTermRow` in `webview/rail.ts` draws them. Each held lens is one term, such as `Active · 6h`. Together the terms hide the shared exclusions. A `find:` word and any word the parser does not read as a term draw as plain text with no remove button. Terms that do not fit fold into one `+N` button, and `railTermFold` computes the fold from measured widths. Pressing `+N` unfolds the terms in place, so the line wraps. The line folds again on blur, on Escape, and on the next query change. Removing a term removes exactly the words it covers, and removing a lens writes what a press on its filter button writes. Focus shows the typed query. The input stays mounted under the terms, so its caret and combobox attributes survive. A press on plain text or the empty part of the line focuses the input. [Filter terms](panel-accessibility.md#filter-terms) owns the keyboard contract.

Unselected configured buttons stay hidden until catalog publication supplies their counts. A selected configured button appears without a figure before then, so a restored selection stays clearable. Hide the quick-filter row when it has no buttons. After catalog publication, show configured buttons with positive scoped counts or while selected. An unselected Active at a count of 0 hides with its caret. A selected Active at 0 keeps its figure and caret. The reader clears it with a press or with the remove button on its query term. The buttons' order is Running, Active, Unread, Needs input. A selected zero stays enabled for every button. Selecting a lens that is not a quick filter never adds its button. Counts belong in accessible names. Active describes warm or nearly expired caches in its icon, accessible name, and hint.

While naming a view, freeze button counts and cache information, and refuse their presses. Payloads and saved-filter updates preserve the typed name. Naming completion refreshes the buttons.

`#rail` owns scrolling. Bucket headings stick below the measured header, including Project cost when present. Set top scroll padding from that height so keyboard destinations remain visible. Ordinary structural updates preserve scroll. Pinning scrolls to the top once.

Project cost appears after wide-list controls and before sessions. Its agent breakdown requires indexed evidence. Recorded zero counts as evidence. An empty accumulator does not. Open its dialog below the button when at least a control or text line fits. Otherwise, use the viewport with scrolling. The compact face retains its own placement.

### Filter completion

`filterOffers` in `webview/rail.ts` owns caret-token completion. `labelSuggestions` in `view/session-query.ts` owns match ranking and quoting. Preserve surrounding query words when accepting a completion.

Keep focus in the combobox. Expose `aria-expanded`, `aria-controls`, and `aria-activedescendant`, with `aria-selected` on options. Up and Down move the active option. Enter and Tab accept. Escape dismisses suggestions for that token without editing it. Another token or reopening restores suggestions. Leave input-method composition keys alone. Tooltips expose complete names when text is shortened.

Filtering narrows the session list alone. Content search has separate timeline results. Empty results must describe a nonmatching filter without implying missing transcripts.

## Saved filters

`domain/rail-filters.ts` owns named query and sort snapshots. Apply filters before `railSections` assigns views and groups. They create no section and change no saved view, section order, or remembered fold. All sessions is built in. It clears the query and restores the current default order.

`domain/rail-filters.ts` owns lens terms, recognition, presses, and stored-query migrations. `RailFilterPicker` in `webview/rail.ts` owns the View menu controls.

Shift+click an unpressed quick filter button to add its lens to the held lenses. A plain press on an unpressed button selects its lens alone. Either press on a pressed button removes its lens. Releasing the last held lens also removes the shared exclusions. Releasing Active leaves a typed Active word for another window in the query. If another lens is held when you release Active, the shared exclusions stay and the typed word keeps Active pressed. An unpressed button counts the sessions a plain press shows before retention. For pressed Running, Unread, or Needs input, the figure counts its own lens within the query its press writes, with remaining held lenses removed. The held Active figure uses its window and the terms outside the held lenses, including typed words for other windows. The section headings count the combined result. The View menu's Filter row checks no choice while several lenses are held. Choosing a lens there selects it alone. Choosing Active keeps its held window. Choosing All clears the held lenses.

Unread and Needs input retain sessions after the reader reads or answers them. Retained sessions must still match the other query terms and any held Active or Running lens. Archived sessions and agent runs leave retention. Sessions with unknown agent-run state also leave retention. Query changes and panel reload clear retention. Under Active plus Unread, changing the Active window or removing Active drops sessions the reader has read. Group by Status uses the sessions' current state.

The [Active window](glossary.md#organization-and-state) sets how far back the Active lens reaches. The panel saves it as `railActiveWindow`, and Forget State restores 1 hour. The caret on the Active button opens the Active window menu. The caret draws no divider, and a hover on the caret leaves the count button unpainted. The menu lists each window with its session count and checks the window the button counts. When Quick filters hide Active or an unselected Active counts 0, no caret draws, and the reader types `active:` instead. While Quick filters show Active, the caret returns when the count rises above 0. A selected Active at 0 keeps its caret, and the menu lists every window with its count. No row is checked when a held Active lens reads a window outside the six, such as `active:4h`. Choosing a row calls `setActiveWindow` in `webview/rail.ts`, which saves the window and selects Active at it. An unselected Active is selected as a plain press selects it. A held Active lens moves to the window and keeps every other held lens. This applies even when the row is the saved window. Each row counts what the Active button counts after the reader chooses that row. Selecting Active writes `active:<window> -is:archived -is:agentrun`. An Active word the reader typed, such as `is:active` or `active:3h`, stays in the query and narrows the list beside the lens. `domain/rail-filters.ts` recognizes the Active lens at any valid window, including a typed window and `is:active`. The Active button label reads Active at every window. Its accessible name names the window, such as "Active in the last 6 hours". While the query holds the Active lens, the count and name read the query's window. Otherwise they read the saved Active window. A clock tick redraws the list when a card crosses the edge of any window the query or a saved view reads.

In the View menu, `Running`, `Active`, `Unread`, and `Needs input` under `Filter` each end in a pin. The pin adds or removes that lens's quick filter, its header button, without changing the query. Its hover reads `Add to quick filters` or `Remove from quick filters`. A held Enter changes the pin once. The exported page draws no pins. Defaults are Running, Active, and Needs input. Save the choice as `railQuickFilters`. Loading `railHeadLenses` adds Running. Removing a quick filter removes its button immediately, even when selected. Forget State restores defaults. A retained button keeps focus through clock and payload updates. A lens press keeps focus on its button while that button stays drawn and pressed. Otherwise focus moves to the first pressed button, the first available button, or the funnel, in that order.

The funnel's accessible name and hint identify filter and order. Edits differing from a saved snapshot select Custom. Save changes explicitly replaces the snapshot.

The extension owns the workspace saved-filter list. The panel saves only its selected ID, query, and sort. Host state saves exclude the list. Missing selected IDs fall back to All sessions. `migrateStoredRailLens` preserves stored query words while adding missing supported lens terms. It maps retired Needs you IDs to All sessions, drops retired Needs you lens fields, and converts Warm words under All sessions to Active. Stored built-in names gain an available `(saved)` suffix. Keep these migrations in `domain/rail-filters.ts`.

`railMenuLabelChips` in `view/session-query.ts` owns View menu label selection and folding. It draws twelve before expansion. Find text draws all matches without folding. Negated labels offer no chip because adding their positive term would empty the list.

## Saved views

`domain/views.ts` owns named queries that create sections. Views include their archive choice and optional order override. Status, cost, and cache-expiry terms update membership as facts change. Views never determine transcript parsing.

`railSections` in `view/rail.ts` owns section membership. Views match independently, so a session can appear in several views and Pinned. Archived inclusion also requires Show archived.

Save Group by as `railGroupBy`. `railGroups` in `view/rail.ts` owns group names, ordering, and repeated membership. Under Label, Agent, and Status, pinned sessions also appear in groups. Under Time and None they appear only in Pinned. Multiple labels repeat a session.

Filtering happens before sections claim sessions. Preserve matching section order, counts, sorting, and repeated copies. Effective queries hide empty sections and start matches open, including restored queries. Disclosure changes apply temporarily to that query. Query changes reset those folds. Payload and clock updates retain them. Clearing restores ordinary folds. Pinning opens temporary Pinned without changing its saved fold. Deleting a view removes both fold records. Search-only `find:` and `in:` words create no session list term.

Sections initially draw 200 rows. Pinned draws all. Draw through the current session, rounded up to the next multiple of 200 and capped at the available rows. Show more adds 200, or the remaining count on its last press. [Session list focus](panel-accessibility.md#session-list-focus) owns its accessible name and focus after expansion. Headings count drawn and undrawn cards. New queries start at 200, while returning queries retain expansion. Changing a view query resets its expansion. `RAIL_ROW_STEP` owns the bound.

`sortRailCards` in `view/rail.ts` owns ordering within sections. When the list first opens, Latest update uses an inactive session's last activity or its file write time when activity is unknown. Unpriced sessions sort last in both cost orders. Sort after membership. Views inherit or override the default. Heading tooltips and accessible names identify explicit overrides, including those equal to the default.

Empty views without an effective filter retain folded headings for editing and deletion. Fold keys use view IDs so renaming preserves them. `normalizeRailFolds` accepts time-bucket names and `railgroup:` keys.

Saving requires an effective term. Search-only queries offer no Save as view. `domain/views.ts` owns suggested names and validation. Select suggested text so typing replaces it. Enter saves. Escape cancels.

The extension owns views and preserves them when accepting panel state saves. Save, rename, and delete publish complete normalized lists to every panel. View changes participate in list-update comparison even when no card moves. Saved headings offer Edit View... and Delete View through right-click, keyboard context menus, and their three-dot button. Time buckets offer neither. Save and Cancel return focus to the live opening control after redraw.

## Read and status state

`domain/read.ts` owns stable turn keys, explicit read marks, and session watermarks. `turnread.ts` projects unread counts. Cards alone receive the unread state. Session headings draw no unread count.

A refresh uses the same clock and live child IDs to decide whether to render and to draw turn cards and session list status. If a listed child reaches its quiet limit during that refresh, the session list checks its children again with a later clock.

Status combines the newest parsed turn with active child state. Error, completion, and explicit interruption take precedence, in that order. A durable Claude process end stops every other unfinished turn. An unfinished nonlatest turn is stopped. Without an earlier outcome, an unfinished latest turn stops after more than one hour since a positive `endedAt`. Without an earlier outcome, a latest turn with nonpositive `endedAt` retains running status. Full parsing, metadata, and lifetime indexing must agree. The metadata read can lack an outcome, for example when it misses the opening prompt of the newest turn. The session row then uses the later of the lifetime and parsed outcomes. A tie keeps the lifetime outcome. The metadata read can also lag the file and hold an earlier turn. When the later of the lifetime and parsed outcomes starts a newer turn than the metadata outcome, the session row uses it in the same way. Open children that only an older lifetime record holds do not carry over. Process shutdown must not change activity recency. Running belongs to each session.

Needs input includes current permission requests, current questions, and unanswered recovered questions that this window owns. `AgentHost.waiting` supplies them through `setAsks` to `waitingSessions`. Waiting overrides running and remains in the stable active group. `NEEDS_INPUT` supplies the visible and accessible phrase. Request resolution and turn completion clear live requests. [Question recovery](question-recovery.md#question-recovery-contracts) owns recovered-question lifetime and async closure.

Running, Subagents, and Background use running styling. Their explanations say a new prompt is available for Subagents and Background. Needs input uses orange. Blue identifies unread alone. Unsent input uses the editor's modified-resource tone.

Marking a session read records its activity boundary. Later turns become unread. Marking a turn unread removes its explicit mark and lowers a covering session watermark to one millisecond before that turn. Explicit marks for other turns remain.

## Verification

Use `turnrail.test.ts` for projection and figures, `turnlabels.test.ts` for label ownership, and `turnread.test.ts` with `domain/read.test.ts` for attention state. Query grammar belongs to `domain/session-query.test.ts`.

Browser coverage lives in `rail.rows.browser.test.ts`, `rail.filter.browser.test.ts`, `rail.views.browser.test.ts`, and `rail.editors.browser.test.ts`. Use the subject's existing tests for identity, focus, responsive behavior, filters, views, and editors. `panel.webview.test.ts` covers host messages and page ownership. `panel.layout.test.ts` covers integrated layout.
