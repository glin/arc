# Prompt delivery and recovery

[`panelhost.ts`](../extension/src/panelhost.ts) owns admission and persistence. [`composerview.ts`](../extension/src/composerview.ts) projects delivery state. [Agent protocols](agent-protocols.md) owns native wire contracts.

## Sending, queueing, and stopping

[`webview/composer.ts`](../extension/src/webview/composer.ts) handles Send and Stop keys. The panel-wide send chord uses Command+Enter on macOS and Ctrl+Enter on Windows and Linux. Other editable controls and open comment editors retain their keys. Every Stop targets the message's session. A turn that [another client](agent-protocols.md#a-second-client-on-a-codex-child) starts in a Codex session holds the queue and offers Stop as Arc's own turns do. The button reads Stop while a turn runs and there is nothing to send. Typed text, an attached file, or a comment waiting to be sent turns it into Send. Escape stops the turn whatever the prompt box holds, and the name of Send says so. A held Escape that closed a menu does not go on to stop the turn. While no turn runs and Claude lists a running background subagent or workflow, the button and Escape follow the same rules, and a stop ends the session's background subagents and workflows. A background command alone offers no Stop.

While the agent is busy, a prompt can bypass the local queue only if the queue is empty. An answer to an open Claude request joins the running turn ahead of queued work unless a model pick is waiting. While the model pick waits or Claude applies it, each new prompt stays in the queue. A held effort pick alone still lets a prompt join the running turn.

Prompts sent directly reach Claude in the order of their sends. While Arc reads the files of one, the later ones wait behind it. If the turn ends during that read, held settings go out before those prompts.

From the handoff until the turn that took it ends, one record holds a prompt with its own text, comments, and files. The prompt box is free for the next draft in that time. The record follows a new session draft to its session, and a session to the one that `/clear` opens. The end of a Stop releases only the prompts of the turns it stopped, so a prompt sent after it keeps its record. If the agent does not take the prompt, that record becomes a waiting card that is set aside, or [returns to an empty prompt box](#return-of-an-unread-prompt) after a Stop. Arc never merges it with a draft. These events set a prompt aside:

- Stop comes before Arc writes the prompt, or Claude lists the prompt as removed unread in its reply to Stop. This includes a prompt that Arc still saves and a prompt whose process still opens. It also includes a queued prompt or a queued `/clear` on its way to the agent. The rest of the queue then goes on.
- The send of a direct prompt with files fails. A failed direct prompt without files keeps its failed card, which offers Restore.
- The window reloads while a direct prompt with files has no answer. Its card reads `Delivery uncertain`.
- The window reloads, or the Claude process ends, after Claude accepted a prompt and before it reported reading it. Its card reads `Delivery uncertain`. Claude reports the read by [replaying the prompt](agent-protocols.md#guarded-receipts).
- Codex does not answer a direct prompt before the deadline, or its process closes first. The card reads `Delivery uncertain` and asks the reader to check the session. A queued prompt gets the same card and keeps its place in the queue.

A prompt set aside blocks no later prompt, no control, no keepalive, and no message or follow-up from another agent. It holds back [Compact when idle](session-compaction.md#compaction-of-an-idle-session), as a draft does. Arc sends it only after the reader puts it back in the prompt box with Edit and presses Send. If the prompt box holds a draft at Edit, the draft takes its place and is set aside too. Several such prompts keep the order in which the reader sent them. A prompt that Claude does not list as removed stays with the stopped turn, so a card that reads `Stopped before it was read` never holds a prompt that Claude can have read.

### Return of an unread prompt

A prompt that Stop leaves unread goes back into the prompt box of its session when the box is empty and nothing else can change it. The prompt returns with its text, comments, and files, and shows no card. Arc saves them together as the draft, so a reload keeps them. Arc does not send the prompt. When one Stop leaves several prompts unread, the first one that can return does, and the others stay cards in their order.

The prompt stays a card when one of these is true:

- The box holds text, a file, a file or a dropped path that Arc still reads, or an attached comment.
- The prompt box is collapsed, or another session is on screen.
- Arc still saves a submission of the session, or still applies its `/fast` or `/rename`.
- A `/clear`, a Codex `/new`, or another command that Arc runs itself waits in the queue, or a reset still runs. The same holds while a new session draft waits for its session.
- No panel is ready, the panel is hidden, or more than one panel is ready.
- An Edit or another return is still open.
- A prompt that the reader sent earlier can still come back unread. That earlier prompt can then return.
- Its text is a command that Arc runs itself, such as `/clear` or `/mcp`.
- Claude accepted it with comments. Those comments are part of its text and cannot come back as comments.

The return takes two steps. The page first answers whether its box is empty, and it changes nothing. The host then checks every condition again and tells the page to take the text. The page refuses it if the reader changed the box after the first answer. The saved queue holds the prompt until the page has the text. A file that the reader attaches during the second step gets a card of its own.

The card is hidden only while the return is open. A page that reloads, a panel that hides or closes, and a session that moves each end the return, and the card shows again. If the page has already taken the text, the host puts the saved draft back in its box. The return leaves the focus where it is, and it does not count as an instruction of the reader. `failed` and `Delivery uncertain` cards never return by themselves.

A waiting entry owns its text, comment claims, files, and delivery state. Edit swaps the complete entry with the complete active draft. The host reserves the entry before the browser replaces text. A newer browser edit rejects delayed success and releases the reservation. Returned comment claims stay persisted until the edited prompt is queued or accepted.

Prompt assembly places typed text before comments. Codex retains surrounding whitespace through queueing and delivery. Claude receives trimmed text. Settings travel through controls, never inside prompt text.

## Compaction and reset

Native compaction bypasses prompt assembly, comments, and ordinary prompt callbacks. Context detail's Compact now leaves the draft unchanged. Reader compaction holds new prompts in Arc's queue for Claude and Codex. Compact now and typed `/compact` wait behind a queued Codex `/new`. Typed `/clear` waits behind the first waiting reader entry unless that entry failed or waits behind a failed reset. Codex also rejects `turn/start` during other native compactions.

A bare `/compact` awaiting delivery without comment claims or files offers Cancel. A Claude compaction with instructions offers Remove. A queued `/compact` with comments or files uses ordinary prompt delivery and offers Remove. A compaction with uncertain delivery stays in the queue for recovery and offers Remove. After a confirmed cancellation, Arc saves the queue without that entry before sending the next prompt.

Clear starts no turn and draws no temporary card on success. Codex `/new` uses the same transition and passes its optional name to the successor. Before resetting, the queue owns the command's files and comment claims. Arc captures unclaimed comments from the source session immediately before it sends the control request. These commands never become model input.

To finish a reset, Arc needs the agent to accept the request and identify the successor. Claude reports acceptance first. Codex reports the successor first. When the reset succeeds, Arc moves the payload and dependent prompts before draining the successor's queue. The source session keeps its transcript, comments, labels, and session list row.

Remove or Edit on a waiting Codex `/new` lets Compact now, `/clear`, and dependent prompts proceed on the source session.

If a queued Codex `/new` fails, Arc keeps its payload for recovery on the source session. Arc does the same if a queued reset with comments or files fails. In both cases, dependent prompts wait until the reader chooses Edit or Remove. Other failed resets release the source queue.

Reload converts an in-flight reset to unknown and starts no work. A recorded successor retains ownership through refusal, failure, Edit, Remove, and reload. Stale panel submissions follow that successor until the panel paints it. Afterward the source is independently selectable.

To queue a submission, Arc needs persistent storage for the whole submission, including prompts with only attachments. Arc does not truncate or evict submissions to fit. After reload, Arc restores the queue before sending anything from it.

If storage refuses a queue save, the queue still advances when the agent is ready. Arc saves each prompt, compaction, and reset attempt before delivery. A queued Remote Control toggle runs without a saved attempt. If storage refuses the attempt save too, the entry stays unsent with the reason and offers Edit and Remove. A failed reset attempt keeps its barrier until then. Remove deletes staged files only after storage accepts the queue without them.

Persist an attempt before crossing the agent boundary. Reload converts active attempts to recovery and never resubmits them automatically because the agent can already have received them. Edit explicitly retries. Reset-recovery edits retain a hidden durable barrier until the edited draft is accepted. [Attachments](prompt-attachments.md#storage-and-acceptance) owns staged-file lifetime.

## Agent messages

Deferred agent messages share the queue. They carry only their supplied text and leave drafts and prompt history intact. Reset and reload retain them in recovery on the original session. Later entries can pass an agent message in recovery. Reader entries, including those in recovery, keep their queue position.

When Arc observes an agent exit, it moves waiting messages bound to an unavailable agent into recovery. Reader prompts, session visibility, and queue position do not block recovery. Messages with a delivery in progress settle through their existing receipts. Later entries wait while Arc saves an agent message's delivery result. A replacement agent can receive the next message if Arc queued it for that agent. An exit leaves reader prompts waiting, including any attempt Arc is saving before delivery starts. These events resume delivery in queue order:

- A new queued reader submission.
- An accepted queue edit or removal.
- An idle report from a live agent.
- A turn ending that leaves a live agent with no running work.

A reader entry that is not set aside, a live or recovered question, staged files, or other pending input or controls prevents a send from opening a closed session. If a reader prompt reaches the process during opening, the agent message follows the session's usual live delivery or queue rules.

## Pending cards

[`webview/queue-live.ts`](../extension/src/webview/queue-live.ts) renders waiting and live cards. [`composerview.ts`](../extension/src/composerview.ts)'s `livePressOver` owns removal. [Native turn and compaction contracts](session-compaction.md#native-turn-and-compaction-contracts) describes when a joined or unanswered prompt's card ends.

Prompt cards leave only when an accepted selected window contains their recorded turn or the CLI answers a command without a turn. The match trims the live follow-up text because Arc trims the saved prompt when reading it. Stale, aborted, and superseded reads must retain streamed responses. Unknown-delivery explanations must not suggest retrying because receipt remains uncertain.

Failed compaction retains its cause until Dismiss. Running controls retain their cards past the idle expiry. [Canceling a reader compaction](session-compaction.md#canceling-a-reader-compaction) describes the canceled card.

Accepting Codex writer-lock recovery moves the continuation prompt to the server's forked session. Declining retains the source failure.

Continuation handoffs move submissions to the new session. Queued handoff failures return them to waiting cards.

## Local controls

[`composerview.ts`](../extension/src/composerview.ts) classifies `/compact`, `/clear`, and Codex `/new`. Exact controls ignore case and surrounding whitespace. Only `/new` accepts a same-line name. Mentions inside sentences and `/safe-compact` remain ordinary input. Codex controls use native app-server requests, except queued `/compact` submissions carrying comments or files.

[`domain/composer-editing.ts`](../extension/src/domain/composer-editing.ts) shares Codex `/rename` recognition, and `/remote-control` or `/rc` recognition for both agents, between browser and host. They bypass running work and staging without answering requests or carrying files and comments. Claude sends `/rename` to its CLI.

Remote Control refuses trailing text, including newlines. It also refuses to connect a Codex session that has had no turn. Those two refusals restore the line of a fresh command and keep the entry of a queued command. Later entries wait until the reader chooses Edit or Remove. A refusal that the toggle itself returns, such as one for a change still in progress, arrives after the command has left the prompt box or the queue. It shows only a notification, and the queue goes on. Queued toggles return comments and files to the prompt box. Files that do not fit leave the entry queued and block later entries.

A bare `/fast`, ignoring case and surrounding whitespace, turns Fast on or off for the session's next turns. [`domain/composer-editing.ts`](../extension/src/domain/composer-editing.ts) shares its recognition between browser and host. Text after the name refuses with usage. Embedded, quoted, escaped, fenced, and partial forms remain ordinary input. `ClaudeWire.prompt` refuses a bare `/fast` and `/fast` with text after the name. Every prompt that an Arc window sends to Claude passes there, including queued, recovered, and agent-sent text. A standalone `arc run` sends its prompt without this check.

Turning Claude Fast on requires a listed model that offers fast mode and an account check. The check starts an idle Claude process that saves no session, and it sends no prompt. A refusal names its reason and saves nothing. Turning Fast off skips both requirements. When the running process of a saved session refuses Fast, Arc saves the earlier speed again, keeps the process, and shows the refusal. The new speed stays saved and Arc retires the process when that save fails, when the process refuses Standard, when a request ends without an answer, or when the process of a draft refuses. A later prompt then waits for the running turn and background tasks to end, and starts the next process.

The `/fast` control bypasses running work, staging, open requests, comment claims, and the queue, and clears only its own text. A refusal restores the text and shows the reason in the prompt box notice. It refuses during a session transition, a queue handoff, or an unresolved delivery. A running turn keeps its captured settings, and a queued prompt takes the setting current at admission. While the change runs, Send returns to the prompt box and the queue waits.

[`composerview.ts`](../extension/src/composerview.ts)'s `remoteControlLink` admits only HTTPS links without whitespace or Markdown link delimiters. Notifications percent-encode square brackets in rejected URLs because VS Code ignores Markdown escapes. [Claude Remote Control](agent-protocols.md#claude-remote-control) and [Codex Remote Control](agent-protocols.md#codex-remote-control) own eligibility refusals.

## Delivery and recovery contracts

Agent input uses `sendAgentMessage` for guarded idle or live delivery and `queueAgentMessage` for explicit queueing or temporary blockers. Reservations serialize ordinary input, observed follow-ups, and queue drains through native receipts. Bindings name one activation-local child. Agent queue heads drain before reader prompt assembly.

A Send that the host returns to the prompt box without an editor notification shows why in the prompt box notice. Each session keeps its notice until the reader edits that session's prompt or sends again. After a repository scope change, the accepted catalog keeps the previous roots until a walk under the new roots is accepted. During that walk, a prompt box Send still reaches a session that the previous catalog admitted when its recorded working directory belongs to the current repository scope and the latest walk under the current roots holds the same source. Other unknown membership refuses the Send.

Wait for temporary panel work before persisting agent attempts. Ordered deletion must follow concurrent saves before refusal is confirmed. Uncertain deletion retains recovery. Reload never restores child authority, so saved agent messages become recovery. Unknown-delivery blocks apply to both input forms.

Queue edits and live recovery advance draft ownership before replacing text. Live recovery advances beyond typing and pending submissions. Adoption carries ownership forward. Suspended submissions reserve text, comments, and files against swaps while later drafts remain independent.

Host draft replacements cancel pending rename restoration. Delayed rename registration respects current ownership. Submission continuations refresh running and control state without changing captured prompt inputs.
