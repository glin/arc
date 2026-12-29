# Prompt attachments

[`promptassets.ts`](../extension/src/promptassets.ts) owns staging and validation. [`webview/attachments.ts`](../extension/src/webview/attachments.ts) captures browser files. [Prompt delivery](prompt-delivery.md) owns queue and reset transitions.

## Storage and acceptance

Arc stages a copy of each attachment for its session under extension global storage. Descriptors include a SHA-256 digest. Arc never changes or deletes source files. A missing, changed, or non-regular staged copy blocks the whole prompt until removed or replaced.

Arc does not sweep the shared staging root for files without references. Copies with lost descriptors can remain until the extension storage is cleared.

If the agent does not take a prompt, the descriptors stay with that prompt on a [waiting card](prompt-delivery.md#sending-queueing-and-stopping), or go back into the prompt box with it when it [returns](prompt-delivery.md#return-of-an-unread-prompt). If the agent accepts the prompt, Arc removes those descriptors and keeps the staged files until the turn ends. Codex can finish before acceptance returns, so cleanup also checks completion when acceptance finishes. When Arc replaces a provisional session with its durable session, it transfers the attachment state.

Remove deletes staged data only after drafts, queues, and handoffs release every reference.

## Size limits

[`domain/prompt-assets.ts`](../extension/src/domain/prompt-assets.ts) holds the count, size, and PDF limits. The webview checks count and size before it reads a pasted file. The host checks them again before it writes a staged copy, and checks saved descriptors when it loads them.

The panel shows sizes in MB, where 1 MB is 1,048,576 bytes. The limits use the same unit:

- One prompt carries at most 8 files.
- A JPEG, PNG, GIF, or WebP image can be up to 50 MB. Claude Code shrinks an image before it sends, echoes, or saves it. Codex reads each file from its staged path. The limit remains because a paste reads each file whole into the panel's memory.
- Every other file can be up to 7 MB. Claude Code keeps PDFs and text files at full size in the echoed prompt and the transcript.
- The files of one prompt total at most 100 MB. Arc reads and hashes every file of a prompt at send.
- The PDFs of one Claude prompt total at most 16 MB. Claude Code drops PDFs without an error once the PDFs in one prompt total more than about 16 MB.

Arc refuses a Claude prompt whose PDFs pass `MAX_CLAUDE_PDF_TOTAL_BYTES`. The host checks this budget at staging, agent change, send, and queued delivery, and `claudePromptContent` refuses such a prompt before it reads the files. Images do not count toward the budget. Codex prompts have no PDF budget.

A PDF in a later turn can push an earlier PDF out of Claude's context. A check of one prompt cannot see this, and Arc does not prevent it.

## Paste, drop, and Add to Arc

Capture browser files and drag values during the event, before awaiting reads. Event data disappears afterward.

VS Code delivers webview drops only while Shift is held and can consume drags first. Drop is therefore an additional attachment route.

Arc uses file URIs first, even when the drag also contains Files. When a file manager provides only Files, Arc stages their bytes. Web links without file URIs retain normal text-drop behavior.

[`droppeduris.ts`](../extension/src/droppeduris.ts) owns path insertion, quoting, image selection, and Add to Arc selection rules. [`panelhost.ts`](../extension/src/panelhost.ts)'s `stageImagePaths` checks count and size limits before reading image bytes.

Known filename extensions determine media type. Unknown extensions use normalized browser MIME or `application/octet-stream`. Only `application/octet-stream` falls back to plain text when bytes are valid UTF-8 without NUL.

## Staging races and refusals

Send waits during staging, except for Codex `/rename`, and for `/remote-control`, `/rc`, and `/fast` in either agent. Those controls carry no attachment. A second paste or drop receives an inline refusal.

If an attachment is incompatible with the new agent, Arc keeps the file and blocks the change. Send and session-opening continuations recheck compatibility and staged contents.

Live cards build attachment chips from submission assets. Recorded cards show no attachment chips, because the transcript readers keep no vendor attachment records. Chips disappear when a recorded card replaces its live card.

The files of a sent prompt leave the prompt box at once and stay saved with that prompt until the agent accepts it. For a Claude prompt they stay saved until Claude reads it. A session can have several such prompts waiting, each with its own files. If Arc adopts a provisional session during a read, the result follows the adopted session. Arc checks the selected agent again before it adds the attachment descriptors. Stop cancels Claude attachment preparation before the user message reaches the wire.
