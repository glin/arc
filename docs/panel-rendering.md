# Panel rendering

Use this guide when changing retained rows, timeline publication, row transport, visibility, or session list loading. [Panel accessibility](panel-accessibility.md) owns keyboard and screen-reader behavior.

## Retained rendering contracts

### Rows, headings, and Activity

The startup shell has no saved-filter catalog. Preserve restored view folds until the host supplies saved filters and views.

`RetainedRailRow` in `webview/rail.ts` owns row reuse. Every draw still compares every mounted row. Less row construction alone establishes no CPU or latency improvement.

Metadata, membership, and label-editor changes update mounted headings without full timeline draws or card fingerprints. The session list owns the responsive boundary. Report filterability separately from payload-dependent visibility, including before payload adoption and heading construction. Boundary changes update heading Labels.

[Timeline navigation](panel-accessibility.md#timeline-navigation) owns heading keyboard stops and focus after control removal.

Held replacements preserve drawn figures until release, while native context and editor state remain current. History footers reuse nodes only while their complete control state matches. Prefetch observes the drawn footer, including during held replacements.

Headings subscribe to read changes and reconcile immediately, including marks received before mounting. Read-key eviction preserves saved disclosures. Cards subscribe before marking restored expanded cards read. Styling, tooltips, and native menu context then agree.

Single-card Activity publishes through the affected keyed mount, fingerprinting only that card. Each mount compares full-render content with its last published fingerprint. Body-availability changes update the mounted heading's card reference, bulk turn actions, menu entries, and accessibility.

Selection holds the newest card snapshot until release. Retrying held cards must permit publication to mounted, unheld cards. Replacement views supersede outgoing queued updates. Activity for the replacement waits and updates its matching card on release. Full timeline draws own structural and layout changes.

### Row deltas and recovery

`webview/row-deltas.ts` owns row encoding and reconstruction. [Performance diagnostics](performance.md#diagnostic-implementation) describes retained row comparisons and payload reuse. Other fields travel complete.

The host retains catalog rows, per-panel session rows, and session list payloads by selected session. A computation of every listed session removes departed row-cache entries. Each render and selection drops the payloads that no panel uses. Closing a panel releases its row projections and sender. Closing the last panel or disposing the provider clears the shared row caches. The host also indexes catalog sources by session and by file, child sources by parent, and session-row positions. These indexes hold references and positions proportional to their source collections. The next use replaces an index after its source array changes. The host also keeps the state that its last computation of every listed session read and the files and sessions whose facts changed since. The next computation of every listed session replaces that state. The host keeps an age-wording or cache-mark instant for each listed row, plus the instants of rows built again that have not passed. A computation of every listed session drops the instants that passed. Closing the last panel or disposing the provider releases the indexes and that state. The refresh clears its selection-scoped maps before it returns.

The host sends a `queryContext` message to each ready panel when its query context changes. The message includes discovery coverage, scope roots, and a SHA-256 revision. The revision includes the membership that discovery proves, catalog membership, unarchived pinned or labelled sessions, and the panel classification revision. A post names the identity list by its base when the panel's last recorded context uses the same set and scope. Otherwise it carries scoped catalog identities. Page readiness, a failed post for the current base, and `rowsGap` clear the host's record for that panel. The next publication sends the full list. The host publishes any changed context before each render, selection, session list, and loading post. Those posts carry no query context. The panel applies its held context to each later draw. When the context changes, the panel redraws only the session list and refreshes content search.

Delta headers identify their revision and base. Snapshots extend no revision and carry complete lists. Renders also identify the last `sessions` revision because session list messages omit `sessions`. One host counter prevents reused revisions.

`RowDeltaReceiver` rejects invalid bases and orders before dispatching complete lists. A row gap posts `rowsGap` once and preserves drawn rows. Further deltas fail until a snapshot. The panel also posts `rowsGap` once for each identity list it lacks. The host resets that panel's sender, publishes the full query context, and requests a row snapshot from its held catalog.

An empty delta advances its base and keeps the complete lists. The session list, the compact controls and the prompt box reuse their work while these lists and their other inputs stay the same. Clock steps redraw the list when time texts, cache states, filter matches, or header counts change, skipping header checks during saved view naming. A text selection in the list holds that draw.

Send snapshots on page readiness, gaps, failed or unready posts, and changes to local day, repository scope roots, or catalog folders. Repeated row IDs require snapshots for that message and the next. Unkeyed row lists or non-record `stats` post complete and force the next snapshot. Age wording changes resend affected rows.

Selection messages replace drawn rows without changing delta bases. The next render replaces all three drawn lists. The next session list message replaces drawn `rail` and `stats`.

### Visibility and catalog availability

Ready panels receive revisioned visibility, including initial visibility. `webview/retained-visibility.ts` owns paint and geometry checks. Hidden pages stay transparent until paint and a current observation agree on a positive rectangle that the visible area covers. Chromium snaps a webview frame's visible area to whole device pixels. At a fractional device pixel ratio, a fully shown page can report an intersection ratio below 1. Zoomed windows use such ratios. Coverage allows a shortfall of one device pixel per edge, plus 1/64 CSS pixel for layout rounding. Geometry changes invalidate prior observations and callbacks. Each generation uses a fresh observer. No larger minimum viewport applies. Without IntersectionObserver, paint alone releases the page.

Preserve the document, reading state, and original inline opacity. Restore eligible focus only while the document has focus and its active element remains the body or document root. Newer focus, pointer, click, or keyboard actions cancel restoration. Activity inside the focused control remembers it for the next host blur. Activity elsewhere clears it. Restore text-selection direction and input selection. Disposal disconnects observation and removes focus listeners and the inert viewport element.

Before workspace catalog publication, selection supplies only selected-session data and quick-filter counts remain unavailable. The first full render establishes catalog availability for subsequent updates. Forget State retains that availability because it retains the catalog.

## Session list loading contracts

### Completion and failures

The loading line shows discovery for the session list. The timeline shows loading for the selected session's newest turns. The line never shows read failures. Reading names, metadata, turn starts, or recovery data does not keep it visible. Neither do loading Project cost data or running agents.

The session list finishes loading when Arc publishes a catalog from a complete discovery reply for the current repository scope roots. An empty list also finishes when a complete walk of both agents' transcript folders finds no parent transcript under those roots. A listing from saved openings is no such walk, and neither is a walk with an unread folder or Claude opening. A rollout that Arc cannot read and an unread compressed rollout do not keep the list loading, and either can still add a row later. The follow-up pass for a complete reply never delays this. If Arc receives a reply without publishing a catalog, the reply can establish completion at the next publication for the same roots. To do so, the reply must cover every listed session. Unanswered sessions keep loading and trigger another discovery pass.

Reusing a catalog after incomplete discovery retains its prior completion. Scope changes clear completion, so returning roots require another complete reply. A row awaiting its name shows a short ID and can move when its name arrives.

Arc keeps the information it already has when a metadata, turn-start, enrichment, or recovery read fails. If a file has grown and Arc fails or refuses to read its turn starts, Arc drops the turn starts it kept from before the file grew. Arc still reads later sessions in the same pass. It logs `sessionReadFailed` once per file and read kind, until a read of that kind succeeds for that file or the workspace folders change. Arc logs nothing for canceled refresh reads.

Only a discovery or catalog refresh failure marks the work as failed. That failure hides the loading line for the current generation. If the first render has yet to arrive, the failure also clears the placeholder. All later statuses in that generation stay failed. Before the first completion, the next refresh generation can show loading again.

Render and progress messages share a refresh generation. Pending, complete and failed messages all carry New session availability. After the panel marks loading complete, newer complete or failed progress in that generation can still update it. Progress uses the generation string as its lifecycle epoch. Discovery checkpoints use independent epochs.

### Source counts

Pending renders and loading posts repeat the source count from the latest accepted discovery checkpoint. They use that count even when Arc throttles the checkpoint's progress post. The count carries across generations until a newer checkpoint replaces it. Arc ignores counts from other repository scope roots.

When the session list finishes loading or the workspace folders change, Arc clears the count in every panel. Loading the newest turns in one panel leaves the count unchanged.

The line reads `Finishing the session list… checking for dispatched sessions.` when a pending status reports a positive count with every known source checked. A pending status with a lower count shows the `Reading sessions…` counter again. A pending status without a count shows `Reading sessions…` alone.

### Holding the line hidden

When the session list first finishes loading, Arc keeps the line hidden for those repository scope roots across refresh generations. Arc starts the hold only when those roots exactly match the authoritative catalog's roots. Rendering a selection from an earlier scope's catalog cannot start the hold.

Held scopes publish no discovery progress. Pending render, selection, and loading posts retain their own state and carry `held`. The panel hides their line without treating them as complete. `completeRender` acknowledgement and startup history's `background-complete` still require a complete post. Live appends, new sessions, continuations, failures, and newest-turn reads continue without showing loading.

Changing workspace folders releases the hold. Adding a repository scope root outside the held scope also releases it, except for a new linked worktree that brings no new session. Removing roots preserves the hold, unless a new linked worktree still waits for its reply. When the list finishes loading in a smaller scope, Arc keeps the original held roots. If a removed root returns, the line still stays hidden.

A new linked worktree of an open repository keeps the line hidden while Arc knows no session that waits for an answer. The list of the previous roots must be complete and not empty. Every walk of the new roots, and the last walk before them, must list exactly the sessions and subagents that a settled discovery reply answered. Arc compares them after each walk, before each discovery request and before it publishes the list. After the first walk of the new roots, Arc also compares them when a compressed session joins the list without a walk. The next complete reply holds the line for the new roots.

Until that reply, the line shows again when a walk lists another set or cannot prove its set. It also shows again when a compressed session that no reply answered joins the list. An unread folder, an unread opening, a session ID with several transcripts and a listing from saved openings each prevent that proof. A failed discovery and any further scope change also release the hold until then. So does a refresh that ends without a listing from its last walk, or with no answer on its way. A release adds no post. The next post with a pending state shows the line. A failed state hides the line for its generation.

A new extension host starts without a hold. Other scope changes can add a root outside the held scope. Arc then keeps the line hidden only after it finishes loading a catalog listed under those roots. Before the first completion, each post keeps its own pending state.
