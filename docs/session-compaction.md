# Session compaction

[`compactrequest.ts`](../extension/src/compactrequest.ts) owns admission and delivery. [`compactstore.ts`](../extension/src/compactstore.ts) owns saved receipts.

## Provider operations

Claude uses its initialized `/compact` command and accepts instructions after the command name. Reserve a local command turn before sending it. [Prompt delivery](prompt-delivery.md#compaction-and-reset) owns queued submissions with comments or files. `/effort` also owns a local result. A command result must not close unrelated model work.

Codex uses `thread/compact/start` on the established thread. Literal `/compact` through `turn/start` reaches the model or a similarly named skill. The empty RPC response acknowledges acceptance alone. Arc keeps the session busy until the native turn completes or fails. Prompts and further compaction wait until the turn ends.

Track active compaction items separately from roots containing them. Completed automatic compaction preserves ordinary root-ending attribution and permits live input in that root. Manual and unresolved compaction block live input.

## Canceling a reader compaction

Arc offers running compaction cancellation on Claude and on Codex 0.166.0 and later. Earlier Codex versions retain ordinary Stop and Escape behavior. When cancellation is available, Stop, Escape, and `Cancel` on the running card target the same reader compaction. Escape lets an open editor or popover, other than the Stop hint, handle the key first. The draft, waiting prompts, and their files stay in place. Enter still submits the draft to the queue.

Cancel before the provider write withdraws the command. After the write, Claude waits for the matching `compacting` status. It stops accepting cancels at the first matching end status, result, or boundary. Claude confirms cancellation through the interrupt reply, abort status, and local command result. A matching result or idle report after a successful status or boundary confirms completion. An unconfirmed cancel settles as unknown at idle or at the cancel deadline.

Codex matches the reader request's trace ID to the native turn's start in the rollout before sending `turn/interrupt`. Without that match, Arc withholds the interrupt. An attributed turn settles from its native ending even if the start reply times out. A start refusal with an attributed turn leaves the outcome unknown. If Codex reports installed replacement history, the compaction stands and the context meter refreshes. Otherwise an accepted interrupt and an interrupted ending settle the compaction as canceled.

The trace ID of a reader request starts with a fixed prefix from [`codexcompactiontrace.ts`](../extension/src/codexcompactiontrace.ts), and Codex copies it to the turn's `task_started` record. A canceled compaction leaves no other record that identifies it. When a turn with that prefix is interrupted without other work, rollout readers draw no card and count no turn. The context meter keeps the earlier turn's context unless Codex installed replacement history. An interrupted turn without the prefix keeps its card and its count when the session owns the turn. The trace ID of an idle compaction extends that prefix, so these rules also hold for it.

The canceled card stays until the next turn or five idle minutes. A refused or unanswered interrupt shows an unknown outcome on the card. Arc sends the interrupt once.

## Canceling an automatic compaction

The running card of a compaction that the agent starts by itself also offers `Cancel`. That compaction is part of a turn, and neither agent can end it alone, so `Cancel` stops the turn as Stop does. The hint says so. The session keeps its full context. Claude compacts again before it answers the next prompt while the context stays over its limit. The button leaves the card after the press. A press that arrives after Arc saw the compaction end stops nothing. As with Stop, prompts that wait inside Claude are canceled too.

## Compaction of an idle session

**Compact when idle** is a VS Code setting, `arc.autoCompact.whenIdle`, which is off by default. The gear in a session heading opens Settings, which changes it for all sessions. The button in the Context popover changes it for one session. While it is on for a session, Arc compacts the session once, shortly before its prompt cache expires, if the reader is still away. [`idlecompact.ts`](../extension/src/idlecompact.ts) owns the timer and both agents use the same decisions. `arc compact idle` reads and changes the same choice as the button.

A session follows the setting until it has its own choice. A press or a command asks for on or off. When that state differs from the setting, Arc saves it as the session's own choice. When it equals the setting, Arc clears the saved choice, so the session follows the setting again. A later change of the setting leaves a saved choice as it is. [`idleChoice`](../extension/src/composerview.ts) gives the choice that applies, and every reader uses it. The saved choice is a field of the session settings, beside the model and the effort. It survives a reload, a restart, a compaction, and a rename. A fork and the session that `/clear` opens inherit it with the other settings.

A change of the setting applies at once in every open window. Turned on, it arms the last ended turn of each session that follows it, except where the reader already acted after that turn. A press or a command for one session arms its turn in that case too. Turned off, it ends their waits.

An attempt starts from a turn that this window saw end. The cache facts are those of the [keepalive loop](window-channel.md#keepalive), and their last request must fall inside that turn. The attempt is due three minutes before the provider's expiry, which is 57 minutes after the last Claude request and 27 minutes after the last Codex request. It is never due in the first ten minutes after the turn. Turning the choice on arms the last turn that ended. A reload arms nothing. An armed session holds one timer, and a session with the choice off holds none and reads nothing.

Reader input ends the attempt until another turn ends. An edit of the draft, its files, or its comments counts, even when the reader takes the edit back. The first input in a comment field counts before the comment is saved. Opening, selecting, or reading the session is not input and ends nothing. Turning the choice off ends the wait at once.

Arc drops an attempt that is blocked when it is due, and does not try again in that wait. Work that ends before the due time blocks nothing. These conditions block it:

- The context is unknown or under `arc.autoCompact.idleMinimum`, which is 150,000 tokens by default. Arc reads the setting at each check.
- The cache lasts five minutes, is already cold, or belongs to another request. A computer that slept past the cold boundary compacts nothing on wake.
- A turn, a question, queued input, unsent input, a requested self-compaction, or another delivery is open.
- The session has background work, a keepalive loop, or an accepted `ScheduleWakeup` call that has not started its turn. A `stop: true` call ends that wait. A failed call changes nothing.
- A Codex command still runs after its turn. Codex reports the completion of such a command under the ID of that turn, and the block ends with that report, a change of thread, or the process.
- An earlier delivery has an unknown outcome, or the transcript changed after the cache read.
- Another process can write to a Claude session. Arc reads the [Claude process list](data-sources.md) once for each due attempt. The list must hold exactly the process that Arc started. An unreadable or empty list blocks the attempt. A launch command that is a wrapper hides the process ID, so its sessions never compact this way.
- The process that ran the turn has closed. Arc never reopens it.

A dispatched session and an [agent run](glossary.md) have no button, start no wait, and never compact this way, also while the setting is on.

Arc repeats the check synchronously at the provider write, after Codex has waited for its skills. It does not read the process list again. A failed check withdraws the command and its card. After the write, the compaction behaves as a reader compaction. New prompts wait in the queue with their files, and the running card offers [Cancel](#canceling-a-reader-compaction) where the agent supports it. It is not reader input. It keeps the unknown-delivery block and the unread state. An attempt withdrawn before the write also keeps the last diagnostic of the process. A failure shows on the card and raises no notification.

A recorded idle compaction reads `Compacted when idle` on its card and in an exported session, and `When idle` as the `Latest compaction` of the session's figures. A compaction that the agent starts by itself reads `Compacted automatically` and `Automatic`. A compaction that a reader or an agent asks for reads `Compacted manually`. Claude records an idle compaction as manual and Codex records no trigger, so Arc puts a mark in the request that the agent copies to its own record:

- Claude writes the message UUID of `/compact` as the `uuid` of the command record. [`claudecompactionmark.ts`](../extension/src/claudecompactionmark.ts) owns its prefix. Claude writes that record after the boundary and the summary. The mark applies to the newest compaction only when its summary carries the same `promptId` as the command record.
- Codex writes the trace ID on the turn's `task_started` record. A Codex version that cannot [cancel a reader compaction](#canceling-a-reader-compaction) gets no trace ID, so its idle compactions read `Compacted manually`.

The trigger that Arc reads stays `manual`. Claude transcript readers use it to leave the `/compact` command out of the turns.

## Recorded Codex compactions

Codex rollout compaction usage comes only from `latest_token_usage_record.usage`, with optional model and billing route from the following `thread_settings_applied`. Never derive it from cumulative counters. Codex records no trigger. Non-replayed ordinary work before the boundary indicates automatic compaction. A completed dedicated turn without ordinary work indicates manual compaction, also when its trace ID marks an [idle compaction](#compaction-of-an-idle-session). Work recorded only after the boundary leaves the trigger unknown. Open turns and missing starts stay unknown. Billing records and context size supply no trigger evidence.

## Codex compaction receipts

Each request retains its generation and RPC ID independently of native turn identity. Acknowledgment alone supplies no completion. If Arc cannot attribute an accepted operation, it releases the caller after 60 seconds and reports an unknown outcome. Known running turns retain busy state and Stop targets until native termination, including after timeout or before acknowledgment.

Late refusals release matching unbound unanswered receipts. Bound turns survive caller errors. Conflicting refusal and turn evidence stays unknown. Isolated unanswered requests retain late turn evidence. Overlapping unbound requests cannot attribute a new turn because native events carry no request ID. Exact refusals release ambiguity only without remaining candidate or unidentified active turns.

Retain at most eight unanswered receipts. At capacity, refuse deferred input before writing. Reader compaction still writes while preserving deferred and bound receipts. Dropping an unbound reader receipt, or having no room, withholds new attribution until thread replacement. Existing bound turns retain completion evidence. Unresolved identity blocks deferred delivery until replacement. Run the synchronous compaction callback before provider input.

## Native turn and compaction contracts

Native evidence retains session, tool, literal command, and successful settlement separately from display Activity. Claude also retains submission generations, root tool envelopes, direct callers, result UUIDs, and result indexes. Codex requires exact thread and turn identities.

Claude live prompts join shared model work rather than receiving independent results. Native `session_state_changed` events establish running, requires-action, and idle state. Model completion and idle settle joined submissions, release settled attachments, and drain the queue. Idle ends the prompt card of each settled submission with the status of the first model result after Arc sent it. Idle leaves preparing prompts open. One zero-turn result ends every prompt that it names. When the agent process exits, Arc ends the card of each accepted prompt without an ending as interrupted. Background tasks do not hold `/compact`. Accepted Stop establishes idle before its aborted result. That result supplies no model completion for a subsequently sent command. Without state reports, results remain the turn-ending evidence.

Earlier idle reports cannot close newer agent-started work. Subagent text never creates a root owner. `AgentSession` in [`agenthost.ts`](../extension/src/agenthost.ts) owns creation, transfer, and settlement of agent-started work. [Claude receipts](agent-protocols.md#guarded-receipts) defines replay settlement.

Codex root evidence without a pending submission creates a provider-originated owner under its exact thread and turn. Preserve early events in arrival order until pending starts settle. Accepted starts retain their reader owner. Unrelated turns retain their reader revision and child generation. Dispatch ownership remains separate from panel response ownership.

Accepted Claude Stop retains submission identity for qualified interrupted dispatch endings. `aborted_streaming` and `aborted_tools` identify abandoned work. Later prompts end with `completed`. Cancelled queued prompts have no result. Bound the owed ending with `STOP_ENDING_GRACE_MS`. Idle or expiry clears retained identity. Recorded turns ending after the child became busy also bound its session-list authority.

## Agent-requested compaction

Keep self-compaction outside queued prompts. `AgentSession` writes a fresh `ARC_SESSION_NONCE` into each spawned agent process, and `AgentHost.findByToken` resolves a request's token to that live child. Every session on a shared Codex child has the same token, so [the thread that the request reports](window-channel.md) decides whether the window admits it. A token request binds to the child's last observed turn without an observed command. The request's own tool start, when Arc observes it later, attaches its tool and exact turn. The first root ending of the session after admission ends the turn of a token request that has no observed tool start. A token request that arrives after Arc saw the root ending of the child's last turn, while the child is idle, needs no further root ending. When `ARC_SESSION_NONCE` is absent from the agent process, the request falls back to observation. The CLI reads readiness once a second for up to 30 seconds, and the window admits the request only after it observes the command. Without a token, freeze session, turn, tool, child generation, source, activation, and reader revision when observing the command. Initiating evidence supplies intent independently of reader submissions or notification ancestry.

Codex admits live agent commands without PTY identity and unified-exec startup commands with process identity. Execution mode alone establishes no caller. Exclude user-shell commands, unified-exec interactions, unknown sources, and settled commands. The observation fallback requires the literal command and exact session and turn.

Admit one pending request per exact turn within active capacity. A request without an observed tool start shares one pending request with every other request of its submission. Repeated requests consume no assignment allowance. Activation-wide native-call and request-ID tombstones prevent replay and grow until disposal. Evict terminal entries before refusing active capacity. Active operations have no execution deadline. Retain active native bindings across later requests in the same child.

Arc delivers the request after the requesting turn ends, even if the turn failed. Delivery can start before the final response reaches the panel. Admission needs only the live child. Delivery waits until the session is idle and ready, with no open ask, no pending reader work, and no unresolved earlier compaction. Every queue entry counts as pending, except a failed agent message. A failed agent message holds neither the compaction nor its continuation, unless Arc wrote agent input to the session in this window and could not confirm its delivery. Then it holds both until reader input clears the [unknown-delivery block](window-channel.md#session-writes-and-read-acknowledgment). Edit or Remove on the last entry that holds the compaction starts a delivery check. The failure of an agent message also starts one. Claude background acknowledgments bind task IDs without settling commands. Only matching terminal notices settle them. Parse user-form notices with the shared strict task-tag parser. System notices use structured fields. Retain root tool owners across later turns. Synchronous endings follow the current shared response owner. Retain direct Bash starts because results can establish background execution.

Agent-requested delivery shows a live compaction card without a cancel action. That card does not hold the request's continuation or queued agent messages. A live automatic compaction appears below the live prompt cards with [Cancel](#canceling-an-automatic-compaction) as its only control. Its card holds no prompt, continuation, or queued message. It ends when the provider ends the compaction, when the session records the compaction, or when the session stops running.

### Reader actions and delivery

Stop, compact, answers, setting picks, and slash commands cancel unsubmitted work and suppress continuation. Reader sends and queued delivery carry pending work instead. Answers keep the reader revision because they can approve the initiating tool. `readerAction` in [`compactrequest.ts`](../extension/src/compactrequest.ts) owns revision changes and carry rebinding.

Retained and delivered reader sends hold compaction. Unknown membership releases held work like no reader work. Dropping the final undelivered send releases its hold and schedules delivery checks. Claude prompt writes advance native generation, including prompts joining running work. `readerPrompt()` appends the request-identifying carry line to delivered text only. Saved drafts and queues retain original text.

`arc compact cancel` requires the requesting session's exact observed cancel command in a live root tool call. Answers can approve that tool before admission. Session rows, scope changes, and source or setup changes neither pause nor cancel pending work, because the live child holds the session. Each root ending schedules a delivery check, so delivery does not wait for a rows refresh.

Continuation waits for positive idle evidence and no unresolved native compaction on the retained child. Hold its activity lease, save preparation and possible input, and recheck authority synchronously beside writing. Deliver only the saved agent-authored text through ordinary submission bookkeeping. Never enqueue it as `QueuedSubmission`. Exit or replacement makes submitted unresolved work uncertain, releases active capacity, and rejects late old-child evidence. Never retry possible input automatically. Accepted continuation confirms exact prompt acknowledgment, without establishing task completion.

### Recorded response recovery

Provider-originated turns have no reader card. `RecordedReplies` in [`sessionreads.ts`](../extension/src/sessionreads.ts) waits for their responses to appear in recorded turns. It matches exact native turn and assistant source ID independently of callback lifetime.

Freeze each source extent. Forward reads, anchors, and Claude duplicate lookup share one read allowance. Duplicate lookup trades repeated prefix reads for bounded storage. `RECORDED_REPLY_LIMITS` and `RecordedReplies.read` own read quanta and parser limits.

Recovery uses provider answer reducers, including their Claude handback and repeated-notice rules. Codex explicit reads retain final text and assistant IDs. Only current wanted-generation and catalog-revision jobs establish complete coverage. Payload-limit failures leave callbacks pending for that revision. Self-compaction reads no recovered response. Its delivery does not wait for a recorded response.

## Continuation storage

Version-1 receipts use opaque `assignmentId` values for child generation and native turn, without reader permission meaning. A receipt for a session whose row the catalog has not published records no authority and no source identity, so no other window reads its saved text. The exact tool start of a token-authenticated request can fill missing authority and source identity after publication. Hold the activation lease while saving receipts and settling receipts from ended owners. On Windows, Arc retries atomic renames that return EPERM, EACCES, or EBUSY. Settlement and the requested save share one two-second retry window. Before each retry, Arc checks the current lease, its successor and release paths, the target, and the fsynced staging file. A saved request waits for its admission save before starting compaction. Pressure evicts eligible terminal receipts from current or conclusively ended owners. Protect active receipts, possible writes, unfamiliar files, and live foreign owners. Terminal retention starts at settlement and sets a maximum lifetime. Restart settlement has a bounded allowance for outcome text beyond the admission size limit.

Publish new receipts, leases and release markers through exclusive hard links to complete fsynced staging files. Unsupported hard links refuse writes. Unknown or malformed authoritative leases block ownership. Release or proven process death permits a successor writer, without execution authority. Nonholders only read. A writer removes identified staging files from ended owners within the receipt scan bound. Unfinished or unfamiliar files that remain refuse admission. Count and byte bounds limit cleanup. Pathname checks supply no sandbox against external concurrent replacement.

When Arc confirms the originating window ended, saved compaction waiting for delivery or a native outcome reports an unknown outcome. The native request can reach the agent before Arc saves its updated status. Reload cancels unattempted continuation and preserves possible input as uncertain, including write exceptions before written bookkeeping. Never resume saved work automatically. Status computes restart outcomes without writes. The admitting window exposes its own saved text. Another window exposes saved text only under current exact-source authority.

[`agenthost.ts`](../extension/src/agenthost.ts) retains unresolved background work through root launches and identified terminal notices. Accepted matching metadata adds holds. [Child retirement](agent-protocols.md#child-ownership-and-shutdown) owns their lifetime consequences. Use `compactrequest.test.ts` and `agenthost.test.ts` for admission, carry, cancellation, and recovery races.
