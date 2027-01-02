# Extension components

Paths are relative to `extension/src/`. [Architecture](architecture.md) owns package boundaries and routes changes to topic guides.

[`architecture.test.ts`](../extension/src/architecture.test.ts) checks the first column against recursive extension source components, excluding tests.

| File | Job | Imports `vscode`? |
| --- | --- | --- |
| `bundledtools.ts` | Package validation, admitted software roots, immutable release publication, configuration catalogs, completion, installed command activation and unused release collection | no |
| `bundledsetup.ts` | Source-build entry for the shared command and snapshot installer | no |
| `toolownership.ts` | Resolves tool paths, rejects redirected ancestors, and provides exclusive setup locks and errors that preserve uncertain ownership | no |
| `toolpath.ts` | Private terminal environment lifetime, PATH admission, current child CLI selection, and canonical session skill release selection | no |
| `sessionskills.ts` | Separate read-only checks for session skills and snapshot hooks, bounded settings and plugin reads, retained release identity, raw Codex skill validation, and the withheld-component record with its deferred diagnostics log writer | no |
| `claudeplugin.ts` | Consented Claude plugin detection, local source admission, bounded subprocess lifetime, scope and byte checks, and configuration ownership | no |
| `extension.ts` | Activation, local window channel lifetime, watcher registration, commands, editor integration, and the agent host | yes |
| `configwatch.ts` | Non-recursive applied-defaults configuration watches for queried folders and their ancestors, with directory checks and watch lifecycle | no |
| `identity.ts` | Re-exports product identifiers and owns measurement environment names, saved-state keys, and the multi-root spend workspace path | no |
| `projectsetups.ts` | Identifies setup projects from resolved paths, normalizes project entries, imports legacy pins once, and serializes pin and accepted-profile saves | no |
| `sessiondetails.ts` | Filters cards to the displayed session | no |
| `panelhost.ts` | Extension-host side of the panel webview, window state publication, per-host readiness, retained session list payloads, selection scopes over the last computation of every listed session, polls that stand in for an unchanged refresh of the held catalog, durable initial catalog demand, staged loading, discovery walk comparison with a full request age bound, accepted progressive reader state, startup counters and sparse history, reader metadata read intent, and reader-started parent ownership, and context-detail acceptance, plus host-owned initial-name persistence, lifecycle cancellation, CLI rename admission, and on-demand keepalive cache facts | yes |
| `timelinestate.ts` | Combines accepted tail, lifetime, and parsed outcomes, uses indexed child writes to skip old transcript reads and derive live child IDs, caches child work by file version, projects session-list status and counts, and exposes the card's carried-subagent count | no |
| `timelinecheck.ts` | Reads raw Claude work and close evidence independently, checks timeline consistency, and assembles read-only project sweeps through the shared timeline state and card projections | no |
| `progressiveworker.ts` | Typed worker requests, cancellation, the spare read that any other request ends, bounded pending-work, window read lifecycle and failure observations, discovery checkpoints and quantum deltas. Transport counters and message waits, revision and generation acceptance, and host-lifetime commit evidence reservations. The Git runner of the repository scope. Completed Codex dispatched-source parses survive worker replacement in a host cache capped at 200 entries and 32 MiB of serialized payload. | no |
| `selectedsource.ts` | Selected descendant transport and the Claude child relationship key that the host and the worker share | no |
| `progressiveworker-entry.ts` | Worker execution of metadata, one protected live metadata recovery, bounded provider relationship quanta, worker heap observations, and the post time of each message. Serialized discovery admission, recursive catalog closure, Codex dispatch discovery, and source-local dispatched figures with [spend band reuse](session-discovery.md#progress-and-limits). Full receipt scans for requested discovery epochs, the launch proofs of earlier reads and their saves, receipt store follows, and bounded scalar progress and backfill turns at internal receipt boundaries. Incremental readers, semantic page adapters with an optional target turn, and scoped subagent edit reads for file actions. Window read start signals with bounded lifecycle and overlap measurements, and the one decoded body that window and page requests of a compressed rollout read. Saves of the shared Codex opening records, with a copy of each window's rows and walk. Git worktree lists of the repository scope | no |
| `tones.ts` | Measures text contrast against backgrounds and color differences between status tones in panel.css | no |
| `webview/panel.css` | Panel styles served into the webview | not TypeScript |
| `webview/panel.ts` | Typed page-lifetime owner composition, cross-owner coordination, exhaustive host-message dispatch, and production message boundary | no |
| `webview/selection-paint.ts` | Selection timing in the panel: the receipt and settled paint stamps of the selected session's render, one reply to the host per selection, and the abandonment reasons | no |
| `webview/payload-contracts.ts` | Complete browser-safe card and session list-row contracts shared by protocol parsing and renderers | no |
| `webview/card.ts` | Preact turn-card renderer, card-local disclosures and Activity filters, the colored pieces of an opened command, actions, clock updates, and read and comment subscriptions | no |
| `webview/card-rows.ts` | Shared Preact file, child-session, and commit rows for card sections and chip popovers, with scoped records and repository and branch grouping | no |
| `webview/choice-picker.ts` | Shared select-only combobox with tentative selection, non-tabbable options, keyboard navigation, and owned popup dismissal | no |
| `webview/chrome.ts` | Preact renderer for the compact controls and the New session menu, with its setup list, custom fields and field pin, composing the compact Project cost face | no |
| `webview/clock.ts` | The panel's one-second tick, subscriptions, and in-place age and duration updates outside the session list | no |
| `webview/model-menu-picks.ts` | Presses in the Model menu that the host has not answered, and the menus as those presses leave them | no |
| `webview/model-picker.ts` | The Model control and its menu of models, efforts, and speeds, with the fold of older models, placement, and focus | no |
| `webview/composer-controls.ts` | Preact owner for usage, Prompt box picker controls, permissions, MCP menus, context-detail demand, the Remote Control item with its measured glyph-only state and link popover, and their page-lifetime popover state | no |
| `webview/composer-presentation.ts` | Typed owner for Prompt box body mounts, slots, next-turn presentation, shared-clock updates, footer measurement, box floor, session list-relative placement, and transient divider gesture hysteresis | no |
| `webview/composer.ts` | Preact Prompt box owner for the stable shell, live prompt text field, native-menu selection highlight, inline skill and Claude-command detail controls, host-activation focus recovery, drafts, submitted-prompt recall, editing history, completion, the page-level send chord, and later-owner slots | no |
| `webview/attachments.ts` | Preact owner for Prompt box attachment chips, browser file reads, staging tokens, paste and drop handling including editor URI drags posted to the host, attachment and submission-refusal notices, and both removable Prompt box chips and non-removable transient-card chips | no |
| `webview/dom.ts` | Authoritative browser DOM lookups, shared editable-target checks, float placement, accessibility wiring, and selected DOM conversion to Markdown | no |
| `webview/hints.ts` | Page-lifetime delayed and keyboard hint service, body tooltip placement, the prose form of session name, file path and web address hints, the icon column of a link hint, the drawn body an anchor names with `data-hint-body`, its accessible description, its placement beside a region and its redraw port, and hint cleanup when anchors leave | no |
| `webview/history-control.ts` | Typed owner for empty and archived timeline presentation, semantic footer reuse, older-history requests and what asked for each one, and viewport prefetch | no |
| `webview/host.ts` | Private VS Code API closure, host posting, and browser state ports | no |
| `webview/layout-dialog.ts` | Page-lifetime Settings dialog with the Timeline layout and idle compaction settings, its wording, gear anchoring, focus handling, and host setting requests | no |
| `webview/radio-popover.ts` | Keyboard, Tab stops, and focus through a redraw for a popover of radio groups | no |
| `webview/inline-text.ts` | Wrapper-free literal spaces between explicitly supplied textual siblings | no |
| `webview/bootstrap.ts` | Sole browser bootstrap, owner of global startup side effects, and sender of browser readiness after owners mount | no |
| `webview/development-state.ts` | Development reload choice, browser-state preference, and render-driven scroll restoration | no |
| `webview/development.ts` | Vite browser entry that patches CSS and reloads one panel lifetime for component updates | no |
| `webview/main.ts` | Packaged browser entry | no |
| `webview/icons.ts` | The panel's chevrons, the shared fold mark, the Stop icon, the grip, the globe, the bookmark marks, the close mark, and the status marks with the running dot | no |
| `webview/link-icons.ts` | Page-lifetime file icon requests for link hints, with the host's answers kept by path until the theme changes | no |
| `webview/native-menu.ts` | Shared three-dot artwork, and native context-menu dispatch for session, turn, and saved-view headings, and Shift+F10 on a Mac for session list cards and turn headings | no |
| `webview/navigation.ts` | Timeline-scoped roving key and focus listeners, shared supplementary movement decisions, membership of the timeline walk, mouse history navigation, and back-to-top behavior | no |
| `webview/page-style.ts` | Page-lifetime owner for dynamic icon-font rules | no |
| `webview/comments.ts` | Page-lifetime comment state, selection and editor surfaces with their placement, movement, and width, annotations, popovers, native turn-menu contexts, and comment interaction deferral | no |
| `webview/bookmarks.ts` | State of each card's bookmark button, the bookmark figure of the session heading with its list, headline updates, the row that the pointer or the focus reached last, and the words and the draw deadline of a jump that a row started | no |
| `webview/turnjump.ts` | The one running jump of the page to a turn: its request to the host, its stop, the acts of the reader that end a jump from a link or a draft, the match of the drawn card, and the landing. The report of the turn link under the pointer or the focus | no |
| `webview/projectspend.ts` | Preact renderer and page-lifetime state owner for both Project cost faces, its dialog focus and dismissal, measured placement, selection deferral, indexing status timing, and update age | no |
| `webview/queue-live.ts` | Preact owner for queued submissions and live cards, including keyed ordering, queue and live disclosures, scoped actions, and selected-live draw debt | no |
| `webview/requests.ts` | Preact owner for agent requests, request-local answers and disclosure state, announcements, focus continuation, and nested scroll identity | no |
| `webview/read-state.ts` | Page-lifetime read keys, session watermarks, subscriptions, bulk read notifications and saves, and host state updates | no |
| `webview/stat-detail.ts` | Page-lifetime chip popovers, nested instances, pinning, keyboard access, shared notes disclosure state, and selection-deferred updates | no |
| `webview/stat-chip.ts` | Browser-safe interactive card and session chips, static session list and subagent-row figures with the popover a figure's record opens, the figure line `RailStats` that a session list row and its hover box both draw, and diff-pair rendering | no |
| `webview/summary.ts` | Shared Markdown actions with effect cleanup, the path hint of a file link and the address hint of a web link, plus mounted response disclosure identity, open state, and focus restoration | no |
| `webview/search.ts` | Preact owner for the pending content-search query, the reply it accepts, and the results list with its scoped wording | no |
| `webview/session-state.ts` | Saved open, selected, archived, pinned, read, session list, and comment state assembly plus native session-menu context | no |
| `webview/rail-hover.ts` | Measures the lines a session list row cuts and builds the row's hover box. Uses `railHoverBox` in `view/rail.ts` for its contents, and `webview/rail-lines.ts` and `RailStats` to draw them | no |
| `webview/rail-lines.ts` | The state line, the cache bolt and the labels that a session list row and its hover box both draw | no |
| `webview/rail.ts` | Page-lifetime Preact session list, group headings, navigation and focus recovery, hover boxes, queries, View menu, naming editors, folds, selection deferral, and width resizing | no |
| `webview/session-rename.ts` | Session rename editor form, and the rule that lets only the answer to the waiting request change it | no |
| `webview/text-field.ts` | Shared single-line text box with a clear button | no |
| `webview/protocol.ts` | The message contract both sides read: one union and one parser for each direction, and a dispatcher that names every message | no |
| `webview/panel-usage-metrics.ts` | The page's share of panel usage metrics: consumed key chords, View menu choices, committed queries, the origin of each session request, card toggles and the age of an opened turn, popover openings and which of them were held, focus eligibility and activity age, the immediate posts of state changes, and the throttled post to the host | no |
| `webview/row-deltas.ts` | Session row deltas in render and session list messages: exact JSON text comparisons, immutable row text reuse and order edits for each panel on the host, held rows and revision checks in the panel | no |
| `webview/retained-visibility.ts` | Retained-page opacity, revision and observation generations, viewport observation, resize invalidation, paint-boundary release, and retained focus | no |
| `pagehealth.ts` | Decides when the page of the Arc tab is lost from its missing health answers, limits replacements, and keeps the page heap samples and the latest lost pages | no |
| `orphantab.ts` | Selects a visible Arc tab without a panel and decides when it is eligible for replacement | no |
| `panelvisibility.ts` | Per-panel visibility revisions and lifetime cleanup | no |
| `panelusage.ts` | Panel usage metrics: the counts, the message types it skips, one daily file for each window, repeated query checks across tabs, the query limit, the count key limit, focused time intervals and starting settings, setting changes and their values, prompt box choices, throttled writes, the retry of a failed write, and day-folder expiry | no |
| `webview/state.ts` | Saved panel state shape, submitted-prompt identity and ordering, reconciliation, synchronous browser protection, local reset saves, and writes to the host memento | no |
| `webview/timeline-renderer.ts` | Preact session sections and headings, bulk turn disclosure, heading actions and metadata, keyed cards, Activity publication, the reading position of each session, selection deferral, and focus recovery | no |
| `webview/tsconfig.json` | Browser TypeScript project with browser platform libraries | not TypeScript |
| `panelbundle.ts` | Builds the compact browser program and stylesheet for the host build and page fixture | no |
| `paneldevelopment.ts` | Validates the loopback development origin and component updates, then builds production or development panel HTML and CSP | no |
| `paneltext.ts` | Replaces named panel tokens with values prepared by tested modules | no |
| `payload.ts` | Shapes the render, selection, and session list messages, retains row projections against per-session inputs, keeps the clock of row wording and cache-mark instants, and weighs messages by field, session list row, and repeated long string | no |
| `codehighlight.ts` | Fence names, tokenizer setup, token color classes, diff line classes, fence, message, command, and turn limits, the colored pieces of Activity commands, and the highlighted fence and command caches. It is the only importer of `@pierre/highlights` | no |
| `richtext.ts` | Safe block and noninteractive inline Markdown, named response session anchors, literal file citations, validated disclosure structure, host-only content references, local picture rules, fallback text, and the stored HTML of turn messages and compaction summaries | no |
| `uris.ts` | Read-only URI schemes used by diff editors | yes |
| `externalopen.ts` | Binary-document eligibility for external opening, executable and text exclusions, and bounded regular-file sampling | no |
| `config.ts` | Reads and writes extension settings through `vscode` | yes |
| `store.ts` | Snapshot manifests, current-file comparison, expiry, lazy cache partition ownership, and conservative folderless retention | no |
| `agentpaths.ts` | Resolves the Claude Code and Codex homes from their process environment and home-directory fallbacks | no |
| `claudeskillpath.ts` | Finds a Claude skill's `SKILL.md` in the session's project skills folder, then the reader's Claude skills folder | no |
| `transcript.ts` | Shared transcript byte windows, Claude records, consumed-prefix evidence and read accounting, resumable parent-owned relationship reduction, subagent sidecar parsing by file stamp, shell receipt validation, local link candidates for opening and copying paths, the tool-result kinds each Claude request read, the heredoc and here-string regions of a command, and local video classification | no |
| `filerevision.ts` | Converts filesystem stats into file revisions, preserves bigint physical identities, and validates identity values | no |
| `readmeter.ts` | Counts the bytes and distinct files that synchronous transcript reads return while one measurement window is open | no |
| `codex.ts` | Watches exact accepted-session metadata independently of panel visibility, reads Codex rollouts into shared values, indexes descendant ownership by semantic catalog revision for turn cost and revision keys, scans shell launches with a resumable cursor, reads dispatched figures with native descendants through resumable source quanta and one retained aggregate fold, keeps retained-context estimates separate from billed usage, and marks each usage event with the kinds of the tool results it read and any wait return among them | no |
| `compressedstore.ts` | Owns the stores of compressed rollout facts: the lease with renewal, the epoch, segments, compaction, recovery, the merge ranking, and adoption of a twin from its plain facts. Owns the lookup that finds a ledger record's session id among the Codex openings. The lookup leaves a record's directory unresolved when the file name rules out a match. Only the worker writes the stores. Owns the display form of an entry. Every worker post of entries carries that form, and the host keeps it. The display form omits hourly timestamp counts and replaces the reducer state with the values that display readers read. They are whether `pendingOwnership` holds a key, whether a `pendingRequests` array holds an event, `agentPath` and `openingSessionId`. The store files keep the full entries. | no |
| `compressedbackfill.ts` | Decodes each compressed rollout without a current entry in the worker, in bounded slices, derives its title entry, opening and spend record, and publishes them to the stores and the host. Runs the worker's discovery requests one at a time. After the first complete reply, makes a request wait for one slice when the backfill is parked between slices or decodes a slice and no reader waits. | no |
| `compressedproofs.ts` | Checks in the worker whether the first decoded bytes of a compressed Codex child match the launch record of its dispatch, and saves each answer in a proof record. It runs only while the worker is idle after a complete discovery reply, and it changes no reply and no link. | no |
| `compressedrollouts.ts` | Recognizes compressed Codex rollout names, counts zstd frames, and reads compressed openings. It decodes from a file it opens or a descriptor the CLI supplies. Its byte source gives history readers the revision, ranges, opening record, and tail | no |
| `outputrate.ts` | Per-turn output rate measurements and qualified model identity, and native Codex response boundaries with blocking local tool outputs | no |
| `claudecontext.ts` | The last Claude context reply of each session, saved in one bounded file per session, Claude context reads with at most one request open for a session, and the reading that waits from a turn's end for Claude's idle report | no |
| `codexcontext.ts` | Bounded revisioned retained-context reads, text attribution, request reconciliation, and unsupported-history refusal for Codex | no |
| `subagentcontext.ts` | Byte-based token estimates, four bytes a token shared with the Codex Context detail and a Claude-only subagent rate, and the running estimate of text that subagents returned into a session's context, with its per-subagent lines, compaction clearing, and partial marker | no |
| `gitcommits.ts` | Reads a turn's commits and fast-forward landings, their repositories, and each landing's merged branch. A completed candidate lookup compares the printed subjects of a row with the subject Git holds, and corrects or removes the row | no |
| `commitrepositories.ts` | Retains verified commit occurrences, validates their original sources and physical repositories, and supplies repository identity after worktree removal | no |
| `sessioncoverage.ts` | Binds physical enumeration and admitted membership evidence to scope and revision, and decides source presence | no |
| `repositoryscope.ts` | Refreshes discovery roots, resolves open folders to their physical paths, refreshes registered checkout identities, classifies starting worktrees, and checks explicit launch folder destinations. It also tells whether a scope change only adds linked worktrees | no |
| `sessionscope.ts` | Decides which working directories belong to a window's scope roots, and keeps each answer while the roots stand | no |
| `outsidespend.ts` | Holds the sessions with saved spend that belong to another repository inside the window's folders, and leaves their records out of Project cost | no |
| `parserstate.ts` | Clones resumable parser state without losing hidden associations, counts live retained payload, captures and restores hidden activity fields for checkpoints and worker transport, and supplies shared scan budgets | no |
| `history.ts` | Exact-revision history cursors, semantic pages, the search for a target turn by its start time and the page that ends with it, transactional forward checkpoints, and opt-in metadata recovery slices with live source reduction and resumable payload accounting | no |
| `exportlimits.ts` | Admission limits and typed failures for explicit saved-session captures | no |
| `exportdata.ts` | Workspace-independent source identities, reachable session relationships, complete semantic pages, provider-owned saved names, allowlisted numeric facts, and graph revision checks | no |
| `exportsite.ts` | Bounded card, full-text and numeric projection through production builders, linked compaction placement across adjacent semantic pages, inert Markdown and relative script assets | no |
| `sessionexport.ts` | Saved-source admission, native export sequence through injected ports, packaged asset projection and completion outcomes | no |
| `exportassets.ts` | Reads packaged static viewer assets from the installed extension directory | no |
| `exportwriter.ts` | Generated assets, page spools, exclusive directory publication, cancellation, and ownership-checked cleanup | no |
| `oversizedrecord.ts` | Incremental byte reducer that cuts the bulky strings and compaction history of one oversized record while metadata recovery reads it | no |
| `claudehistory.ts` | Claude semantic-page, target-turn and forward-checkpoint adapter, with resumable revisioned model-attachment recovery | no |
| `codexrejection.ts` | Reads the commands that Codex rejected before they ran from the output of the script that asked for them | no |
| `codexhistory.ts` | Codex semantic-page, target-turn and forward-checkpoint adapter, the search for the service tier before a window or page, bounded display-model recovery, and bounded raw parent/child commit ownership coverage | no |
| `historypages.ts` | Per-session older-history pages, finished turns and compactions displaced from an accepted window of a session that a panel shows, the retention budget, the far page of a bookmark jump, its gap and the pages before it, and the older-turns controls | no |
| `turnview.ts` | Saved panel state, the turn budget across parsed sessions, list selection, empty states, and re-exports | no |
| `turncard.ts` | Reduces a turn to the card the panel draws, places each compaction below the turn that holds or follows from it, merges each child's recorded files and commits into the card's own rows with the child's session, names each commit's repository and branch, and re-exports shared card-menu projections, turn status rules, and delegated prompt text | no |
| `turncomments.ts` | Normalizes, stores, and emits comments, then re-exports shared comment rules | no |
| `turnbookmarks.ts` | Normalizes the saved bookmarks and applies one change | no |
| `bookmarkreadahead.ts` | The pointed row of a bookmark list or the pointed turn link, the read of its turn before the press, the request that follows the place of a turn in a session without a window, the page that a jump takes from it, and the check that an early answer holds for the loaded turns | no |
| `turnlink.ts` | Makes the Markdown link to a turn with its label, for Copy Turn Link and the command line | no |
| `turnread.ts` | Owns unread counts, completed identity mapping admission, the fingerprint of a retained byte range, and current records for each session, then re-exports shared read rules | no |
| `turnrail.ts` | Host session rows and ordering, the session that started each dispatched or subagent row, and re-exports of shared session list projections | no |
| `turnsearch.ts` | Host turn-content search and snippets using full scoped catalog identity resolution and re-exports shared session-query rules and projections | no |
| `turnformat.ts` | Formats host-only time, duration, size, tokens, and model names, with display names from the CLIs' model lists first, and re-exports shared relative-time rules | no |
| `turnlabels.ts` | Session-label storage, membership, counts, abandoned-draft cleanup, and editor rows and re-exports shared label rules | no |
| `turnplaces.ts` | Tracks visited sessions for Back and Forward navigation | no |
| `turnfixtures.ts` | Shared test fixtures. Shipped code must not import it | no |
| `budgetworkspace.ts` | Seeded generator of the count budget test workspace, Claude turns with request records, and compressed Codex rollouts with request usage and seeded facts. Shipped code must not import it | no |
| `panelfixture.ts` | The real page and a full render payload for browser tests and the screenshot script | no |
| `temproot.ts` | Scratch directories beneath a suite root, plus private socket directories with explicit ownership and local cleanup. Shipped code must not import it | no |
| `patchview.ts` | Builds both diff sides from recorded edits, and composes several contributors' edits only in a proven order | no |
| `icontheme.ts` | Resolves the active file-icon theme and its font or image resources | no |
| `pricing.ts` | Shared model and provider resolution, recorded route classes, retained request-band quotes, promotion metadata, fallback windows, required sourced cache policies, and cost estimates | no |
| `clauderepeated.ts` | Recognizes Claude repeated records, and owns the per-file repeated-record map that the project cost index saves and publishes to windowed readers | no |
| `claudeprintoptions.ts` | Reads the literal name, model, and effort that a `claude -p` command Codex ran gives its run | no |
| `projectspend.ts` | Incremental transcript usage index, linked-result deduplication, lifetime session costs and turn counts, what each dispatched session adds to the turn cards of the sessions above it, ordered cache-expiry and compaction derivation, the history-limit offer decision, project-cost windows, retention, complete display record selection, display values, and the ledger text and its queue of saves | no |
| `sessioncost.ts` | Resolves transcript sources and descendants. Shares report assembly between synchronous callers and cooperative CLI reads. Report assembly filters and summarizes one child's history at a time. CLI discovery and transcript scans yield and accept cancellation. When a receipt touches the selected tree, both reads parse the transcripts of related sessions in full. A cooperative read parses any other transcript only when it can hold a second claim, and a synchronous read parses every other transcript. Recognizes native records during usage scans. Reconciles recorded Codex usage and reports windowed cost, model subtotals, failures, tool attribution, and cache-expiry evidence. Direct source reads skip catalogs and descendants. | no |
| `costclaims.ts` | Searches the bytes of a transcript for the sessions that it can claim, reads several transcripts at a time under cancellation, and stores the possible claims and the sessions of each launch by file revision for later `arc cost` reports | no |
| `cacheexpirysummary.ts` | Combines independently classified cache-expiry source summaries for the index and CLI | no |
| `childcacheexpiry.ts` | Attributes native child return clocks across a card batch, preserving recorded history and reusing source-revision prices | no |
| `sessionfilter.ts` | Ordered panel filter assignments and confirmed resets, operation deadlines, cancellation, and persistence ordering | no |
| `sessionrequests.ts` | Per-activation window identity, private registry publication, authenticated bounded JSON-lines requests, live window discovery, observed access diagnostics, target selection, query, rename, unread response, and Remote Control capabilities, performance capture admission, connection cancellation, and channel cleanup | no |
| `sessionreads.ts` | Paged programmatic session listings with signed cursors, independent transcript and live question reads, bounded exact source identity mappings, exact source stamps that a walk compares, and endpoint counts for a refused saved link set | no |
| `sessionwrites.ts` | Session-write schema with scoped launch folders and read-only options, activation-bound request retention, archive refusal decisions, guarded message and named question delivery, guarded session opening, the Remote Control toggle flow for channel requests, follow-up ownership, admission, and panel wiring | no |
| `dispatchreceipts.ts` | Launch-private receipts, immutable report events, authoritative file identity checks, and read-only receipt relationship scans and root listings. The proof that settles an unchanged launch by its file stats, and the file of saved proofs. The receipt root directory revision that a settled discovery holds for later walks, shared verification checkpoints, and bounded cache pruning. Retained claims, durable consumption dispositions, standalone capture checkpoints, and log alias publication | no |
| `repositorykey.ts` | Reads `.git` markers, resolves the repository key root and the comparison forms of a working folder, and decides whether a launch relates to a window's repository scope | no |
| `hostedpanel.ts` | Publication of the hosted agent children of a window to its panel, and the stop of each busy child that closes with the window | no |
| `dispatchhost.ts` | Exact hosted submission observation, native ending and saved-response agreement, and finite lifecycle waits | no |
| `terminalownership.ts` | Bounded process ancestry, current terminal membership comparison, and independent process identity checks | no |
| `windowpipe.ts` | Runs the Windows pipe bridge for the host's lifetime, resolves the shared native executable, checks the connected server's identity, and limits stdio | no |
| `windowpipe-source.ts` | Native Windows pipe access rules, overlapped transport source, and separate read-only ancestry query | no |
| `claudecoststate.ts` | Captures cumulative Claude accounting snapshots, reconciles native child usage under bounded background budgets, and allocates supplemental lifetime and Project cost | no |
| `claudecostqueue.ts` | Queues eligible Claude cost-state owners by dependency count and advances one reconciliation slice | no |
| `projectspendstate.ts` | Runtime validation for persisted project-spend records and resumable parser checkpoints | no |
| `derivedcache.ts` | Validates and atomically stores session metadata, complete relationship facts, settled spend sources, and pending discovery checkpoints, admits saved spend sources against the walk, and holds metadata figures until their facts change | no |
| `codexopenings.ts` | Versions, validates, and merges the machine's stored Codex opening records under a lock. Its writer sends each window's changed rows to the worker that saves them, one save at a time. At shutdown, after the running save, it makes one more save attempt when the rows changed since the last save, and one more after a `resync` answer. A busy lock, a failed save or the panel host's shutdown bound ends the attempt without a save, and the next start reads those rows again | no |
| `sessionnames.ts` | Holds the one name each Claude session draws on every surface, ranks its sources, and releases withdrawn command names | no |
| `sessionrename.ts` | Owns durable initial-name transitions and readiness-driven recovery, cleans a session name before either agent renames it, confirms a Claude rename from its saved title file, and builds the rename editor's opening message and the answer every rename request gets | no |
| `atomicfile.ts` | Replaces a stored file through a named temporary, in one synchronous call or in slices that leave the thread between them, and sweeps the temporaries an abandoned writer left | no |
| `scheduler.ts` | Bounded trailing scheduling, aggregation of pending watcher events and of the transcripts a live-activity fallback names, the targeted or broad wake decision, the poll's directory check, and which live child events refresh and name files | no |
| `performancediagnostics.ts` | Builds redacted performance snapshots, chooses the capture file, applies message budgets, and tracks monotonic counters for the host and panel | no |
| `railpublication-measure.ts` | Session list publication measurement over a generated list: input gate passes, snapshot, delta and query context posts with their bytes, the context posts of one coverage flip, bytes by field, rows carried, and bytes per simulated minute | no |
| `diagnosticslog.ts` | Per-host JSON-line diagnostics, startup thresholds, asynchronous startup history, and bounded durable host health, lifecycle and action evidence independent of detailed logging | no |
| `sessionloadingline.ts` | Decides what the session-list loading line publishes, holds it hidden for the scope roots that completed the list, and writes each change of the line to the diagnostics log under fixed line budgets. It also keeps the line hidden for new linked worktrees without a new session | no |
| `agentspend.ts` | Reads and caches child-transcript usage and direct-source measurements with measured model identity, shares aggregate refresh bands, defines the verified child-session target lookup boundary, and holds the rule that places a child request in one turn | no |
| `childartifacts.ts` | Reduces a child's recorded files and commits to one record per file, with its line counts, and to distinct commit ids, with completeness and the child revision. Counts the child's tool calls and failed calls by tool name, keeps when its turns started and ended, and counts its turns where it ran more than one. Merges repeated headers of one commit, and adds recovered commits to a child's figure and removes rejected ones | no |
| `settings.ts` | Setting names, defaults, and compatibility aliases | no |
| `activitydetail.ts` | Shared activity subject policies, safe tool-input presentation, and the shell name that selects the grammar for a command tool's row | no |
| `claudedenials.ts` | Reads the calls that a Claude result lists as blocked and the recorded reason of one from its transcript record, decides which transcript records count as blocked, bounds both for a dispatch event, and words the lines of an Activity row | no |
| `agentwire.ts` | Shared asks, answers, events, settings, and turn outcomes | no |
| `commandcatalog.ts` | Scopes ordinary catalogs and bounded recovery, excludes restricted catalog sources, retains child-specific supplied commands, rejects superseded reads, and skips unchanged Prompt box payloads | no |
| `promptassets.ts` | Prompt asset limits, descriptor normalization, media-type decisions including the plain-text check for unlisted extensions, staging paths, integrity validation, and staged-copy lifecycle | no |
| `droppeduris.ts` | Drag type reading, `file:` URI to path conversion, path text in the path-completion format, image routing, and the `Add to Arc` argument shape | no |
| `domain/context-detail.ts` | Separate native Claude and local Codex context normalization, provider-specific unavailable reason validation, bounded category and optional Claude message partition checks, Claude capacity from a model window larger than the reported one, the auto-compact limit of each agent, the last-known mark of a saved Claude reply, category shares, aggregate-compatible demand reuse, and stale-demand release | no |
| `domain/claude-context-check.ts` | The release check on a Claude Code context reply, run on stored replies by the default suite and on a fresh reply by `npm --prefix extension run check:claude-context`: missing message parts, new attachment kinds and message keys, the stored-reply scrub, and removal of the empty project folder its capture creates | no |
| `contextframe.ts` | Claude context envelope identification and transport budgets | no |
| `webview/export-host.ts` | Local host for captured pages, bounded decoding, navigation and read-only capabilities | no |
| `webview/static-menu.ts` | Static editor-menu stand-in shared by the demo and captured pages | no |
| `webview/static-page.css` | Shared static-page header and theme picker styles | no |
| `webview/static-shell.css` | Viewport placement shared by the web demo and the exported page, and the look of the web demo's decorative editor frame | no |
| `webview/static-menu.css` | Shared static editor-menu styles | no |
| `view/static-shell.ts` | The web demo's decorative editor frame markup | no |
| `view/static-page.ts` | Shared static-page body, header and session-list width | no |
| `webview/export-model.ts` | Static viewer contracts and exhaustive capability policy | no |
| `view/static-themes.ts` | Dark Modern, Light Modern and One Dark Pro Darker colors shared by static pages, browser fixtures and panel mockups | no |
| `webview/context-detail.ts` | The `Context` head and main bar, which `webview/stat-detail.ts` also draws for a context chip, the auto-compact mark that only the prompt box meter adds, semantic context categories with short bars, optional Messages disclosure, mismatch table, last known figures, Compact now button, and Compact when idle button. `webview/stat-detail.ts` retains disclosure state through refreshes and places the popover after disclosure toggles | no |
| `claudewriters.ts` | Bounded Claude process listing and matching interactive writers for guarded session opening and idle compaction | no |
| `claudewire.ts` | Claude stream-json and control-channel adapter, including the per-child Remote Control state and the context windows that result frames give, and the addition of the model's context window to context replies | no |
| `compactrequest.ts` | Digest-bound self-compaction request and cancel commands, native operation bindings, separate continuation observations, durable admission ports, exact-child guarded delivery, and native completion evidence | no |
| `compactstore.ts` | Workspace continuation receipts, exclusive immutable recovery leases, bounded storage, pure status reads, and ended-owner evidence | no |
| `codexwire.ts` | Codex app-server JSON-RPC adapter, the per-child Remote Control state with its pairing check, explicit service-tier capability and acceptance checks, ordered cancellable prompt preparation, child-local skill discovery authority for native prompt attachments, and the parser of the model list Codex saves as `models_cache.json` | no |
| `codexservice.ts` | Check of the Codex background service, the WebSocket client over its proxy, and the record of each service whose Remote Control Arc turned off | no |
| `codexcompactiontrace.ts` | Trace IDs that mark the native turn of a reader-started or idle Codex compaction | no |
| `claudecompactionmark.ts` | Message UUIDs that mark the `/compact` command record of an idle Claude compaction | no |
| `codexreply.ts` | Codex async-question ids and the reply envelope that answers them | no |
| `questionrecovery.ts` | Durable captured questions, exclusive origin leases, local dispositions, admission, per-question attempt settlement, and contextual answer construction | no |
| `questionrecords.ts` | Bounded exact-source reconciliation for captured question identities, with independent read cursors | no |
| `stoppedturns.ts` | Shared stop records for busy agent children that Arc closed, with one file per stop token, exit confirmation in a second file, the transcript check of each record, and retention cleanup | no |
| `launchpolicystore.ts` | Shared authoritative session restrictions, bounded per-session reads, atomic policy writes, and exclusive durable clear admission | no |
| `keepalive.ts` | Keepalive loops for hosted sessions: cache fact pricing, the tick schedule, the spending limit, stop reasons, the window ports that admit and deliver a tick, and the reader input chain that ends a loop | no |
| `idlecompact.ts` | The Compact when idle timer for both agents: the minimum context, the due time, what arms, cancels and blocks an attempt, the reason that it reports for a dropped attempt, the answers to `arc compact idle`, and the window ports that compact through the child that ran the turn | no |
| `apierrorresume.ts` | Claude API error classification, transcript tail reads, bounded resume plans with backoff, and the in-memory check that resumes the same session | no |
| `launchpolicy.ts` | Immutable read-only launch policy, exact MCP read tools, Claude tool and git restrictions, model permission-mode eligibility, and standalone model aliases. Codex launch checks read the top-level `model_provider` and `model_catalog_json` in `CODEX_HOME/config.toml` or `~/.codex/config.toml`. The provider also selects the model name form. The effort check of `arc run codex` reads both keys to decide whether the saved model list applies | no |
| `climodels.ts` | The CLI file identity of a launch, and the model reads that bind each agent's model list to that file | no |
| `agenthost.ts` | Child ownership, ephemeral service-tier launch checks, packaged CLI environment and window targeting, launch environment, immutable read-only permissions and Claude attribution selection, line framing, lifecycle, durable question capture and restoration, named-answer admission and persistence, accepted-turn identity, control-read scheduling, explicit usage attempt ownership, session state after model changes, the Remote Control hold on idle retirement, the order of Codex Remote Control toggles with the move between sessions and the give-back to the background service, and the `models_cache.json` reader that parses the file again only after its modification time changes | no |
| `composerview.ts` | Prompt box, agent-request, and new-session view data, bounded question Markdown reuse, wording, settings, queue behavior, answers, prompt assembly, completion rows, and the walk back through earlier prompts | no |
| `domain/ask-answer.ts` | Browser-safe completion and answer assembly rules for agent questions | no |
| `domain/claude-skills.ts` | Browser-safe Claude skill-highlight decision, the per-working-directory skill-list cache reducer, and the safe-folder-name check the host skill-path lookup runs first | no |
| `domain/tool-kinds.ts` | Browser-safe tool-result kinds that `arc cost --by-tool` and the cost popover's Tools tab share, and the even split of a request's cost between the results it read | no |
| `domain/commit-sha.ts` | Browser-safe commit identity: two recorded shas name one commit when either is the prefix of the other, and the lower-case hex pattern that tells a commit hash from a ref name | no |
| `domain/code-classes.ts` | Browser-safe ordered list of code color classes and the shell names of command rows | no |
| `domain/keys.ts` | Browser-safe platform rules for modifiers, Mac caret and menu keys, and Mac key words | no |
| `domain/composer-editing.ts` | Browser-safe prompt-history key decisions, the platform send chord, completion token parsing, command matching, and Remote Control command recognition | no |
| `pathcompletion.ts` | Host-safe immediate directory resolution, filtering, ordering, and completion bounds | no |
| `domain/labels.ts` | Browser-safe label identity, name ceiling, typed-name warning, label-count wording rules, and the choice of the row Tab applies | no |
| `domain/model-identity.ts` | Model id comparison shared by transcript turns and the Prompt box: window suffix, snapshot date, Bedrock prefix, and deployment suffix. Reading names of model ids | no |
| `domain/version.ts` | Release version parsing and semantic-version ordering for the Claude snapshot setup floor and the Codex applied-defaults floor | no |
| `domain/link-path.ts` | Browser-safe local-path and URI-scheme classification, local link location parsing and display text, the host split of a web address, HTML and Markdown matching, and explicit browser destination contracts | no |
| `domain/file-citation.ts` | Bounded assistant-directive grammar, source masking, and native literal file destination admission | no |
| `domain/prompt-assets.ts` | Browser-safe prompt attachment count and byte limits and the shared drag type list | no |
| `domain/prompt-text.ts` | Browser-safe individual text limit shared by drafts, queued submissions, and submitted prompt recovery | no |
| `domain/read.ts` | Browser-safe turn keys, read predicates, unread counts, retained read limits, complete agent acknowledgment identities, ordered persistence contracts, and single-session read-state comparisons | no |
| `domain/turn-status.ts` | Provides browser-safe turn status and the quiet deadline for turn cards, session list rows, and CLI unread responses. Supplies delegated prompt text for turn cards and CLI unread responses | no |
| `domain/rail-filters.ts` | Browser-safe saved session list filter records, normalization, live-filter identity, the lens words a lens press writes, the migration of older stored lenses into those words, naming, and query-term toggles | no |
| `domain/rail-sort.ts` | Browser-safe session list sort values, normalization, and display names | no |
| `domain/resume.ts` | Browser-safe terminal resume command for each supported agent, and the session identities that may not become one | no |
| `domain/identity.ts` | Browser-safe product, extension, storage, package, and scheme identifiers, re-exported by `identity.ts` | no |
| `domain/session-link.ts` | Browser-safe parsing and formatting of response links to a session or to one of its turns, native context masks, exact target resolution, and pending target admission | no |
| `domain/session-query.ts` | Compares query contexts and decides what each context post carries. Owns browser-safe session-query grammar, quoting, caret tokens, native session identity alternatives, catalog-backed prefix resolution, and capability requirements. Owns metadata-only listing predicates and terms for cost, cache expiry, status, and caller-answered cache. Defines the panel agent-run fact for pinned and labelled sessions, and matching. | no |
| `domain/session-setups.ts` | Browser-safe pinned setup records, value checks, and recent setup limits | no |
| `domain/export-model.ts` | Browser-safe captured session contracts | no |
| `domain/export-limits.ts` | Capture and static viewer admission limits | no |
| `domain/places.ts` | Bounded local session navigation, shared through `turnplaces.ts` | no |
| `domain/text.ts` | Browser-safe line shortening and shared normalization for every typed name | no |
| `domain/views.ts` | Browser-safe saved-view record, name rules, label-derived name suggestions, ceilings, cost- and cache-expiry-query acceptance, live status-view acceptance, and normalization | no |
| `view/card-menu.ts` | Browser-safe turn-menu sections and context projections | no |
| `view/card-presentation.ts` | Browser-safe text characters for status marks, card identity, context-band class projection, the repository-work label the commits chip draws and the figures the Commits heading draws, the commit-sha comparison, and the grouping of commit rows by branch within a repository that the popover heading and the panel both read | no |
| `view/card-words.ts` | Browser-safe card and control wording, including prompt box visibility and height names, shared by typed panel owners | no |
| `view/comment-size.ts` | Browser-safe width limits, line counts, and side choice for the comment box and the comment list | no |
| `view/comments.ts` | Browser-safe comment contracts, names, grouping, and quote anchor matching | no |
| `view/bookmarks.ts` | Browser-safe bookmark contracts, the headline limit and words | no |
| `view/composer-editing.ts` | Browser-safe prompt-history announcements | no |
| `view/composer-size.ts` | Browser-safe prompt floor clamping, keyboard movement, and line counts | no |
| `view/cost.ts` | Browser-safe money wording for a cost estimate | no |
| `domain/model-catalog.ts` | Browser-safe model and effort catalog types, and the reading name of a listed model | no |
| `domain/codex-commands.ts` | Browser-safe Codex built-in command definitions shared by discovery, attachment precedence, and prompt completion | no |
| `view/model-picks.ts` | Model and effort reading labels, open-option default annotations, the order of the model menu, the rows for saved names that the list lacks, and saved-value transitions | no |
| `view/fileicons.ts` | Browser-safe fallback file-type badge, and the icon choice of a linked file | no |
| `view/launcher.ts` | Browser-safe launcher contracts, compact CLI setup projection from exact supported launch choices, and accessible names for Create draft and the field pin | no |
| `view/panel-usage-keys.ts` | Browser-safe closed lists of the panel usage category keys, the age band of an opened turn, and the usage category of a session list query | no |
| `view/projectspend.ts` | Browser-safe Project cost display contracts, projections, ordering, and indexing timing | no |
| `view/rail.ts` | Browser-safe session list preferred width, effective viewport bounds, keyboard resize decisions, group-list identities, bucket, section, grouping, sort, density, time-slot, count, label-chip count, cache-mark, figure, hover-box, drawn-row, row-id, and clock-tick projections, and the pin and archive glyphs the session list card and the session heading share, with the pencil glyph beside them | no |
| `view/session-query.ts` | Browser-safe label suggestions, unknown search-area wording, identity resolution notes, and the cost and cache-expiry invalid-value notes | no |
| `view/stat-detail.ts` | Browser-safe cost-line suffix shared by host and panel renderers, including cached-input share and request scale. Selects which line-count figures appear. Defines the subagent-row figures sent over the wire | no |
| `view/idle-compaction.ts` | Browser-safe idle compaction setting values, defaults, sizes, dialog wording, normalization of hand-typed settings, and save-refusal messages | no |
| `view/response-texts.ts` | Browser-safe choice of the texts that a card's response draws, and the Markdown that Copy Response copies from them | no |
| `view/timeline-layout.ts` | Browser-safe Timeline layout values, defaults, dialog wording, normalization of hand-typed settings, and save-refusal messages | no |
| `view/time.ts` | Browser-safe relative-time ladder with compact and verbose recency formatters, including `formatRelativeShort` for a compact session list row and the instant at which a relative age changes its wording, the cache-span figure, the duration formatter, and the clock and day wording of a time, including the times in the exported page's session menu | no |
| `view/tokens.ts` | Browser-safe compact token-count formatter shared by host and panel renderers | no |
| `view/usage.ts` | Browser-safe display contracts for collapsed and expanded usage figures | no |
| `usageview.ts` | Normalizes reported account limits, admits local readings and shared figures, owns snapshot restore and account exclusion, and prepares usage-bar rows | no |
| `claudeprofile.ts` | Reads the Claude account key and rate limit tier with bounded profile access. Holds the first publication of usage until a profile read settles or two seconds pass | no |
| `usageaccount.ts` | Resolves window and child usage configuration folders and hashes account identity | no |
| `usagerecord.ts` | Bounds normalized account-reading admission, asynchronously publishes committed gzip prefixes under exclusive daily-slot ownership, and reads committed prefixes back for `arc usage` | no |
| `usageshared.ts` | Stores folded account figures by configuration folder and grants exclusive timed Codex refresh claims | no |
| `usagewindow.ts` | Guards sharing during login checks, schedules shared file repairs, imports shared figures, updates the reset timer and snapshot, and starts eligible background Codex reads | no |
| `mcpview.ts` | Normalizes reported MCP server state and available actions | no |

## CLI components

[`cli/src/unread.ts`](../cli/src/unread.ts) qualifies the source from the window, streams it through the session reducers, and projects the unread turns, the turn that holds a time, or the turn that a link names.

[`cli/src/links.ts`](../cli/src/links.ts) reads the session and the turn from a pasted turn link, and checks that the selected window is the one that holds the calling session.

[`cli/src/manage.ts`](../cli/src/manage.ts) validates session write arguments and formats session rename results.
