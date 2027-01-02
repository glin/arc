# Panel navigation

Use this guide when changing navigation history, destination opening, native menus, or response links. [Panel accessibility](panel-accessibility.md) owns keyboard and screen-reader behavior.

## Back and forward

A history place is a session, without a search query. Content search uses the timeline rather than a separate view.

The provider shares history across panel tabs, but each panel keeps its own visible session. Back and Forward move only the invoking panel. A window reload starts history at the restored session. Record destinations after `pickShowing` resolves selection. History navigation follows selection's draft-abandonment rules.

`domain/places.ts` owns trail pruning and provisional-ID replacement.

Mouse buttons four and five, the editor's Go Back and Go Forward chords, and the Arc tab toolbar use the panel trail first. At a boundary, Back delegates to the editor's Go Back and Forward delegates to Go Forward. Either command does nothing when the editor also reaches its boundary.

The webview cancels both mouse press and release events because workbench listeners do not receive them. Honor `workbench.editor.mouseBackForwardToNavigate`. Navigation presses also close open menus and pinned floats.

## Reading position

The timelines of all sessions scroll one page. When the page shows another session, it keeps the card and the visible rows where the reader left the earlier one. On the way back, the first draw that holds that card returns the same row to the same offset from the top of the uncovered area, also when new turns or replies arrived. That area starts below the controls or session heading that cover the top of the window. When none of its rows is drawn any more, the top of the card returns to its own offset instead. A row or card that would then stand outside the view goes to the top of the view. The list, links, Back and Forward, drafts, and a selection by the host all follow this rule.

A session opens at the top when the page has not shown it, when the reader left it at the top, or when its card is no longer drawn. Arc does not load older turns to find the card. A session also opens at the top when only search results, or live work without a recorded turn, were in view as the reader left it.

A position waits while the newest turns of its session load. After that, a draw of other cards without that card drops it, and a draw without any card keeps it. A press, a key other than a modifier key alone, or a new turn of the wheel before the card also drops it. A turn link or **From another session** goes to its turn without showing the position first. When the reader leaves a session before it shows a card, its earlier position stays. Each panel page keeps its own positions until it closes or reloads.

## Bookmarks

The bookmark button of a turn card sets or removes a bookmark without opening the card or marking it read. A read-only export, a live card and a compaction do not draw it. The icon is filled while the turn is bookmarked and an outline otherwise. A bookmark does not mark a card with the same start time and another prompt ID, and a bookmark set on that card replaces it. The saved panel state holds them, and every open panel shows the same list. Reset Panel State keeps them.

The session heading shows the number of bookmarks while the session has one. The figure opens a list, newest turn first, with the date and the headline that the bookmark saved. When a finished card is drawn with another headline, the saved one follows it. A press on a row moves to the card, opens it and focuses its disclosure, or the first button of its heading when the card has no disclosure. Enter or Space on the figure opens the list and focuses its first row. A jump keeps the focused row and the scroll position of the list. While an open comment or a selection holds the timeline back, the jump waits for the card. Arc [reads the turn](session-history.md#far-page) of the row under the pointer or the focus before the press.

Each row of the list has a Remove bookmark button that removes its bookmark at once, with no confirmation and no undo. It works when Arc does not find the turn, and removing the row that is being jumped to stops the jump. It shows while the pointer is on its row or the keyboard focus is in the row, and it always shows on a device without hover. Its space stays reserved. A press on it does not start a jump or close the list. The list closes when its last bookmark goes.

When the card is not drawn, the row says `Finding this turn.` while Arc [reads the turn](session-history.md#far-page). Closing the list or selecting another session stops the read. The row then says when Arc did not find the turn, when two turns started at the same time, or when the turn did not load.

## Files, commits, and editor groups

### File destinations

Display paths use forward slashes. Actions send the recorded path. File rows open through the extension, and diff rows use read-only URI providers in `uris.ts`.

For normal file opening, Arc prefers the active text-editor group outside the panel. Its next choice is the leftmost visible text-editor group outside the panel. If neither is available, Arc reuses the panel group. Without a panel it uses group one. Explicit split actions request a side group. Whole-turn diff split actions reuse their previous group while it remains open and differs from the panel.

A click event with Ctrl or Meta requests a side group. Use Ctrl-click on Windows or Linux and Cmd-click on macOS. For response links and literal file citations that open in the text editor, these clicks keep the current focus. The same applies to live file rows that open the file itself. These file opens use regular tabs even with editor previews enabled. VS Code chooses the side group from the active editor group when the file opens.

`openLink` in `panelhost.ts` owns local response-link routing. `domain/link-path.ts` owns local link location parsing, HTML and Markdown matching, and explicit browser destination classification. `linkTargetIsVideo` in `transcript.ts` owns video matching.

Video extensions match regardless of case on Windows, macOS, and Linux. Video opening needs a default application and uses no editor group. Successful opening does not establish playback or codec support. Integrated-browser placement follows `workbench.browser.newTabPlacement`, and VS Code applies workspace trust to local HTML. HTTP and HTTPS links open in the configured external browser.

A folder link inside a workspace folder selects the folder in the Explorer view. A folder link outside every workspace folder opens in the operating system's file manager. Workspace containment ignores case on Windows and for drive paths, and matches case on macOS and Linux. On macOS, an outside folder that is a final symbolic link opens its parent folder with the folder selected. The same applies to an outside folder with a program or launcher suffix that `externalopen.ts` lists, such as an `.app` bundle. A remote window does not open an outside folder. Its failure says that the folder needs a local desktop window, and [Opening failures](#opening-failures) describes when a failure is reported. A literal file citation that names a folder reports a folder and opens nothing.

Response links and literal file citations without a dedicated directory, image, HTML, Markdown, or video route first use the text editor. This route bypasses custom editors and `workbench.editor.defaultBinaryEditor`. After text opening fails, eligible binary documents use the default application. Configured binary editors do not override this fallback. An accepted external request shows that the editor sent it. It does not confirm that the default application loaded the document.

`externalopen.ts` owns binary eligibility. The fallback requires a local window and a file URI. `externalOpenEligible` requires regular-file metadata before and after opening the file for reading. It rejects final symbolic links, POSIX executable permissions, listed program and launcher suffixes, and executable signatures. The policy ignores executable permission bits on Windows. The check accumulates at most 512 bytes, then closes the descriptor before external dispatch. Its metadata and reads have no wall-clock deadline. Eligibility requires a NUL byte and excludes byte-order marks, their incomplete prefixes, and alternating UTF-16 byte patterns. Binary documents without qualifying prefix evidence retain the text-opening error. These checks establish observed eligibility without preventing every concurrent filesystem replacement. Document contents and application associations determine what an admitted file does.

Clicked local links can leave workspace folders. Absolute paths need no open folder. Relative paths try open folders in order, including `..`, and have no base in a folderless window. Ordinary links to Markdown or HTML separate heading fragments from file paths. Percent-encoded headings decode once. Malformed escapes remain unchanged. Write `%23` for a hash in the path to an HTML file, including a folder name. Literal file citations retain hash suffixes as part of the filename. `#L42-L51` and `:42` select text-file lines. `:42:7` ignores the column. Other URI schemes become filesystem paths and never execute as schemes.

Markdown Preview receives the Markdown heading. In a local desktop window, clicks and Open in Integrated Browser open a linked HTML section at its heading. Both use the file path alone to find the report. Open in Default Application, Copy Path and reveal use the file path without the heading.

### Opening failures

Only `FileNotFound` establishes absence. Other file-check errors and Explorer, file manager, picture, default-application, or text-editor failures retain the target and error. Relative paths continue through later workspace folders. A successful candidate ends opening without a failure notice. Exhausted candidates report the first access or opening failure before absence. HTML and Markdown failures stop with their dedicated notice and never open raw text.

Binary eligibility is independent of the text-opening error's cause. Ineligible files and metadata, open, read, or descriptor-close failures retain that original error. A refused external request reports that the default application did not open the file. A thrown external error retains its detail. Dedicated image, HTML, Markdown, and video failures never enter the binary fallback.

### Commit destinations

A commit hash becomes a button only with a known repository directory. If Arc cannot resolve a repository, the hash stays plain text. Opening uses the repository that [Recorded command and commit contracts](turn-cards.md#recorded-command-and-commit-contracts) describes. An unavailable command or missing commit produces an information message. Commits outside the workspace name their repository.

Commit rows retain their recorded branch or detached HEAD. Equal subjects and statistics do not identify the same commit. `CommitRow` and `commitRowTitle` in `webview/card-rows.ts` own row content and hovers.

`icontheme.ts` resolves theme icons. `view/fileicons.ts` supplies fallback text badges. Icons remain decorative, and file-row text supplies accessible names.

## Context menus and copy

Keyboard copy of selected timeline text runs in the panel before VS Code restores its last focused control. The browser supplies native clipboard formats. Editable controls and empty selections retain native command routing. A refused panel copy also retains native command routing.

### Native context and menu order

Right-click opens the native menu of a session list card, turn heading, or session heading. On Windows and Linux, `Shift+F10` opens it on all three, because Chromium sends `contextmenu` for that key. On a Mac, Arc opens it for a focused session list card or turn heading, and `Shift+F10` opens none on a session heading. A session heading's always-visible three-dots button opens the same menu and gives Mac readers a keyboard route to it.

Turn actions opens the heading's native menu from a sibling button after the complete timing group. Opening it preserves selected response text without opening the turn or marking it read. Recorded turns and compactions retain their existing command eligibility. Read-only exports and pending submissions have no Turn actions button.

Arc enables menu items using the turn card, session heading, session list row, file link, or summary link that opened the menu. Editor selection elsewhere supplies no target. Route commands to the panel that opened the menu.

Session menus order their groups as follows:

1. Pin, read, and archive toggles.
2. Expand Every Shown Turn and Collapse Every Shown Turn, on headings only.
3. Rename and Edit Labels, with trailing ellipses.
4. New Session with the Same Labels.
5. Copy Session ID and Copy Resume Command.
6. Export Session as HTML, on saved headings only, with a trailing ellipsis.

Use short verb phrases without “this session”, capitalized as [UI text](ui-design.md#ui-text) describes. Put the most-used entry first within a group.

Offer only the applicable toggle direction. Heading `sessionRead` uses explicit words and stays absent when nothing is markable. Session list sections determine their read entries. Plain `arcRail` rows offer neither read direction. Rename requires `sessionPersisted`. Copy Resume Command requires `sessionResumable`, which a saved session has when `resumeCommand` can word its ID. A Claude ID must be a UUID, so a Claude subagent transcript has no entry. It copies `claude --resume <ID>` or `codex resume <ID>` under the durable ID. Bulk turn entries require a shown turn with a body that their direction changes. Opening turns marks them read. Each panel owns its own open turns.

Read, pin, and archive actions update shared extension state and the affected surfaces together. Every menu action needs a keyboard route.

### Copy a turn link

Copy Turn Link is directly below Copy Response. It copies the finished Markdown [turn link](cli-reference.md#turn-links), so a reader can name the turn in a prompt. Every turn that can have a link offers it, including a running turn and a turn without a response. A turn without a prompt ID or a recorded start time does not. Compaction cards, file rows, rendered links, and saved pages do not offer it. When the turn on the card is no longer the loaded one, it copies nothing.

### New sessions from existing work

Ordinary turn and response summary file links offer Send to a New Session with the Same Labels before Send to a New Session. Selected response text offers the same entries. Both create editable drafts, keep the source turn for [From another session](#named-session-links), and inherit the source setup and recorded working directory. Only the first snapshots every source label from extension state. Without selected text, a line offers neither selected-text action.

Turn cards, compaction cards, headings, and session list cards offer New Session with the Same Labels, even without source labels. It needs no selection. Selection hides it only on finished turn cards while Send entries apply. Changed-file rows and rendered links retain their own menus.

This action creates an empty draft with the source setup, recorded directory, and all source labels. A draft source supplies its own directory. The new draft has no source turn and names the source session as its reader-started parent. A missing directory or current setup creates nothing and shows a message.

During `/clear`, resolve the source through the invoking panel. Copy that panel's successor until its render is painted. Turn-card right-clicks must arm the same host ownership as heading right-clicks.

### Link menus and copy paths

Named session links suppress inherited turn, selection, comment, and copy actions. Compaction links retain Copy Path without source identity. Valid HTTP and HTTPS links offer Open in Integrated Browser, Open in External Browser, and Copy Link inside and outside Markdown tables. Web URL suffixes do not change these actions. The integrated entry requires the editor browser command. Local HTML links offer Open in Integrated Browser and Open in Default Application in local desktop windows. Virtual workspace folders hide local HTML opening actions until removed. Other local types retain their existing path actions. HTML hints require no filesystem reads. Explicit opening checks for a regular HTML file and rejects folders. Copy Link preserves the complete written URL.

Each native link invocation supplies a fresh token and typed destination through its own panel. Opening consumes only the matching invocation within 30 seconds. Disposed panels and mismatched invocations supply no destination. Exported sessions and the web demo block these host actions.

Copy-path actions use one extension-prepared spelling. Ordinary Markdown links receive native Copy Path context without target resolution or a workspace-containment check. [Literal citations](#response-link-and-citation-contracts) keep separate native actions.

In local desktop windows, file rows and local response links offer Reveal in File Explorer on Windows, Reveal in Finder on macOS, and Open Containing Folder on Linux. The entry passes the file or folder that Copy Path copies to VS Code's own reveal command. A missing target shows a notice instead.

## Hosting the panel

The Arc tab is an editor tab backed by a webview panel. Shared extension state lets another or restored tab open the same session. Obsolete restored options require a replacement in the same column.

Hosting changes require checks of new and restored tabs in the [isolated editor](isolated-editor.md#isolated-extension-host). Browser tests check requested groups but cannot read options stored for an existing tab.

## Response link and citation contracts

### Literal file citations

File citations carry typed literal destinations through response links and native copy actions. Reader presses open native absolute files, including files outside workspace folders. Preserve percent signs and location-like filename suffixes. Ordinary Markdown links parse heading and line suffixes before decoding the file path once. A malformed escape leaves the file path unchanged. The decoded path supplies candidates and optional line selection.

`domain/file-citation.ts` gives directive scanning one shared allowance of four code units per source code unit across candidates and quotation modes. `richtext.ts` consumes Markdown protection in source order before masking eligible directives. Preserve literal code, links, images, definitions, tags, and comments. Malformed or incomplete enclosing candidates keep nested citations literal. Container traversal lies outside the scanner allowance.

Masked interiors must precede table splitting and emphasis matching. Marked's exposed breaks grammar supplies mask boundaries without changing URL or email rules. Nonactionable masks restore escaped original source. Export renders full citation paths without local actions. Transcript text stays unchanged.

### Named session links

`arc-session:` links navigate inside the invoking panel. Resolve against the current scoped authoritative catalog and hosted pending starts. Provider collisions refuse navigation. If Arc has not published the scoped catalog, the link reports loading unless it resolves to a unique pending start in scope.

Successful navigation releases only the invoking panel's clear redirect for the destination. Invalid links preserve selection and redirects. Pending starts stay hosted until the current scoped catalog admits their provider and raw session ID. Exports retain inert labels.

A [turn link](cli-reference.md#turn-links) opens the session and goes to its turn. It opens the card, scrolls to it, moves the keyboard focus to it, and marks the turn as read. A link to a turn of the shown session keeps the session as it is. When its window is missing or its read failed, and no read of it runs, the link selects it again. Back returns to the earlier session and not to an earlier place in the same session. Arc can [read the turn before the press](session-history.md#far-page) while the link has the pointer or the keyboard focus, and nothing in the panel shows that read.

The page starts the jump at the press and names it with a request number in the `showSession` message. The jump lands once the host answered that the turn is loaded and the page drew the card with the prompt ID of the link. A press, a key other than a modifier key alone, another jump, another session, a new turn of the wheel, or focus that leaves the panel ends it. Wheel events that go on from before the press do not count until the wheel has rested for 200 ms. An ended jump opens no card, moves nothing, and shows no message. The session stays open. A comment that is being written holds new cards back, and the press or key that closes it ends the jump.

The status bar shows `Arc: Finding this turn.` while the host reads a turn that is not loaded. A VS Code notification says when Arc did not find the turn, when two turns have its start time and Arc cannot tell them apart, and when the turn did not load. A session that is not in the catalog yet has no recorded turn, so the turn counts as not found. A session that cannot be read shows its own failure, and the link adds no message. When the read of the session ends without a window and without such a failure, the turn counts as not loaded. The notification shows only while the panel shows the session of the link. [Session history](session-history.md#far-page) owns the read.

The **From another session** button of a draft, or of the session that it started, goes to the turn where the draft began in the same way as a turn link. A press that names a turn releases the clear redirect too, and it does not need the scoped catalog. While Arc has no catalog, as after a change of the workspace folders, the press only opens the session, unless the session is a pending start. A turn without a known prompt ID is found by its start time alone. When the start time is not known, the button only opens the session and follows the clear redirect. A source session that left the catalog counts as a turn that did not load.

Collapsed prose headlines enable session and HTTP(S) anchors. Escaped link examples and inline code remain literal. Disclosure headings retain link text alone. Headline HTML uses response enhancement for navigation and native context masking.

An explicit `markdown` fence, matched without case, enables HTTP(S) link tokens in its collapsed headline. All other source syntax stays literal. Other fence languages, including `md`, keep every example literal. Headline extraction preserves these rules inside lists and blockquotes. Expanded fenced responses remain code blocks. Copy Response retains the complete Markdown source.
