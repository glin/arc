# Prompt box and controls

[`webview/composer.ts`](../extension/src/webview/composer.ts) owns editing. Use [delivery](prompt-delivery.md), [attachments](prompt-attachments.md), [setup](session-setup.md), [account usage](account-usage.md), [requests](agent-requests.md), and [completion](prompt-entries.md) for their contracts.

## State boundary

[`composerview.ts`](../extension/src/composerview.ts) supplies presentation. Background updates must retain the prompt text field and root because replacement loses editing state. Each action resolves its session before changing drafts, queues, settings, or children.

VS Code can replay focus to its outer webview after a window-activation click. The prompt text field restores that click's caret or selection once. Native context menus, Control-click, keyboard menu chords, another pointer press, and activation expiry cancel restoration.

While you type, Arc reads text from the live field. When restoring a panel, Arc recovers drafts from normalized extension state. It discards an unsafe draft in full.

[`turnview.ts`](../extension/src/turnview.ts) bounds draft storage at 10,000,000 total characters and each session's queue at 1,280,000. A submission that exceeds remaining queue capacity stays in the prompt box.

## Submitted prompt memory

The browser saves the latest five workspace submissions before clearing or dispatching them. Prompts, drafts, and queued submissions each accept up to 1,048,576 characters. Excess length or browser-save failure leaves text visible and sends nothing.

The 4,000-character limit applies to recall from recorded history. Recovery can restore the whole submitted prompt. Workspace storage confirms it saved the text before dispatch. Agent delivery records its acceptance separately.

[`webview/state.ts`](../extension/src/webview/state.ts) joins browser and workspace recovery by immutable attempt identity. Host receipts preserve order and confirmed destinations through stale browser imports.

[`panelhost.ts`](../extension/src/panelhost.ts) imports submitted text from a restored tab before adopting or replacing it. When the restored tab takes over from a working tab, Arc also imports submitted text from the working tab before closing it. If that save fails, Arc keeps both tabs open and publishes the retained text. Repair of a retained tab or a lost page cannot read text that only the old page holds. Recovery never dispatches work.

## Text editing

Arc owns per-session undo and redo because moving or assigning the text field invalidates native history. [`domain/composer-editing.ts`](../extension/src/domain/composer-editing.ts) owns edit grouping, history keys, and line cut/copy rules. [`domain/keys.ts`](../extension/src/domain/keys.ts) owns which modifier each platform takes.

VS Code's webview page cancels Control+P and Control+F in a bubbling `keydown` listener on every platform. On a Mac, the prompt text field stops both events from reaching it, so the caret moves.

Recall changes displayed text separately from the retained draft. Displayed text controls Send. The retained draft survives session changes and reloads. End recall on the edit event, even when subsequent edits restore identical text. Text comparison alone cannot identify reader changes.

Use `promptParts` for recorded recall. A turn can join a prompt without a response to the following prompt. Recalling that combined string resends both. Recall skips a prompt marked `attachmentOnly`, because its text is a label.

Confirmed destinations own browser submissions. Before confirmation, source sessions own them. Provisional identities follow adoption. Each arrow press excludes submissions moved to another session.

[`composerview.ts`](../extension/src/composerview.ts)'s `promptHistory` reconciles panel submissions with recorded prompts using lossy `cleanPrompt` keys. Preserve recorded order and match oldest entries first. Match complete prompts or generated comments-appended forms, never shared openings. The sending window retains typed text after saved panel copies exclude recorded matches.

Comments-only detection in [`turncomments.ts`](../extension/src/turncomments.ts) requires a bold turn heading and parenthesized time before the first blank line. A heading containing only time remains recallable. Skip oversized entries before applying history limits so smaller prompts remain recallable.

Recall uses a polite ARIA live region separate from agent request announcements because updates to the prompt text field make no announcement. Clear it before a deferred announcement. Holding an arrow key announces only the final position. Visual wrapping does not change where the announcement truncates.

## Box height

[`webview/composer-presentation.ts`](../extension/src/webview/composer-presentation.ts) owns the minimum height that the reader sets for the Prompt text field, the sash input, and the room under the timeline. [`webview/panel.ts`](../extension/src/webview/panel.ts) owns collapse and restoration. [`webview/composer.browser.test.ts`](../extension/src/webview/composer.browser.test.ts) covers collapsed startup, delayed replies, and recovery.

Collapse must keep completion and settings closed while retaining completion for visible comment editors. Accepted recovery and queue editing reveal only the selected target. Offscreen recovery preserves text without changing visibility or focus.

[`webview/composer.ts`](../extension/src/webview/composer.ts) sizes the Prompt text field to its text when it draws, and again when the field has a width other than the one it was last sized at. When the page is scrolled down to its end as that second sizing starts, it is scrolled to the new end afterwards.

The saved minimum uses em units. Short windows clamp drawn height without changing the saved value. The ceiling reserves the active session heading and body top padding.
