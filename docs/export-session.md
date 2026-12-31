# Saved-session HTML

Export a saved Claude or Codex session from its heading in the session view. Live and archived sessions qualify. Unsent new sessions have no export action. An unavailable or ambiguous saved source prevents export.

1. Open **Session actions** beside the session heading, or right-click the heading.
2. Choose **Export Session as HTML...**.
3. Read the privacy warning, then choose **Export** to continue.
4. Choose a destination folder in **Choose an export folder**, then select **Export here**.
5. Wait for completion, then choose **Open** in the notification to open the saved page in your browser.

Dismiss the warning or folder picker to stop before capture. Use **Cancel** in the progress notification to stop capture. Cancellation publishes no partial export.

Arc creates an `arc-session-<random ID>/site` directory inside the chosen folder. Open its `index.html` directly to view the page later.

[`sessionexport.ts`](../extension/src/sessionexport.ts) owns confirmation, destination selection, progress, and cancellation. Selecting another session leaves export targeted at the session whose heading opened the menu.

The page embeds scripts and captured data but loads an adjacent stylesheet. Publish the whole `site` directory. Local files, HTTP roots, and nested HTTP directories use the same relative assets.

The page has no editor window frame. It opens light or dark as the reader's system asks, and **Theme** changes it. The session heading's hover and screen reader text, and the session menu in a narrow page, format each session's last activity in the reader's time zone, as the panel does: a session from the day of the capture shows the time alone, and an older one also names its day. Sessions whose menu options would otherwise read the same also show the seconds, in both the heading and the menu. The other times on the page use the time zone of the computer that made the export.

Arc calculates relative ages at capture time. They do not show whether a process is still active. Cost details and rows under **Subagents** and **Dispatched** name models by the [card naming rules](turn-cards.md#card-sources), with the [display names](data-sources.md#source-catalog) from the model lists the window held when the export started. Missing or ambiguous linked evidence leaves relationship coverage partial.

The export starts no agent. [`webview/export-model.ts`](../extension/src/webview/export-model.ts)'s `EXPORT_HOST_POLICY` admits only local read-only actions. Markdown links and images remain inert. Recorded text can still contain private paths, addresses, or secrets. Review the complete directory before sharing it.

Capture excludes raw tool arguments and results, hidden reasoning, patches, attachments, comments, drafts, queues, resume data, and absolute metadata paths. A `claude -p` row keeps the name that its command gives. A Claude prompt sent without words keeps its [attachment label](timeline.md), such as `Attached: image`. It reads only verified reachable sessions from configured provider roots and saved reader-started links. A reader-started relationship adds navigation without adding delegated cost.

[`domain/export-limits.ts`](../extension/src/domain/export-limits.ts) owns admission limits. A capture admits at most 128 sessions, 20,000 turns, 4,096 relationships, and 1 GiB of source records. Per-source, record, and turn limits are 256 MiB, 8 MiB, and 16 MiB. If the capture exceeds a limit, Arc stops publication without shortening the recorded text. The stylesheet admits at most 2 MiB.

[`exportsite.ts`](../extension/src/exportsite.ts) streams encoded card blocks into HTML. [`webview/export-host.ts`](../extension/src/webview/export-host.ts) decodes only the selected page range. Initial selection and each Older turns request admit at most 20 cards. Loaded cards remain within a 32 MiB decoded-data target. A single admitted card exceeding that target occupies a page alone and retains its complete text.

Selecting another session releases preceding cards. Older turns replaces them when combined data exceeds the target. Browser history restores the selected session and bounded page position. The Settings dialog has no Response section, because a saved page [draws every reply](turn-cards.md#card-and-disclosure-contracts). It has no idle compaction and no link to the editor's Settings, because a saved page runs no session. Keyboard navigation follows the [web demo platform shortcuts](demo-assets.md#static-web-demo).

Encoded HTML nodes remain in the document, so total file size and browser memory still grow with capture size. The raw turn limit does not bound Markdown expansion, DOM storage, or browser heap use.

## Capture and projection contracts

Version-1 exports optionally capture catalog labels for represented model IDs and each source's own executor-tier identities. Capture matches labels with the same display rules as production cards, including equivalent bare and Bedrock IDs. A Bedrock ID that the export shows keeps its own label under its full ID, without a Claude deployment suffix. Card and cost projections also read qualified label keys from older version-1 exports. Exports without the optional fields retain fallback names and unknown own speed. Capture retains own identities from executor requests independently of billing origins. Child graph reconstruction keeps source-owned identities separate from descendant spend.

[`exportdata.ts`](../extension/src/exportdata.ts) captures semantic pages at one graph revision. The host snapshots archive and retained launch membership before native export choices. Capture keeps provider and parent identities mapped to artifact keys through retries. Participating name sources remain frozen until publication.

Provider classifiers use the numeric read to identify agent runs and reader participation. Retained launch ownership and provider evidence pass through reader overrides. A dispatch link alone does not classify a session as an agent run. Both static render phases retain archive membership, including the selected root.

Relationship capture hashes the bytes supplied to parsing and retains admitted fragments in capture-owned cursors. Source digests, opening identities, child metadata, and directory listings establish the final publication revision. Incomplete Codex terminal framing stops publication. A changed graph restarts capture and projection once. Filesystem checks establish observed agreement, not an atomic snapshot.

[`exportsite.ts`](../extension/src/exportsite.ts) projects spooled pages through production card and compaction builders using an explicit allowlist. Shared cost builders retain captured amounts and qualifications even when category prices are unavailable. Captured usage and relationship coverage qualify affected delegated scopes. Unattributed missing usage qualifies every retained scope it can affect.

Text blocks carry the response that an ordinary read shows, and projection chooses none itself. `response` marks the block that holds it. `unrecorded` also marks that block when the newest closed answer without `notResponse` does not match the summary, or no such answer exists. Projection then takes the summary from that block and adds no recorded answer for it, so the card lists the response last and without a time. A turn without a `response` block has no response text. When such a turn lists [replies](glossary.md), the first line of the newest one replaces the headline `Ended without a closing message.` in the saved page and in the accessible name of the card. The first line of an error and `Stopped by you before it answered.` stay. Capture also keeps Claude text that an ordinary read replaces or that no stop reason closes. Such text becomes a message, unless it is the response. `toReader` marks a [Codex message sent to the reader](question-recovery.md#codex-asynchronous-questions).

Capture preserves a preparatory compaction's exact-turn placement association. Projection holds adjacent semantic pages together to place linked records before dividing rendered pages. Each page's records follow the [timeline placement rules](timeline.md#compaction-placement), so a turn and the compactions it holds can leave timestamp order. A turn holds a compaction only when one semantic page carries both. The rules change no recorded clock and require no whole-session text buffer.

A dispatched contribution belongs to its first chronological launch across spooled pages. Opaque normalized file identities distinguish files during cross-session aggregation and child record selection. Display paths retain project-relative spelling. Omitted file identities qualify child artifacts separately from missing line counts.

Cost parts retain linked-command invocation scope regardless of request-count uncertainty. Optional `compactionUsage` distinguishes recorded compaction usage from `estimated` usage. Absence preserves ordinary usage classification.

[`exportwriter.ts`](../extension/src/exportwriter.ts) stages assets beside the destination and removes private page spools from system temporary storage before publication. Publication renames staging into an exclusive reservation's `site` directory because some platforms replace empty directories during rename. Cleanup checks owned filesystem identities without following directory links. Temporary filesystem locks receive bounded retries.

Export policies bound semantic history adapters and relationship scanners separately from panel reads. Raw turn and page budgets include omitted tool records. Codex capture policies never enter the panel's saved relationship cache. Panel cursors and the Codex opening reader retain independent limits.

[`exportdata.test.ts`](../extension/src/exportdata.test.ts), [`exportsite.test.ts`](../extension/src/exportsite.test.ts), and [`exportwriter.test.ts`](../extension/src/exportwriter.test.ts) cover capture, projection, and publication. [`exportsite.browser.test.ts`](../extension/src/exportsite.browser.test.ts) covers static navigation and decoding.
