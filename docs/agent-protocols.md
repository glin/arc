# Agent protocols and runtime

[`agentwire.ts`](../extension/src/agentwire.ts) defines the shared host and prompt box types. [`claudewire.ts`](../extension/src/claudewire.ts) and [`codexwire.ts`](../extension/src/codexwire.ts) translate provider protocols. The [reading guide](architecture.md#reading-guide) routes changes across launch, skill and snapshot hook, question, compaction, and standalone contracts.

## Runtime shape

Each session's child belongs to its launching window and communicates over stdio. Other windows read its disk record. Session identity survives child exit. The next prompt resumes that identity from disk.

Control-only children start no session. Opening Servers on a Claude draft retains its provisional child through status refreshes and the first prompt. [`agenthost.ts`](../extension/src/agenthost.ts) owns control-child reuse and cleanup.

Resumes, compactions, and handoffs use the session's recorded working directory, including sessions discovered in another worktree. Unrelated new work uses the editor's open folder. A new child can announce identity before its disk record exists. Retain the selected synthetic row until discovery replaces it.

## Shared vocabulary

Prompt assets name staged files, never reader-selected originals. [`agentwire.ts`](../extension/src/agentwire.ts) owns prompt normalization.

Retain stable source identities so recorded activity replaces live activity. Unknown tool inputs contribute only safe subject fields through `activitydetail.ts`. Unknown protocol messages must not block the line reader.

A subagent's frames arrive on its parent's connection and supply no parent reply or activity. A Claude `assistant` or `stream_event` message is a subagent's when its `parent_tool_use_id` is a string. A Codex item belongs to another thread when a thread is open and the notification's `threadId` names a different one. Its asks and approvals still reach the reader.

## Claude stream-json

[`claudewire.ts`](../extension/src/claudewire.ts) uses the [launch flags](agent-launches.md#agent-launch-commands). Control replies share stdout with turn events. Match replies by request ID and expire unanswered controls. Seed resumed session identity before output arrives.

Claude permission and `AskUserQuestion` requests require stdio permission routing. Question answers allow the tool request with an answers map keyed by question text. Denials include the reader's reason.

Classify completed assistant messages, not partial deltas. [`claudewire.ts`](../extension/src/claudewire.ts) owns response and Activity projection. JPEG, PNG, GIF, and WebP become base64 image blocks. PDFs become document blocks, and text media types become UTF-8 documents. Reject other binary types before acceptance. Base64 stays inside the wire envelope, outside saved prompt box state and webview messages.

Local command results carry `num_turns: 0` and null `stop_reason`. Model work reports positive turns. Keep local command settlement separate from model completion. [Timeline parsing](timeline.md#shared-turn-model) owns whether recorded command scaffolding opens or withdraws a turn.

Claude uses `interrupt` with `cancel_queued: true` for ordinary Stop. Canceling a reader compaction sends a plain `interrupt`. It preserves queued inputs and prompt receipts. The reply to an ordinary Stop lists in `cancelled` the UUIDs of prompts that Claude removed unread and never runs. The list can name inputs that Arc did not send. Without the list, every prompt counts as read. The reply can arrive in one chunk with the end of the turn and the idle report, so Arc handles the list before it reads the next line.

### Clear identity

`/clear` keeps the child and switches to a new transcript. The old transcript stays resumable. The CLI emits `conversation_reset`, followed by `system/init`. Read successor identity from that init. The reset's `new_conversation_id` does not name the transcript. `system/init` repeats for local commands, so only a changed session ID establishes a successor.

### Guarded receipts

Every hosted child uses `--replay-user-messages`. Guarded sends, follow-ups, and continuations carry a client UUID and start native submissions. Arc writes their text unchanged. Acceptance requires a root replay with that UUID, the same session, and matching text. The exact text always matches. A plain prompt also matches a replay that equals its text with surrounding whitespace trimmed, unless that replay is empty. Interior whitespace must match exactly. A slash prompt also matches the replay Claude rewrites its command to. The replay's command name must equal the prompt's first word, and its arguments must equal the rest of the prompt with surrounding whitespace trimmed. A replay without command arguments matches only a prompt with no text after its command. Replay frames never enter display. A guarded slash send to a busy session refuses like any other guarded send. An unguarded slash prompt waits for the turn and never goes as live input.

An idle follow-up without its replay remains unknown after a result or idle report. Live input retains its receipt window across both. Exit or 120 seconds without a matching replay leaves delivery unknown. A slash replay transfers model ownership only after root model output names that input UUID.

A launch whose command does no model work ends `succeeded` and keeps its starting session ID. The background route reports only a short ID. A command that moves the session before the first registry read therefore records the moved session ID.

Positive model turns establish participating model completion. A zero-model result with usable retained participant generations settles only those inputs. Preserve unnamed inputs and unrelated model work. Without usable correlation or local command identity, apply generic completion. Local results settle their matching command and preserve a valid delayed replay. [Native ownership](session-compaction.md#native-turn-and-compaction-contracts) defines host attribution.

## Claude Remote Control

`remote_control` sends an `enabled` boolean and starts no turn. Require `remote_control_available: true` in initialize. Ignore auto-enable fields. The Prompt box and `arc send ID /rc` both use the toggle. The toggle reuses this window's Claude child. From the Prompt box, it starts one through normal session startup when none is live, without a check for other writers. For a CLI request, the window [checks other writers](window-channel.md#remote-control) before a start. Recorded sessions resume in their recorded working directory. New drafts retain a provisional child and their selected setup until the first local or remote input adopts their identity. Startup sends no user prompt. From the Prompt box, refuse fixed read-only policies before other eligibility checks. Archived sessions refuse Remote Control until the reader unarchives them. Send the toggle to agent runs like any other child.

Enable replies carry `session_url`, `connect_url`, `bridge_epoch`, and `bridge_session_id`. Retain the epoch for failure matching. Bridge identity never replaces local identity. Disable replies carry no fields. Errors retain prior state. [Prompt delivery](prompt-delivery.md#local-controls) owns link presentation.

A control timeout retains the request ID and becomes uncertain. A late reply settles it. Refuse further toggles while pending or uncertain. Never retry automatically.

`bridge_state` failures `failed` and `policy_disabled` disconnect unless both epochs exist and differ. Retain failures received during pending or uncertain toggles. Apply that epoch check against a later successful enable reply. Ignore other bridge states. Close sets off and ignores late replies. Remote prompts and permission answers use ordinary stream events.

## Codex Remote Control

`/remote-control` or `/rc` in the Prompt box toggles Codex Remote Control for the session's own app-server. `arc send ID /rc` refuses a Codex session. Arc sends no enable below Codex 0.179.0, with an unreadable version, or without a ChatGPT account in `account/read`. Arc refuses to connect a new thread that has had no turn, because Codex saves an unnamed thread with its first turn and the ChatGPT app lists only saved threads. That covers a new session, and the session after `/clear` or `/new`. A turn that another client starts counts. The window remembers such a session after its app-server ends, until one of its app-servers sees a turn of that session or resumes the session with one. Codex also saves a named thread without a turn. Arc does not refuse a running session that was resumed, or a session that ended before a window reload, so such an empty named session can connect. A session that already holds Remote Control can always disconnect.

- Every `remoteControl/enable` and `remoteControl/disable` carries `ephemeral: true`. Without it, Codex saves the setting for every later app-server with Arc's client name.
- An enable waits 20 seconds for `connected`. An `errored` status in that time is not final, and it gives no reason. At the deadline Arc sends a disable, and the notification differs when Codex reported `errored`. A refused enable also ends with a disable.
- A disable without an answer in 15 seconds leaves the state `uncertain`. A disable at the connection deadline that Codex refuses does the same. The successful answer to any disable of that connection settles it, and so does a `disabled` status, also while another disable waits for its answer. A late refusal leaves it uncertain. Another toggle sends another disable. An answer that belongs to an earlier connection changes nothing.
- After it connects, `errored` and `connecting` mark the connection as reconnecting, and Codex retries by itself. A `disabled` status that Arc did not request ends the connection.
- A `connecting` or `connected` status while Arc's state is off gets one disable, on any Codex version.
- Arc reads `remoteControl/client/list` for a phone or a tablet. A listed phone or tablet means paired. When every listed client has another type, or the list is empty, Arc requests a pairing code. The code appears only in the notification. Any other answer leaves the pairing unknown. The connection stays on in each case.
- One window runs the Codex toggles of its sessions one at a time. A second toggle in the same session answers at once with the direction of the change that runs or waits, and does nothing else. In a session whose app-server is still opening, it answers after the opening. A toggle in a session that is disconnecting, because another session takes the connection, answers the same way. A toggle sent to a running app-server ends when that app-server ends, and starts no other. Codex allows one connected app-server for the environment that all Arc app-servers share.
- A session that connects first takes the connection from the other holders that Arc can reach. It does so after the version and account checks and directly before the enable, so a session that fails those checks takes nothing.
  - Another Codex session of the window disconnects first, and its Remote Control item disappears without a notification. When that disconnect gets no answer or a refusal, the toggle returns that result and sends no enable.
  - The [background service](#codex-background-service) of the Codex terminal turns off next.
  - Arc cannot release a connection that another Arc window or the ChatGPT desktop app holds.
- A command keeps the direction it had when Arc accepted it, or when it left the queue. Sent while Remote Control is on or uncertain, it only disconnects, and it reports off when nothing is left to disconnect. Sent while Remote Control is changing, it only reports the direction of the change, or the state when the change has ended by then. Sent while Remote Control is off, it only connects, and it reports the state when Remote Control is no longer off.
- `/clear` keeps the connection, and the Remote Control item follows the new session.
- A prompt from another client while Remote Control is on counts as the reader's input and ends a keepalive loop.

### Codex background service

The Codex terminal can keep its sessions in a background service, which is one app-server with its own Remote Control. Arc turns that Remote Control off when a session connects, and on again when no Codex session of the window holds the connection. The phone cannot reach the terminal's sessions in between. Those sessions keep running. [`codexservice.ts`](../extension/src/codexservice.ts) owns the exchange.

- Arc runs `codex app-server daemon version`, then `codex app-server proxy --sock PATH`, with the command, leading arguments, environment, and folder of the connecting Codex child. The proxy carries JSON-RPC in WebSocket text frames. Each exchange repeats the check, and the check and the requests together have 5 seconds.
- The check needs a `backend` and a `socketPath` in the version reply. On macOS and Linux, the path must also be a symbolic link whose target is named after the SHA-256 of the path. A socket that SSH forwards to the path fails that check. Windows has no such link, and Arc skips it there.
- Arc reads the version from the service's `initialize` reply and sends no Remote Control request below Codex 0.179.0 or with an unreadable version.
- Arc sends a disable when `remoteControl/status/read` answers a status other than `disabled`. Without an answer or without a text status, it sends none. Every disable and enable carries `ephemeral: true`, so the saved setting does not change. A refused disable takes nothing. After an unanswered one, Arc still gives the service back.
- The enable follows a disconnect, a failed connection, a connection that Codex ends, and the end of the app-server. A move between two sessions of the window sends none in between, and neither does a session whose state is `uncertain`. Arc sends none when the check reports another `socketPath` than the one it turned off. It reads the saved setting directly before the enable, within the 5 seconds, and sends none when that setting was on at the first disable and is off by then. An enable that fails is not sent again.
- A closing window starts the enable together with closing its children and waits for it at most 2 seconds. After a crash, or when the service answers too late, the service's Remote Control stays off until the service restarts with its saved setting on or the reader turns it on in the terminal.
- Without an answer from the service, the session still tries to connect.

A paired phone can open every saved Codex session that no other process holds, and it can start sessions. Arc's fixed read-only permissions do not apply to those sessions. A session that the phone starts inherits the app-server's `ARC_*` environment and ends when Arc closes that app-server.

## Claude fast mode

`apply_flag_settings` with `fastMode` sets the speed of the process from its next turn. Arc sends it after `initialize` and never as a launch setting, because a launch with `fastMode` and no `--model` can start on another model. A session without a saved speed sends nothing. A rejected Fast fails the opening. A rejected Standard fails it too, unless the process reported `fast_mode_state: "off"` when it initialized. A new process receives Fast only when Arc knows its launch model and that model is the one Fast was chosen on. That launch passes the saved model as `--model`, with the window of the model it would otherwise start on. Otherwise the process receives Standard.

The CLI reports `fast_mode_state: "on"` until its background account check answers. Arc's check applies the setting on an idle process, then repeats `initialize` for one second. A `fast_mode_disabled_reason` other than `pending` refuses at once. After that second, the last answer decides: `on` without a reason accepts, and `pending` refuses. A slow account check can therefore accept wrongly. Only a turn's recorded speed shows that it ran fast.

A toggle writes the session settings store first, then sets the running process. A failed write sends nothing. A process that does not accept the saved speed is retired, and the next prompt starts from the store.

## Codex app-server

[`codexwire.ts`](../extension/src/codexwire.ts) translates JSON-RPC over stdio. Server requests contain a method and `id`. ID `0` is valid. Notifications have no request ID.

Start or resume establishes the thread. `turn/start` acceptance establishes prompt delivery and supplies the authoritative active turn ID. Stop waits for a pending start response, then interrupts the owning thread and oldest unfinished turn. Submissions with one server turn ID finish together. Late completions cannot disarm newer turns.

Clear and `/new` start a thread with current settings. `/new` passes its optional same-line name to `thread/name/set`. The session event carries the predecessor ID for reset ownership. Another client's exclusive rollout writer requires continuation through a fork. Send subsequent input to the returned thread.

File approvals name an item ID, without paths. Join the active `fileChange` item and republish an ask when details arrive later. Two requests can name one item, so each ask ID contains the item ID and the server request ID. `toolUseId` holds the item ID alone. Answer with the original server request ID. Live changes are arrays, while saved rollout changes are object maps.

[`codexwire.ts`](../extension/src/codexwire.ts) owns text, Activity, and reasoning-summary projection. [Asynchronous messages](question-recovery.md#codex-asynchronous-questions) follow separate answer rules.

Images use `localImage`. Other files use `mention` with display name and staged path. Requests contain paths and metadata, never file bytes. Check the saved SHA-256 digest before delivery. Retain staged files until the turn ends.

### A second client on a Codex child

Every Codex app-server starts with `CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED=1`, which keeps Codex Remote Control off whatever preference Codex saved. A child counts as shared from the first `connected` status, in a `remoteControl/status/changed` notification or in the reply to an enable, until it closes. Arc sends a `clientUserMessageId` with every `turn/start` and `turn/steer` on every child. The other rules in this section apply only to a shared child.

- `CodexWire` reads the parent of each other thread through `thread/read` without turns. A chain of parents that reaches the session's thread belongs to a subagent. Messages of an unread thread wait in order for the answer.
- Every item, turn, and server request of another session's thread is ignored, and Arc answers none of its requests. After a failed read or 10 seconds without an answer, the thread's approvals and questions show and everything else from it is ignored. The thread's next server request reads the parent again. A shown request closes without an answer when that read finds another session. Until a read finds the session's own subagent, the ask is marked `unconfirmed`, and only the reader's choice on its card answers it. Sending a prompt or `/clear` sends it no answer. `mcpServer/startupStatus/updated` applies only without a thread ID, for the session's thread, or for a known subagent.
- `serverRequest/resolved` closes the ask with that request ID. An approval closes with the outcome `unknown`. A question leaves the panel at once and shows no recovery card until its outcome is known or its process exits. A new item in the question's turn gives `answered`. A turn start in its thread or the ending of its own turn, before or after the closure, gives `unknown`, so [question recovery](question-recovery.md) can offer it again. Other messages decide nothing. `/clear` closes the old thread's requests without an answer. The old thread, and each subagent that Arc has already tried to identify, then belong to another session, even when a read fails.
- A running turn that no prompt or compaction of Arc owns emits `foreignTurn` and keeps the session busy. The decision waits while an Arc prompt or compaction has no turn ID, unless a user message from another client shows whose turn it is during a compaction. A compaction without a trace ID takes a turn only when the turn shows a `contextCompaction` item. Stop interrupts that turn after Arc's own turns and compactions.
- A user message of the session's thread without a `clientUserMessageId` that Arc sent emits `foreignPrompt`.

### Explicit Codex service tiers

Arc sends an explicit tier when it starts, resumes, or forks a thread and on later turns. It checks the model catalog that the child reports. A dated model ID takes its model's catalog entry, and a deployed ID only an entry that names its deployment, by the rule in `fastModelChoice` of `view/model-picks.ts` that the check without a running child also uses. `serviceTiers` takes precedence over the legacy `additionalSpeedTiers` list. Legacy `fast` means `priority`. Standard `default` needs no catalog entry. Arc refuses input when the catalog does not support a requested nonstandard tier.

Opening replies must report the requested normalized value in `serviceTier`. Arc refuses before sending any prompt if the reply omits that field, sets it to null, or reports a different tier. Model changes trigger another capability check before input. Each prompt keeps one model through its capability check, submission, and acceptance. Selections made during that check apply to later prompts. Clearing the selection retains the model from the latest accepted submission in send order. A rejected submission does not replace that model. Omitted tiers require neither catalog support nor acceptance metadata.

A typed `/fast` stages its tier with the same capability check and leaves the adapter unchanged. Arc writes the session settings store first, then publishes the tier to the adapter. A failed write leaves the store and adapter unchanged. A child that cannot adopt a saved tier is retired and refuses later input, and the next prompt starts from the store. The command writes no Codex configuration and sends no terminal-command request. Arc reads speed evidence from the `serviceTier` of a thread reply, `config/read`'s `service_tier`, and `configRequirements/read`'s `models.newThread.serviceTier`. Arc accepts this evidence at Codex 0.167.0 and later, separately from the model and effort floor. Two different named speeds conflict. `model/list` supplies each model's canonical `serviceTiers` capability. A model without a reported list has unknown support, and an explicit empty list offers none. Without a running child, Arc selects Fast only when the catalog that the prompt box holds names it in a reported list. That catalog is this run's answer, or the catalog an earlier run saved until an answer arrives. Standard needs no list. The check applies to the model of the next launch, read after earlier settings changes for the session finish. The model is the selection that launch requests, then the session's confirmed model, then the default.

### Guarded input

Live input uses `turn/steer` with exactly one eligible running root and its expected turn ID. Acceptance requires the same returned ID. It creates no submission or completion owner. Ambiguous roots block it, and so do the compaction states in [Session compaction](session-compaction.md). Uncertain writes stay unknown and never enter the queue automatically.

A guarded follow-up requires its own `turn/start` acceptance. A returned ID known before writing, or held by another pending start, identifies shared work. Its outcome stays unknown and its assignment becomes stale. Post-write errors also stay unknown. Unanswered compaction withholds idle evidence until its late turn ends.

## Session rename

Each provider persists names. Arc never edits transcript records, title files, or indexes. Serialize renames per session through [`agenthost.ts`](../extension/src/agenthost.ts). Renames start no model turn. A Claude control rename applies while a turn runs. Typed `/rename` waits because the CLI reads it after the turn ends.

Claude uses `rename_session` with the resolved session ID and `source: host`. A different current session, unanswered control, or provider refusal fails the rename. Late replies settle nothing. An existing rename also requires the whole saved `<transcript directory>/<session id>/custom-title.json` value to match. Claude can report success without saving it.

Read at most 4 KiB of that sidecar. Initial naming also accepts the newest complete matching `custom-title` in a 16 KiB transcript tail, ahead of the sidecar. Check at most six times, 50 ms apart, only during renaming. Initial confirmation requires the accepted transcript. Its cwd establishes membership, or an exact project slug when cwd is missing. Multiple matches refuse confirmation.

Codex uses `thread/name/set`, including typed `/rename`, and returns provider refusals. Initial naming persists an activation-owned operation before launch acknowledgment. Only an exact-session empty-rollout refusal permits recovery. Qualified metadata changes wake at most 40 requests, independently of panel visibility and catalog admission. Each keeps its provider control deadline. Other naming failures retain launch acceptance.

Persist requested and confirmed initial-name states separately, outside browser state. Save a possible-write marker before provider submission. Reload cancels proven-unsent operations and retains possible writes as uncertain, without replay. Reader renames synchronously supersede pending initial names. `InitialNameOperation` in [`sessionrename.ts`](../extension/src/sessionrename.ts) owns title comparisons. [`PanelHost`](../extension/src/panelhost.ts) cancels an initial name when the session is archived, leaves the panel scope, or the panel is disposed. [`AgentHost`](../extension/src/agenthost.ts) orders initial and explicit renames.

Without a live child, Claude resumes in the recorded directory and sends only the rename control. Codex handshakes and sends only `thread/name/set`, without opening the thread. Both rename-only children close afterward, including on failure.

If a Claude session asks the CLI to change its own custom name, Arc refuses when the window has no live child for it. The refusal ends with the exact `/rename NAME` command. Arc reads the newest custom title in the last 16 KiB of the transcript. A blank title clears the name. If the tail supplies no title, Arc uses the panel's last known custom name. A stale requester environment can trigger this refusal for a stopped session. Arc cannot tell whether another Claude session is live in a terminal. A terminal session can restore its earlier name after Arc confirms a rename. This also applies when the requesting session's earlier title lies outside the transcript tail and the panel still holds older name state.

## Child ownership and shutdown

[`AgentHost`](../extension/src/agenthost.ts) serializes openings by host key and provider session ID. Replacement and rename-only writers wait for confirmed prior exit, including IDs adopted under fresh keys. Termination requests do not release that barrier. Disposal refuses pending and later openings.

Arc publishes restored archive membership at startup, every later change, and an empty set after a workspace clears. `AgentHost` acts only on complete sets. Arc includes each archived provisional draft's provider session identity in that set. Idle and archive retirement wait for the latest turn-end usage and MCP reads from [`extension.ts`](../extension/src/extension.ts). Prompt and control activity must hold a lease before work. [`AgentHost`](../extension/src/agenthost.ts) owns eligibility, generations, and the `arc.agentIdleMinutes` timer.

Identified background launches hold idle and targeted retirement until identified terminal completion. Claude sends a `task_notification` system message at each task end. A root task end releases its launch from that message, or from a user record of the notice, which Claude replays when it absorbs the notice during a turn. A system message releases a launch only with a `completed`, `failed` or `stopped` status. When it names no tool call, its task ID identifies the launch. An end that contradicts the task or tool ID of a recorded launch releases nothing, and so does the end of a subagent's own task. After `/clear`, an end under the new session ID releases the launch of the earlier session. A launch whose tool call returns an error before a task starts ends at that error result. A later transcript read of the session that the process currently runs does not reopen an ended launch. Missing reads, source replacement, later turns, display expiry, and unknown notices never release those launch holds. Stop itself releases none either. A background command continues after Stop and keeps its hold until it ends. When a subagent ends at Stop, Claude's message for that end releases its launch. Unresolved work retains its child until the reader archives the session. Archive retirement ignores this hold, so a background job that the session still runs can end with its child. A targeted retirement that waits on that child resolves after the child's exit is confirmed. Archive retirement past this hold closes the open launches of every session that the child ran, including a session that `/clear` replaced, until the window reloads. A resumed child and a later transcript read do not reopen them. A launch that the resumed session starts holds its child. A task ID that was not open at that close also holds its child, under a reused tool ID or from a foreground call.

Arc launches Claude with `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING=0`, so Claude reports idle when its own turn ends while background subagents or workflows still run. Claude sends `background_tasks_changed` with its complete list of open background tasks at each change. A listed task holds idle and targeted retirement in addition to the launch holds, which covers a subagent that a message resumed. Claude empties the list before it reports the turn that reads the last result. The list hold therefore continues until the next idle or running report or turn end, or for five seconds when none arrives. The exit of the child ends it. Archive retirement ignores the list hold too.

Remote Control states except off prevent unarchived idle retirement. Returning off starts a fresh idle window. Archive, targeted retirement, and shutdown ignore that Remote Control hold. When Arc replaces or retires a child in a running window, it closes the child's input and sends `SIGTERM` after the grace period if the child still runs. When a window closes or reloads, Arc closes the input of each child that its agent host started. On macOS and Linux it then sends `SIGTERM` at once to each of those children that still runs, busy or idle. On Windows it sends no signal at that moment, and Windows ends the children with the extension host. Arc never signals processes the child started.

Deactivation closes the agent children before VS Code disposes the panel, so the panel host can save a stop record for each busy child that closes. [Turns that Arc stopped](timeline.md#turns-that-arc-stopped) states when a record applies.

Changing a draft setup, abandoning a draft, or closing the last panel retires retained draft children. Retirement preserves saved identity and accepted settings for resume.

Agent-wide permission and MCP changes lease every target before the first await. MCP leases last through the final status read. Build replacement settings after prior exit. Preserve provisional draft settings during publication. A fork stores its accepted profile under the returned identity. [Catalogs and applied defaults](session-setup.md#catalogs-and-applied-defaults) owns draft profile acceptance.

## Settings and control reads

Claude changes models through controls, but effort uses `/effort <level>`. Book its local command turn before writing. During a Claude turn, hold the latest pick for each setting. Send the model control first and the effort command second when the turn ends. An accepted Stop also releases both picks. A settings change that needs a lease leaves its choice for the next launch when retirement is pending. Prompts sent after a model pick wait for the control to settle. During a turn that still takes input, a held effort alone lets an ordinary prompt join that turn. Any other prompt follows the held picks, including one sent after Stop and before Claude answers Stop. Drop unavailable levels and clear the child's held pick. The previous applied level stays until another command applies. Read applied effort from the next assistant record. Codex sends model and effort with the next turn and confirms them through its rollout.

Codex approval policy, reviewer, and sandbox are separate fields. `on-request` still asks the reader without the automatic reviewer. Match all three fields before displaying a preset. Translate thread-start and turn-start sandbox spellings. Custom combinations retain both approval behavior and access boundary.

An empty permission value means no Arc override. A live selection retires every child for that agent before subsequent input. Claude then omits `--permission-mode`. Codex omits `approvalPolicy`, `approvalsReviewer`, and `sandbox` on starts and turns. Each provider applies its configuration and policy. Configuration reads for [session tools](native-skills.md#checks-before-startup-and-input) and [metadata discovery](session-setup.md#catalogs-and-applied-defaults) remain separate from permission overrides.

[`composerview.ts`](../extension/src/composerview.ts) owns permission-control projection and setup inheritance.

### Account reads

Usage and rate limits are provider snapshots, separate from local turn totals. Claude account resets use ISO timestamps. Live rate-limit resets use Unix seconds. The monthly money cap has no reset. Idle children cannot read another process's response headers. Claude's usage response reports `max` for both the Max and Ultra plans. Persist live reset windows in workspace state until their reset times pass. Codex model-bucket names remain part of limit identity, separate from account aggregates.

Serialize account reads per agent. Share requests only for the same session or draft MCP owner. Start selected-owner reads in its recorded directory. Codex caches account eligibility per process. An explicit `refresh` rediscovers eligibility before supported managed-auth renewal. Fresh idle children also renew on supported explicit reads. Long-lived children retain their opening credentials.

Command discovery runs independently of account scheduling. Wire events and idle answers distinguish successful, failed, and unanswered command discovery. Built-in fallback entries do not establish a successful skill read. [Prompt entries](prompt-entries.md#prompt-entries) owns catalog scope and recovery.

An explicit `refresh` uses any eligible idle child, regardless of the selected session. When all children work, account reads wait without interrupting them or changing active authentication. Discovery revisions reject obsolete replies. Source identities reject obsolete notifications. Rejected usage admission does not invalidate model catalogs. [`extension.ts`](../extension/src/extension.ts) owns idle-source selection.

Explicit attempts have a 120-second deadline from acceptance, including queue and busy waits. Expired attempts cannot dispatch unsent reads. Sent reads retain ownership until settlement. Retry joins them without another authentication renewal. Late supported readings update figures without changing expired outcomes.

Account-read ownership and deadlines remain independent of catalogs, commands, and MCP reads. Older catalog completions cannot release newer reads. `UsageReadQueue` in [`agenthost.ts`](../extension/src/agenthost.ts) owns attempt settlement. Model catalogs must follow every `nextCursor` under `data`.

## Hosted read-only launches

[`launchpolicy.ts`](../extension/src/launchpolicy.ts) defines restrictions. [`launchpolicystore.ts`](../extension/src/launchpolicystore.ts) persists them per session in shared Arc storage, without eviction. Editor windows sharing an Arc home share policies. Unreadable restrictions block continuation. Apply live restrictions during opening and persist successor restrictions before moving panel ownership. Clear, fork, replacement, follow-ups, and permission changes must retain them. Agent-wide permission picks refuse before changing defaults or retiring a restricted child.

Codex starts, resumes, forks, and turns with approval `never`, reviewer `user`, and a read-only sandbox. Threads use `read-only`, while turns use `readOnly`. Provider rejection prevents input. The sandbox denies filesystem writes and establishes no denial of external MCP effects.

Claude disables permission prompts, user/project/local setting sources, and hooks. It isolates MCP configuration and allows Read, Grep, and Glob. [`claudeReadOnlyArgs`](../extension/src/launchpolicy.ts) owns the complete denied tool and git-command lists. Plain read-only launches deny PowerShell. Bash uses auto mode on supported models and `dontAsk` otherwise. Auto mode can approve shell writes, so Claude provides no filesystem immutability guarantee. A Remote Control client can change the permission mode of a running child. Claude refuses `bypassPermissions` because the launch omits `--dangerously-skip-permissions`. A switch from `dontAsk` to `acceptEdits` lets Bash write files. [Claude Remote Control](#claude-remote-control) refuses these children.

Git denials cover exact verbs and arguments, optional `-C` directories, argument-bearing branch/notes/remote/tag operations, and `--output`. Keep the generated rules with their source lists. [Policy tests](../extension/src/launchpolicy.test.ts) cover isolated permissions and exact MCP reads.

Exact MCP launches use `dontAsk`, deny both shells, and accept exact tool names without wildcards. Copy selected definitions from user, project, and local configurations, with local then project then user precedence. Project `.mcp.json` comes from the enclosing Git root, or launch directory outside Git. User/local `.claude.json` comes from `CLAUDE_CONFIG_DIR`, or the home directory. Each file has a four MiB limit. Oversized files or missing definitions prevent launch. Exclude inherited grants, hooks, plugin servers, and claude.ai connectors.

## Restricted successor contracts

Restricted clear and Codex fork exclusively create `launch-policies/pending-clear.json` at the transport's pre-write boundary. Admit one operation per Arc home. Only positive refusal before attempted input cancels a matching reservation while its child stays current and live. Unknown attempted input retains the marker. Generic Codex RPC errors retain it because they do not prove noncreation.

The marker blocks continuation without saved policies across windows and restarts. It also blocks further restricted clears and Codex forks. Saved-policy sessions, fresh launches, held children, ordinary live events, and permission inspection retain their existing policies or behavior.

Confirmation requires the owning child's token and instance, a distinct successor, and identical saved policies. Claude confirms through `init`, excluding intermediate reset identity. Codex confirms its session event after policy persistence. Save or confirmation failure retains the marker without expiry. A later Claude `init` from the same child retries. Successful recovery replays its deferred panel transition.

Child exit removes local confirmation authority and the deferred transition, preserving durable refusal. Stale output and replacement children cannot confirm. Resume the saved source with its exact policy, or start fresh. Saving that policy under a successor permits only that successor's continuation. It does not unblock unrelated identities. Transcript absence and timestamps never establish non-delivery. Policy lookup reads one bounded file. Continuation checks the marker only without a saved policy and scans no other sessions.

## Failure interpretation

Both adapters recognize interruption before classifying provider failure records. A nonzero command exit is failed activity, without necessarily failing its turn. Preserve Codex causes supplied as strings, message objects, or turn errors. Launch, handshake, control, and prompt deadlines remain separate so failures identify the relevant action.

Claude Code's background host runs each `claude --bg` session. A second Claude process that resumes one of those sessions exits with code 1 before it answers the opening exchange. Its stderr says that the session is running in the background. Arc therefore cannot open its own child for such a session. When Arc's Claude child closes before the operation that opened it, `AgentHost.withSessionActivity` names `claude attach` and `claude stop` if that stderr says so. Otherwise it reads the first 1 MiB of the session's transcript through the `recoverySource` port. A top-level `sessionKind: 'bg'` record there adds the same commands as a condition. The closed-session refusal adds the conditional commands when the Claude transcript contains that record. The commands take the 8-character short id that `claude --bg` prints, and `claude stop` refuses the full session id. A session stopped with `claude stop` keeps `sessionKind: 'bg'` in its transcript, so that record alone does not show that the background host holds the session.

Before a send opens Claude, Arc reads `claude agents --json` through the selected launch command, with a ten-second deadline. Before first input, Arc waits up to ten seconds for the registry to identify Arc's child as the only interactive process for the session. Failed or ambiguous reads refuse. An interactive row without a session ID is ambiguous when its folder matches the target's physical folder or Arc cannot compare them. A wrapper that hides the child's PID also causes a refusal. Claude's background host refuses the resume. A terminal can still open the transcript between the last read and the write. Codex enforces exclusive writing when Arc resumes the thread.

## Automatic resume after an API error

[`apierrorresume.ts`](../extension/src/apierrorresume.ts) resumes a Claude session that stopped on a temporary API error. When a request fails, Claude Code writes an assistant record with `isApiErrorMessage: true` and ends the turn.

`PanelProvider.apiErrorCandidates` decides which sessions qualify. A session qualifies when it is a Claude main transcript with a recorded working directory, and its transcript changed in the last six hours. Its newest turn must have failed. This workspace must have started it, launched it as an agent run, or recorded a reader prompt to it. It must not be archived, running in this window, or waiting on a question. It must have no queued prompt, prompt in flight, unresolved delivery, or pending control. A dispatched session never qualifies, even when this workspace started it or launched it as an agent run, because its dispatching parent already received the failed result and can redo the work. Arc recognizes a dispatched session by its dispatching parent in discovery or by a dispatch that this window hosts. After a reload, only discovery recognizes it. Native subagent transcripts never qualify. Every session list refresh runs a check, and a timer runs one more when the next resume is due.

The check reads the last 256 KiB of the transcript. Only the final user or assistant record counts. When the final line does not parse, the check treats the record as still being written and sends nothing. When that record is an API error, `classifyApiError` reads its `error` type, its `apiErrorStatus`, and its text. A permanent signal wins over a temporary one. Permanent signals include authentication, invalid requests, rate and usage limits, billing, a missing model, and a response past its output limit. Temporary signals include a connection, SSL or TLS, timeout, overload, or `API Error: 5xx` error. An error that matches neither list is never resumed.

Each resume waits 2, 8, or 32 minutes after its error record. The distinct resume prompts after the newest model answer count toward a limit of 3. Arc counts them in the transcript by record `uuid`, so a reloaded window counts the same resumes. When the last 256 KiB do not reach back to the newest model answer, the count is incomplete and Arc sends nothing. After the limit, the session stays stopped on an API error with the error row on its turn card, and a warning names the session and the error text. Arc leaves an error older than six hours alone.

Just before each delivery, Arc checks again that the session qualifies. It then sends a short prompt to the same session through `onSendPrompt`. When a live child in this window holds the session, the prompt goes to that child. Otherwise Arc opens `claude --resume` with that session id and the session's saved launch settings. A `claude --bg` session refuses that second process, so Arc attempts the resume and shows the refusal.

Each window remembers which error records it resumed or reported, and sends one resume per error record. Arc keeps that history only in memory. If a resume fails, the window warns once with the failure text and leaves that error alone until a reload. After reloading, a window can try a refused resume again and warns again when the session already reached the limit. If a session qualifies in two workspaces, each window can send a resume for the same error.

The resume prompt opens a new turn. When the prompt cache expired before it, the session's cache expiry count includes that return, as for any return after the cache lifetime.

A native subagent that stops on an API error is outside this check. The parent's turn card shows the subagent as failed from the parent's task notice.

## Verification

Use `claudewire.test.ts` and `codexwire.test.ts` for translation, and `agenthost.test.ts` for child ownership and races. Use `transcript.test.ts` and `codex.test.ts` for disk interpretation.
