# Arc CLI reference

Use the [CLI guide](cli.md) for runnable examples. Run `arc COMMAND --help` for complete option syntax.

## Invocation

`--version` prints the package version and twelve-character source commit, such as `0.1.0 (abcdef123456)`, from embedded metadata. It needs neither Git nor the source folder. Changed source adds `-dirty` inside the parentheses. Unavailable identity prints `unknown`. Unknown dirty state adds no marker and does not establish a clean checkout.

`--version` takes precedence over every argument. No arguments, `help`, and `--help` print the overview. Command help supports nested commands. Help reads no stdin and performs no window discovery, network access, or filesystem mutations.

## Windows

`windows --json` returns `version: 1`, `windows`, `complete`, and optional `diagnostics`. Window fields include `hostId`, `pid`, `version`, `folders`, `scopeReady`, `panelReady`, `panelVisible`, and optional authenticated `capabilities`. Legacy windows omit capabilities. Folderless windows have no folders. Output excludes channel addresses and tokens.

Human output names panel visibility and scope readiness. Incomplete discovery retains reachable windows and exits 0. `complete: false` covers unvisited entries, denied registry access, and unavailable registered hosts.

Diagnostics report observed `ENOENT`, `EACCES`, or `EPERM`, the `registry` or `connection` stage, and an optional `hostId`. Human output names the same failures. Diagnostics exclude raw errors and authentication data. Cleaned-up registrations and closed windows leave no diagnostic. An empty incomplete listing alone establishes no permission failure. Windows bridge setup failures and pipe closures remain generic.

`ARC_HOME` selects the registry root, defaulting to `~/.arc`. [Transport and registration](window-channel.md#transport-and-registration) owns channel discovery and cleanup. Requester attribution uses `CLAUDE_CODE_SESSION_ID`, then `CODEX_THREAD_ID`, otherwise `null`. Attribution grants no authority.

The [guide's window selection rules](cli.md#windows) apply to window commands. A missing selected registration reports an unregistered window. Observed `EACCES` or `EPERM` reports local access failure. Other unavailable causes remain generic.

## Sessions

Session reads use the selected window's accepted catalog and repository scope. They never enumerate transcripts or advance discovery.

### Listing output

`sessions --json` returns `version`, `requester`, `sessions`, `complete`, `notes`, `next`, `coverage`, and `freshness`.

| Row field | Meaning |
| --- | --- |
| `source` | Fixed-length key for one transcript source. Rows sort by this key. |
| `id`, `provider`, `path` | Session identity, provider, and exact file usable by `arc cost PATH --source-only`. |
| `ambiguous` | Another source shares this session ID. |
| `name`, `setup` | Recorded name, model, and effort where accepted facts supply them. Missing values remain `null`. |
| `labels`, `pinned`, `archived` | Reader metadata. Labels include their source. |
| `runStatus`, `attention`, `lastActivity` | Observed activity and attention, independent of reader review and archive eligibility. |
| `parent`, `agentRun` | Reader-started, dispatched, or subagent relationships and classification. |
| `facts` | `current`, `stale`, or `unparsed` metadata. |
| `truncated` | Fields shortened or emptied to fit output limits. |

Pages default to at most 128 rows and stay below 48 KiB and the window's full reply allowance. `--limit` accepts 1 through 128. Transcript appends do not reorder rows. Each page samples facts when served. New sources after the cursor can appear on later pages.

Pass `next` unchanged to `--cursor` with the same window, query, and limit. Modified or expired cursors refuse. Window reloads and scope changes require restarting without a cursor. An unavailable catalog or channel timeout leaves the cursor valid for retry. Only a first page returns an empty listing for an unavailable catalog.

| Field | Contract |
| --- | --- |
| `coverage: complete` | Every page so far reads a complete catalog, with no source before the cursor added, removed, or replaced. |
| `coverage: incomplete` | Catalog or source identity coverage is incomplete. Missing device or inode identity affects its page and later pages unless it is last. |
| `coverage: unavailable` | The window has no accepted catalog for its scope. |
| `freshness: current` | Every page so far has visible-panel observation, no pending refresh or file events, and unchanged served transcripts. |
| `freshness: stale` | At least one freshness condition fails. |
| `complete: true` | This is the last page, coverage is complete, and freshness is current. |

`facts: current` means the row's accepted revision matches its transcript and metadata. Cumulative stale freshness does not invalidate it. Complete traversal does not establish parsed row metadata. Notes contain no session IDs.

`id`, `path`, `setup.model`, `setup.effort`, `parent.id`, and `labels` each have a 4 KiB serialized cap. Names share that cap but shorten instead of becoming `null`. Other oversized fields become `null`. Oversized rows retain only `source`, `provider`, and fixed-size facts. Window metadata that prevents even a minimal row produces an explicit error.

### Queries

`sessions --query` filters catalog sources before row and byte limits. The [guide](cli.md#sessions) lists admitted predicates. Queries accept at most 200 characters. Repeat the exact query on every page. Changing or omitting it refuses the cursor. Retrieval reads catalog identity and cached reader metadata without scanning transcripts or marking turns read.

Unavailable agent-run identity matches neither positive nor negated predicates and makes coverage incomplete. Repeated, missing, malformed, and oversized arguments fail before application.

### Run status and attention

Run status uses `running`, `waiting`, `subagents`, `background`, `done`, `stopped`, `interrupted`, `failed`, `none`, and `unknown`.

A completed, failed, or interrupted turn reports `subagents` while a background subagent it launched has no close record. It reports `background` for an unended background command under one hour old. Subagents take precedence. Claude sessions without turns also report `background` when accepted command evidence lacks qualified process closure.

A process end recorded or observed after the turn starts preserves the turn's own status. Without that evidence, closed subagents or older commands leave a done turn `unknown`. A closed subagent can resume work visible only in its own transcript. Failed and interrupted turns retain their status in that case.

An unfinished turn without live running evidence or process closure reports `unknown`. It becomes `stopped` one hour after its last assistant activity. Without a readable end time, it stays `unknown`.

Claude reports `none` with current whole-file metadata, known empty turn starts, no outcome, and no live, waiting, or background work. Attention uses `input`, `unread`, `running`, `idle`, and `unknown`. Hidden panels report unknown live attention.

### Turn reads

`session --json` returns `version`, `requester`, `id`, `provider`, `state`, `turns`, `subagentContext`, `partial`, `readByteLimit`, `questions`, and `notes`. Eligible replies also supply `observation` for follow-ups and `readObservation` for read acknowledgments.

`questions` contains `state` and `items`. Its state is `current`, `partial`, or `unavailable`. Each nonsecret question supplies `id`, `question`, and offered `options` with `label` and `description`. Questions come from the live child independently of bounded turn history. Missing live state reports unavailable. The response allowance excludes excess questions and reports partial coverage. Readable output includes the same question identities and options.

The `subagentContext` object estimates how much text from subagents is in the current context. Its `tokens` field estimates from UTF-8 size, at approximately 2.79 bytes per token for Claude and four for Codex. `share` divides `tokens` by the recorded current context. It is `null` when that context is unknown. A share above 1 stays as computed.

`partial` is `true` when the read cannot reach every result the estimate covers. `tokens` is `0` when the read shows no subagent result. The whole `subagentContext` field is `null` when the read returns no current turns.

Each bounded read qualifies the selected accepted source's current opening without advancing discovery. Valid growth remains readable. Unknown membership, competing sources, replacement, changed opening identity or working directory, and unavailable qualification refuse the read. A source change during qualification or parsing returns no turns. Notes identify the failed condition. Qualification reads at most 128 KiB of a Codex opening, so the read refuses a session whose opening record is longer.

The default is five newest turns, with 1 through 20 permitted. Reads allow 512 KiB, including directory checks and Codex opening reads. A Claude directory check that [reads past its first 64 KiB](window-channel.md#accepted-catalog-reads) takes those further bytes outside that allowance. After such a check, the read takes the whole transcript when the transcript is at most 8 MiB and at most 448 KiB follow the record that names the directory. The allowance does not limit that read. Any other Claude read takes the last 448 KiB. The window's reply stays below 48 KiB and names excluded turns. Oversized turns are excluded. Exceeding the window's full reply allowance fails explicitly.

`partial` identifies bounded history. `state` is `current`, `stale`, or `unparsed`. Stale reads contain no turns. Unparsed reads do not establish empty history. Turn fields include `promptId`, `startedAt`, `endedAt`, `prompt`, `summary`, `model`, `effort`, `finished`, `interrupted`, and `error`. The command adds `link`, a [turn link](#turn-links), to each turn after the window replies, so the limit of that reply does not count it.

### Unread responses

`arc session [ID] --unread [--window ID] [--json]` reads the turns with unread cards. An agent in Arc can omit the ID to read its own session by provider and ID. A subagent inherits its parent session's identity. A named ID selects a unique accepted session in the launch window.

The command requires `ARC_WINDOW` and a launch token for a live agent session. It refuses a different `--window` before connecting and asks the caller to omit the option. A token without a live session in the launch window returns its own refusal. The command refuses use with `--turns`.

Output starts with the turn and response counts. JSON supplies `turnCount`, `responseCount`, `sessionId`, and `turns`. Each turn supplies `startedAt` in epoch milliseconds, `promptId`, `status`, `prompt`, `responses` in recorded order, and `link`, a [turn link](#turn-links). `promptId` is `null` when the turn has none. The `prompt` field carries the opening shown on the card, which can be a delegated assignment. Turns sort by start time, using file order when times match. Scheduled and running turns stay out. Stopped, interrupted, and failed turns keep their status.

Arc reads a Claude transcript or a plain or compressed Codex rollout through its size at open. A file that shrinks below its admitted size returns an error. An append during a plain read belongs to the next read. A compressed file that changes during the read or fails to decode returns an error. The command requires a runtime with a zstd decoder for compressed rollouts. It refuses decoded bodies above 512 MiB and individual records above 16 MiB after reduction. Reduction starts above 1 MiB for compressed records and above 16 MiB for plain records. Damaged records are skipped. The command returns an error if it cannot read or qualify the source. Successful output leaves read state unchanged.

### The turn at a time

`arc session [ID] --at TIME [--window ID] [--json]` reads the one turn that holds a time. `TIME` is epoch milliseconds or an ISO time with an offset or `Z`. Session selection, the launch token, the window, the file read, its limits, and the turn status follow [unread responses](#unread-responses). The command reads the whole file, so it also finds turns older than a bounded read reaches. It refuses use with `--turns` or `--unread`, and it leaves read state unchanged.

When exactly one turn holds a prompt recorded at the time, the command returns that turn, and this comes first. That turn can start later than the prompt, when it took in an earlier prompt that got no reply, or its process can have ended before the prompt. Every other time belongs to the newest turn that started at or before it, until the later of the recorded end of its process and the end of the turn. A turn with no recorded process end holds those times until the next turn starts. No turn holds such a time when two turns share that newest start.

JSON supplies `sessionId` and `turn`. The turn has the fields of an unread turn and `laterPrompts`, the prompts that arrived while it ran, oldest first. A turn with many of them keeps only the newest. Scheduled turns are included, and so is a running turn with the text recorded so far and the status `running`.

`turn` is `null` when no turn holds the time, and `reason` says why. The session has no recorded turns, the time is before the first turn, the process of the turn before the time had ended, or two or more turns have the same start. The exit code is 0.

### Turn links

A turn link is a Markdown link with the destination `arc-session:<id>#<startedAt>.<promptId>`. `startedAt` is the start of the turn in epoch milliseconds. Both IDs are percent-encoded. A malformed part after `#` makes the whole link invalid, and the panel shows its label as plain text. A press [goes to the turn](panel-navigation.md#named-session-links).

The label is the first line of the response as plain text, or else the first line of the prompt, or else `Turn`. A line of more than 80 characters is cut at the last space that leaves at most 80, or between characters when it has no space there.

`link` is `null` when the turn has no prompt ID or no recorded start, or when an ID is not a valid link target. In `arc session ID`, it is also `null` unless `ARC_WINDOW` names the selected window. [Copy Turn Link](panel-navigation.md#copy-a-turn-link) in the panel copies a link with the same destination. When a Codex turn has a recorded answer but an empty `summary`, Copy Turn Link can take the label from the answer, and `arc session ID` takes it from the prompt, so the labels can differ. Such a turn can be running or ended.

### The turn of a link

`arc session 'TURN_LINK' [--window ID] [--json]` reads the one turn that a turn link names. `TURN_LINK` is the destination of the link, which is the part in parentheses, or the whole Markdown link. The start time and the prompt ID must both match. Session selection, the launch token, the window, the file read, its limits, and the output follow [the turn at a time](#the-turn-at-a-time). When no turn matches, `turn` is `null` and `reason` says why. A Claude prompt without an answer can become part of the next turn, and then its link finds no turn while `--at START` finds the turn that took it in. The command refuses use with `--at`, `--unread`, or `--turns`, and it refuses an `arc-session:` link that names no turn.

Put the destination in single quotes in POSIX shells and PowerShell, because both expand `$` inside double quotes. At a `cmd` prompt, put it in double quotes. This is the command for POSIX shells and PowerShell:

```bash
arc session 'arc-session:SESSION_ID#START.PROMPT_ID' --json
```

Arc percent-encodes every character that would end single quotes. Arc never writes a quote, `$`, a backtick, or white space in a destination, so do not run the command with one that holds any of them.

The label of a whole Markdown link can hold characters that a shell changes or that end the quotes. In POSIX shells, put a whole link in single quotes, and pass the destination alone when the label holds a single quote. In PowerShell and `cmd`, always pass the destination alone.

## Collection

The version 1 `collect` envelope contains `window`, `selection`, `limits`, `listing`, `pages`, `rows`, `reads`, `outcomes`, and `turnRequests`.

| Field | Contract |
| --- | --- |
| `pages` | Raw replies or bounded errors, with their generation. Additive fields and notes remain intact. |
| `listing.usablePages` | Indexes accepted pages in the current generation. |
| `rows` | `{page, row}` references to usable sources. Raw rows exist only in page replies. |
| `listing` | Separate `stop`, traversal `ended`, `coverage`, `freshness`, `pageRequests`, and `generation`. |
| `outcomes` | One result per usable source when turns are requested. Each references its `rows` index and raw `reads` observations. |

Coverage and freshness remain null until the first usable page. Cursor or scope refusal restarts once, excluding abandoned rows from usable results. Timeout or unavailable reads retry once with the same cursor. Repeated cursors, malformed replies, and unknown errors stop the affected path while preserving earlier observations.

Turn outcomes use `completed`, `skipped`, or `failed` with bounded reasons. Completed collection preserves partial, stale, and unparsed replies. Null, empty, truncated, ambiguous, colliding, and over-256-character identities receive skipped outcomes. Distinct providers and paths retain distinct listing rows. Source order establishes no priority.

Turn replies retain their returned identity separately from the requested row. Matching IDs and providers do not establish physical source continuity. Read receipts remain raw data and grant no automatic acknowledgment.

[Collection options](cli.md#collect-session-data) bound request admission. Retries and abandoned requests consume those limits. At most two turn requests run concurrently. Deadline expiry permits started requests to settle. Each request waits for its answer until the deadline, but at least five and at most 20 seconds. Transport and Windows helper preparation prevent a fixed completion-time promise. Request limits establish no total host-I/O bound.

Output stays within eight MiB, with explicit outcomes and complete JSON on capacity exhaustion. Collection supplies no ranking or summary.

## Panel filter

Use one nonempty positional query, one `--query QUERY`, or `--clear`. Mixing or repeating forms refuses before transport. Replacement clears retained lens membership and sets the live filter to Custom.

ID shorthand and noncanonical `session:` values of at least eight characters require `sessionQueryShorthandV1`. Older hosts refuse those queries before transport. Quoted literals, short exact `session:` values, and canonical UUID selectors retain legacy compatibility. Unresolved prefix retrieval and application fail during incomplete or unavailable discovery. Refusal preserves the previous query and preferences.

Assignments run in admission order. Queue time, readiness, application, and persistence share a 30-second deadline. Readiness receives at most 15 seconds. Persistence receives at most 10 seconds after application, including its storage queue wait. Transport waits 35 seconds.

Expired or disconnected queued requests never apply or begin storage later. Started saves can settle after expiry and retain their ordering barrier. Storage rollback is not guaranteed. An unconfirmed application, including one superseded by Reset Panel State, reports `unknown`.

## Setups

`arc setups` prints the project, reusable setup keys, model-specific efforts, and provider permissions. It marks the primary key and unavailable setups. `(default)` means omitting that flag. The literal model alias `default` remains distinct. A project without reusable setups still offers explicit provider settings.

`--json` returns one compact object:

| Field     | Meaning                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------- |
| `version` | Output version, currently `1`.                                                                           |
| `project` | Project identity.                                                                                        |
| `primary` | Preferred setup key, omitted when absent. An unavailable current setup can remain primary.               |
| `setups`  | Reusable rows with `key`, `provider`, and optional `model`, `effort`, `permissions`, and `missingValue`. |
| `agents`  | Providers with `provider`, `models`, `permissions`, and optional `modelsPending: true`.                  |

Setup keys retain `current`, `pin:ID`, and `recent:INDEX` values. Each distinct key appears once, including a primary key hidden from the panel's recent list. Empty setup overrides are omitted. Their absence retains provider resolution without identifying a concrete model, effort, or permission preset. `missingValue` identifies the first unavailable dimension: `agent`, `model`, `effort`, or `permission`. Available rows omit it.

Each provider's `models` lists exact catalog values as `{value, efforts}`, with string-array efforts. Aliases and full model IDs remain separate values. The first occurrence of an exact model value determines its efforts. Empty model, effort, and permission strings remain selectable provider defaults. The empty model offers the union of catalog efforts. Existing unique window-suffix matches, such as `opus[1m]`, also validate.

`modelsPending: true` marks incomplete model discovery. Permissions remain listed during discovery. Starts refuse until that provider's catalog loads, including reusable rows without a missing value.

## Session writes

`arc start claude` and `arc start codex` select explicit providers. `arc run claude` and `arc run codex` launch without a window. The provider must immediately follow the command. Parent help lists these choices. Provider help lists shared flags and that provider's options.

`arc start --setup KEY` selects a saved setup. It rejects an empty key, a positional provider, model, effort, and permissions. The window checks provider-only options against the resolved setup.

Starts require a ready panel, project setup storage, and a loaded provider catalog. Unsupported settings refuse launch.

Prompt files must be regular, nonempty, and at most 48 KiB. A slash command passes to the harness unchanged. Encoded requests above the 64 KiB channel limit refuse before connection. Explicit working directories resolve from the caller's directory and use their real filesystem destination.

`--agent-run` and `--agent-run=true` classify delegated work. Omission or `--agent-run=false` retains reader ownership and Prompt box continuation. Classification accepts only literal `true` or `false` and cannot repeat. Only `--arc-dispatch` prints the dispatch receipt. Reader-owned receipts include `owned: true`.

`start` and `run` accept `--service-tier default|fast|priority|ultrafast` for Codex. Omission inherits provider settings. `default` explicitly selects standard speed, and `fast` maps to `priority`. Arc refuses empty, repeated, unknown, and non-Codex values. A setup key can combine with this flag. The window checks the setup provider. Unavailable explicit tiers refuse without switching speed. Reasoning effort remains independent.

`arc run codex` refuses an `--effort` when the saved model list names the model and does not list that effort. Codex replaces such an effort and reports success. The saved list is `models_cache.json` in the Codex home that the launch uses. The launch applies it only when `config.toml` there sets no top-level `model_catalog_json` and the provider is absent or `openai`. A missing list, a model that the list does not name, and a model with no effort list launch as asked. Under the `amazon-bedrock` and `amazon-bedrock-runtime` providers, `arc run codex` refuses `persistent`, with or without a configured catalog, and skips the saved list.

`--cache-lifetime 5m` and `--cache-lifetime 1h` set `CLAUDE_CODE_PROMPT_CACHE_TTL` for a Claude launch from `start` or `run`. The flag replaces a value in the caller's environment for `run` and in the window's environment for `start`. Other values refuse. Codex launches refuse the flag, including a `--setup` key that selects Codex. Without the flag, a Claude launch under Run by agents gets `5m` unless the environment sets the variable, and a reader-owned launch adds no lifetime of its own. See [Claude launch settings](agent-launches.md#claude-attribution-selection) for the lifetime of a writable `arc run claude` launch. A standalone receipt records the requested value in its launch context. A hosted receipt does not record it. The requested value applies to the processes that a hosted start launches. A later resume of that session, after Arc retires its process, uses the default. `cost` reports the lifetime that the transcript records.

`--read-only` retains an immutable launch policy through follow-ups, clear, resume, fork, and permission setting changes. It refuses permission overrides. Repeat `--read-tool EXACT_MCP_TOOL` for Claude read-only MCP tools. [Hosted read-only launches](agent-protocols.md#hosted-read-only-launches) define provider restrictions and filesystem guarantees.

| Result | Meaning |
| --- | --- |
| Start `accepted` or `accepted-with-errors` | Launch accepted. Includes session ID, provider, requested setup, classification, attribution, `link`, and save errors. |
| Curation `applied` | Metadata change accepted. Rejected saves produce errors. |
| Curation `dry-run` | Admission checked without writes. |
| `refused` | Request refused, with its reason. A start that the window refuses before it delivers the prompt, such as while the provider's models load, returns `refused` and no worker started. A failure after delivery began prints an `arc:` error instead. |
| `unknown` | Delivery is uncertain. Retain the request ID and original activation. |

Start JSON includes additive `metadata.labels` and `metadata.pinned` results. Their `state` is `saved` only after persistence succeeds, otherwise `uncertain`. Labels include normalized `values`, and pin state includes `value`. Requested names include `metadata.name.requested` and a `state` of `pending`, `saved`, `failed`, `cancelled`, or `uncertain`. A known naming error also includes `error`. Durable pending naming permits `accepted`. Known metadata failure produces `accepted-with-errors`. Detailed session JSON exposes retained name state after ordinary catalog admission. Catalog visibility remains eventual. The start result supplies no catalog membership or observed model evidence.

An accepted start with a session ID includes `link`, with or without `--json`. Its value is a Markdown session link labeled with the requested name, or `null`. The value is a link only when all of these hold:

- The selected window equals `ARC_WINDOW` in the CLI's environment. A start that selects a window with `--window` from a shell without `ARC_WINDOW` returns `null`.
- `--name` is given, and the name contains visible text without a line break or control character. A name of only whitespace or invisible characters returns `null`.
- The name state is not `failed`, `uncertain`, or `cancelled`, and carries no error. A `pending` name still gets a link.
- The session ID is a valid link target.

Write JSON includes `requestId` and `status`. Unknown delivery omits accepted-result and curation details. Fresh IDs use the selected `hostId` followed by a colon and caller ID. Identical-payload retries return the retained result. Conflicting payloads refuse. Arc retains no curation `dry-run` result. A retry of a dry run evaluates again, and its ID stays free for a later write. Reloads invalidate the activation. The CLI never retries writes automatically.

Forced archive replies include `evaluatedRunStatus` before membership changes, or null without a listing row. [Archive safety](cli.md#session-management) applies independently of that observation. [Child ownership and shutdown](agent-protocols.md#child-ownership-and-shutdown) define hosted process retirement.

Each activation retains at most 4,096 shared write results for starts, curation, read acknowledgments, Remote Control toggles, and queued, accepted, or unknown sends. Guarded sends separately admit at most 256 distinct IDs, including refused outcomes. Capacity never returns. Refused guarded sends preserve shared-result capacity. Exact retained retries precede capacity checks. Starts and curation consume no guarded units. Curation dry runs consume neither allowance. At the shared limit, Arc refuses a new ID for every request except a curation dry run. At the guarded limit, Arc refuses a new send ID. Each refusal lasts until the window reloads.

### Rename

`arc rename ID --name NAME [--window ID] [--request-id ID] [--json]` requires one complete scoped session ID. Arc normalizes whitespace and requires visible text within 200 UTF-16 code units after cleaning. The command has no dry run.

Text prints the confirmed name or the reason on one line. An unknown outcome also prints the request ID. JSON includes `version`, `requestId`, and `status`. Window replies include `sessionId`, `action`, and `requester`. An unknown delivery includes `window` instead of those session details.

| Status | Meaning |
| --- | --- |
| `applied` | The agent confirms the name. The reply includes `name`. |
| `refused` | Arc sends no rename to the agent. The reply includes `reason`. |
| `failed` | Arc lacks confirmation from the agent. The reply includes `reason`. The new name can still be present. |
| `unknown` | Delivery is uncertain. The reply includes `reason`. Retry only the same payload and request ID in the original activation. |

The command exits 0 when it prints a result. Invalid arguments, window selection errors, and a missing capability exit 1. Use a fresh request ID for a new attempt after `refused` or `failed`. See [session rename](agent-protocols.md#session-rename) for Claude's external-session limits.

## Follow-ups

A message through `send` requires exactly one native requester identity, from `CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`. Without `--observation` or `--answer-question`, ordinary delivery requires `agentMessageSend` capability and transmits `delivery: "auto"`. Older windows refuse before transmission. Explicit `--queue` or `-q` requires `agentMessageQueue` and omits `delivery`. Legacy requests that omit both `delivery` and `observation` use the same rules as `--queue`. They can deliver the first turn of an eligible closed session immediately.

`--answer-question QUESTION_ID` selects an explicit reader answer instead of ordinary delivery. Copy one complete question ID from `arc session --json`. The prompt file supplies the exact reader answer, including free text outside offered options. This flag cannot combine with `--queue` or `--observation`. The window requires `agentQuestionAnswer`. [Named question answers](window-channel.md#named-question-answers) owns admission, native receipt, and queue handling.

Ordinary accepted results include `delivery`: `turn` for idle prompt receipt, `steer` for exact-turn Codex acknowledgment, or `live` for Claude UUID replay. Receipt confirms neither completed work nor Claude consumption before the original turn ends. Queue admission includes `queuedSubmissionId` after durable saving. The message can already need recovery if the agent exits while Arc saves it. In that case the result gives the recovery reason. Admission creates no parent relationship or reader ownership. A retained retry returns its original result. Changing delivery mode under that request ID refuses.

With `--observation`, that requester must have started the target with `--arc-dispatch` in the same activation. Labels, parent links, and supplied IDs establish no ownership. A window without follow-up capability refuses before connection and requires a reload.

Only the owning requester receives `observation`, from a current read containing the newest turn. It binds source revision, newest turn, scope, and assignment. Arc consumes it when attempting input.

Reader input makes observations stale by panel acceptance. This includes prompts, queue changes, answers, Stop, compaction, clear, and setting picks. The same input to the requester invalidates observations for every session it started. A new request ID never revalidates an old observation. Read again before preparing another follow-up.

Observed follow-up admission requires a ready, idle process without asks, queued prompts other than those [set aside](prompt-delivery.md#sending-queueing-and-stopping), pending submissions or controls, deferred self-compaction, or known background work. Missing or contradictory state refuses. Work absent from native reports and panel state remains invisible.

Ordinary and queued sends can open a closed session in the selected window. When the send starts the process and the agent receives the message as its first turn, the result includes `accepted`, `delivery: "turn"`, and `opened: true`. The first request costs more if the prompt cache expired. Observed follow-ups and named question answers use the original live process.

Sends refuse ambiguous session IDs, unconfirmed targets, missing sessions, archives, and session changes. Opening also checks the recorded folder, workspace launch ownership, subagent status, other writers, and waiting reader work. [Window channel](window-channel.md#session-writes-and-read-acknowledgment) owns admission. Unexplained source changes refuse observed follow-ups.

Results include `status`, `requestId`, `payloadSha256`, `nativeTurnId`, and `reason`. The [guide](cli.md#follow-ups) defines delivery statuses. After a definite refusal, use a fresh request ID for a new attempt. The CLI's 120-second timeout reports transport `unknown` while the bounded host attempt continues. An identical retained retry retrieves that attempt without writing again. A client timeout does not release its target reservation. Terminal host `unknown` blocks later sends until panel input reaches that session. Prompts, queue changes, answers, Stop, compaction, and clear remove the block. Setting picks invalidate observations but preserve the block.

## Remote Control

`arc send ID /rc [--window ID] [--request-id ID] [--json]` requires the `sessionRemoteControl` capability. Older windows refuse before transmission. `/remote-control` is the same command, and case does not matter. Text after the command, another positional argument, `--prompt-file`, `--observation`, `--answer-question`, and `--queue` refuse. The command requires no native requester identity. [Remote Control](window-channel.md#remote-control) owns admission.

On Windows with a nonempty `MSYSTEM`, a drive path with forward slashes that ends in `/rc` or `/remote-control` counts as the command. Git Bash makes such a path from the typed command.

Text prints the reason on one line. A refusal with a known state adds that Remote Control is on or off. An unknown outcome adds the request ID. JSON includes `version`, `session`, `status`, `state`, `reason`, and `requestId`. `session` names the session that holds the process after the toggle, which a `/clear` during the toggle changes. `opened: true` means that this request started the process and the process stays open, also after a refusal. When the opening itself refuses, the reply has no `opened`, even if the process stays open. A lost reply adds `window`.

| Status         | Meaning                                              |
| -------------- | ---------------------------------------------------- |
| `connected`    | Remote Control is on.                                |
| `disconnected` | Remote Control is off, or it ended.                  |
| `refused`      | The toggle did not change Remote Control.            |
| `unknown`      | Claude did not answer in time, or the reply is lost. |

`state` is `on`, `off`, or `unknown`. When the window refuses before the toggle runs, `state` is `on` if the panel holds a connection and `unknown` otherwise. A session with a ready process and a fixed read-only launch policy reports `off`.

The command exits 0 when it prints a result. Invalid arguments, window selection errors, a missing capability, and a spent request allowance exit 1. Arc never repeats a toggle. After `unknown`, the same request ID from the same requester retrieves the retained result without another toggle. Another requester's retry refuses. When Claude did not answer the window in time, that result stays `unknown`, and a late answer appears in the notification and the prompt box. After a definite refusal, use a fresh request ID.

## Keepalive

`keepalive` requires the `sessionKeepalive` capability. Older windows refuse before transmission. `--until` takes whole minutes or hours, such as `90m` or `3h`, from 1 minute to 24 hours. A start on a running loop replaces its end time and keeps its counts and spending. [Keepalive](window-channel.md#keepalive) owns admission, tick delivery, and scheduling.

Replies include `version`, `status`, `reason`, `session`, `endsAt`, `nextAt`, `ticks`, `unconfirmedTicks`, `spent`, and `coldPrice`. A start or stop reply adds `requestId`. A stopped loop adds `stoppedAt` and `stopReason`. Times are ISO 8601. A tick is one prompt that the session received. `ticks` counts ticks whose model request the transcript shows. `unconfirmedTicks` counts ticks whose model request the transcript does not show yet. `spent` and `coldPrice` are estimated dollars. `spent` counts every tick the session received, including a tick whose receipt arrives after the loop stopped. A cache miss or a longer reply costs more than `spent` shows.

A start or stop whose reply is lost returns a transport receipt instead. It holds only `version`, `status` `unknown`, `requestId`, `window`, and `reason`. Retry only that request ID in that window.

| Status    | Meaning                                                                      |
| --------- | ---------------------------------------------------------------------------- |
| `running` | The loop runs.                                                               |
| `waiting` | Arc waits for the session to turn idle and for new prompt cache information. |
| `stopped` | The loop ended. `stopReason` and `reason` say why.                           |
| `refused` | No loop started. `reason` says why.                                          |
| `none`    | No loop ran for the session since the window loaded.                         |

`nextAt` shows the next scheduled read or wake. During a facts wait, it shows the next scheduled retry even while a read is pending. During a read with no scheduled retry, it is `null`.

A start refuses a session without a single live child in the window, an archived, dispatched, or blocked session, a session without usable prompt cache information, a five-minute cache, a cache after compaction, a model or effort pick after the last model request, a selected Claude speed that differs from the last turn's speed, a model without a price, a cold cache, a tick that costs more than it saves, and an `arc.agentIdleMinutes` value shorter than the time the cache stays warm after a request.

| Stop reason | Cause |
| --- | --- |
| `end` | The loop reached `endsAt`. |
| `budget` | The next tick would cost more than the cold price minus the warm price. |
| `expired` | The cache reached its cold boundary before a tick, for example after a long busy turn or system sleep. |
| `owner` | Reader input reached the session. |
| `stopped` | A `--stop` request. |
| `unknown` | Arc cannot tell whether the session received a tick. Later sends refuse until reader input reaches the session. |
| `refused` | The session refused a tick. A waiting loop also stops if it loses eligibility, finds no usable prompt cache information, or its new information fails a start check. The `reason` field gives the cause. |
| `lost` | The session lost its live child or its eligibility. |
| `unpaid` | Arc has no usable prompt cache information for the session, or a later request bought a five-minute cache. |
| `unconfirmed` | The transcript does not show the model request of an accepted tick. |
| `disposed` | The window closed or reloaded. |

## Compact when idle

`arc compact idle ID (--on | --off | --status) [--window ID] [--request-id ID] [--json]` requires the `sessionIdleCompact` capability. Older windows refuse before transmission. Replies include `version`, `session`, `status`, and `reason`. `status` is `on`, `off`, or `refused`, and it gives the choice that applies to the session. `on` and `off` add `followsSetting`, which is `true` while the session follows the editor setting `arc.autoCompact.whenIdle` and `false` while it has its own saved choice. `--on` or `--off` clears the saved choice when the setting already has that state. A reply to `--on` or `--off` adds `requestId`. `on` confirms the choice, not a compaction. A change whose reply is lost returns `status` `unknown` with only `version`, `requestId`, `window`, and `reason`. Retry only that request ID in that window. [Compact when idle](window-channel.md#compact-when-idle) owns the refusals.

## Compaction

Arc writes a fresh `ARC_SESSION_NONCE` into the environment of each agent process it launches, and `compact request` sends it with the request. The window admits a request whose token names a live session that it holds, without seeing the command run. A token that names no live session in the window refuses. On a [shared Codex child](agent-protocols.md#a-second-client-on-a-codex-child), a request whose reported thread belongs to another session also refuses. Subagents and background commands of the session inherit the token, so they can request compaction of that session. Standalone workers that the session starts do not inherit it. A request without a token needs the observed root command, the exact literal command as a live root tool call in the session. Reader delegation, submission ancestry, foreground execution, open questions, queued reader input, and the panel's session rows are not admission requirements. Notification and continuation turns can request repeated compaction without renewing task or spending authority. New reader activity after observation withdraws an observed call before admission. Arc starts the provider's compaction after the requesting turn ends, with or without success, once the session is idle with no open question and no queued reader input. After admission, a reader prompt carries unsubmitted work to the turn that answers it, and a queue change keeps it. Stop, setting picks, reader compaction, slash commands, and answers cancel unsubmitted work and suppress continuation. Reader text that Arc delivers while it holds a carried request ends with one line that names the request and `arc compact cancel`.

Request IDs use `WINDOW:UUID` with a lowercase UUID. Request window values must match the same activation. A request with a token attempts admission at once. When `ARC_SESSION_NONCE` is absent, or is not 32 lowercase hexadecimal characters, the request carries no token and falls back to observation. It begins up to 30 readiness reads one second apart within 30 seconds, then attempts admission once. When the window has not seen the command run by then, the request is `refused`. Each read waits at most 20 seconds, so a read that starts near the end of the 30 seconds can finish after it. Missing compaction support returns `refused`.

Results include `requestId` and `state`: `queued`, `started`, `completed`, `cancelled`, `refused`, `failed`, `uncertain`, or `unavailable`. Lost admission replies return `uncertain`. Observe the original ID without retrying or switching transports. When Arc cannot read a valid registration for the selected window, a request returns `refused`, and Arc sends no admission request. For a missing registration, `reason` names `arc windows --json` for choosing a window, and names `ARC_WINDOW` when it holds a different valid window ID. The refusal covers only the command that returns it. An earlier request with the same ID can have a saved outcome, so read `compact status` for that ID through the current window. `compact status` submits no work. Missing records and unanswered status requests return `unavailable`. A `cancelled` reason names the change that ended the request: reader activity, a replaced agent process, an agent process that exited or moved to another session, window closure, or a cancel command.

`compact cancel --self` cancels an admitted request before Arc sends it. Arc accepts the cancel only while it observes the exact literal command as a live root tool call in the session that made the request. It reads up to 30 times, one second apart within 30 seconds, while the window has not seen the command. A cancelled request returns its record with `state` `cancelled`. A request that already stopped returns its record unchanged. A lost reply returns `unavailable`, and the cancel can still have applied, so read `compact status` then. Refusals return `state` `refused` with a `code`: `not-observed`, `unknown`, `other-session`, or `delivered`.

### Continuation files

Add `--continuation-file 'ABSOLUTE_PATH' --continuation-sha256 SHA256` immediately after `--after-turn`. Include both literal values in the native shell command.

Files must contain 1 through 8192 exact UTF-8 bytes. BOM, NUL, invalid UTF-8, whitespace-only input, and leading slash commands refuse. Supply the bytes' lowercase SHA-256 digest. Arc reads the regular file once and keeps it.

Windows paths must be drive-absolute. POSIX paths must begin `/`. Use forward slashes and single quotes. Filenames accept ASCII letters, digits, spaces, underscore, period, hyphen, parentheses, and slash. Empty or dot segments, repeated slashes, shell expansion, and paths above 1024 characters refuse.

Arc saves the instruction before admission succeeds. Each completed compaction delivers its explicit continuation once outside the ordinary prompt queue. Its separate observation retains `state`, `sequence`, exact `text`, `sha256`, `write`, `nativeTurnId`, and `reason`. States are `waiting`, `preparing`, `attempting`, `accepted`, `cancelled`, `refused`, and `uncertain`.

Completed compaction does not establish continuation acceptance. Accepted continuation confirms prompt acknowledgment, not task completion. The prompt is agent-authored and uses the provider's ordinary format.

Continuation requires attributable native completion, settled controls, positive idle evidence, and unchanged reader revision on the retained child. Reader input, questions, [queue entries that hold compaction](session-compaction.md#agent-requested-compaction), and archive suppress delivery. Arc saves possible input before its final authority check. Uncertain writes never retry automatically.

Active requests and continuations wait for their prerequisites without execution deadlines. Saved status includes `originWindow` and `servedByWindow`. The admitting window exposes its own instruction text. Another window exposes it only for the same workspace and exact currently admitted source. Ended origins cancel unattempted work or expose possible input as uncertain. Status writes nothing and restarts no work. Terminal status remains visible for up to one hour after settlement. Capacity pressure evicts eligible terminal receipts sooner. Active receipts and possible writes remain protected.

## Dispatch results

`start --arc-dispatch` requires `dispatchResults` capability and reserves a durable launch receipt before starting. Accepted JSON includes `launchId`. `--completion manual` selects retained retrieval by default. `--completion wait` selects waited completion. Neither sends automatic parent notices.

`--report-file PATH` copies available reports to a regular output alias outside private dispatch storage. Both completion and report-file options require `--arc-dispatch`.

| Command | Contract |
| --- | --- |
| `dispatch status` | Bounded event pages with identity, outcomes, [blocked calls](#blocked-calls), report and delivery availability, and consumption digests. Default limit: 32, range: 1-128. Follow `next`. |
| `dispatch result` | One frozen report and saved disposition. Text above 16,000 characters, or text that takes the reply above 48 KiB, returns its private path, digest, and byte size. |
| `dispatch claim` | Claims one exact event. A different owner refuses. The same owner receives its retained random token. |
| `dispatch ack` | Saves a UTF-8 disposition before consumption. Requires a regular file up to 16 KiB that fits the exact-event reply allowance. |
| `dispatch refresh` | Publishes changed private report observations as separate unconsumed events without messaging agents. |
| `dispatch recover` | Reads the event and its completion route without input. Delivery remains unavailable because launches have no callback route. |
| `dispatch monitor` | Resumes standalone observation under an exclusive monitor claim. A [closed launch](standalone-sessions.md#output-of-a-closed-launch) returns its saved status. Hosted launches use lifecycle observation. |
| `dispatch wait` | Accepts standalone manual or waited completion. Hosted launches require waited completion. Default deadline: 110,000 milliseconds, range: 1-110,000. Hosted waits use the channel without model polling. Standalone waits read retained events. |

`reportSource` names the current private report. JSON stays below 48 KiB. Reports above eight MiB remain unavailable. A native root ending establishes success or failure. Matching saved transcript evidence establishes report availability. Missing saved evidence leaves it pending. Failed and interrupted turns retain their outcomes. Needs-input events identify the ask without a fabricated report. Process exit without a native ending reports unknown.

Acknowledgment retries return the saved disposition. Conflicting dispositions refuse. Tokens for earlier events never consume changed events. Wait failures and recovery behavior follow the [guide](cli.md#dispatch-results).

### Blocked calls

`dispatch status`, `result`, `refresh`, and `monitor` print the calls that Claude blocked in a read-only `arc run claude` launch as `denials` beside the event's `outcome`:

```json
{
  "outcome": "succeeded",
  "denials": [
    { "tool": "Bash", "operation": "curl -sL https://docs.example.com/guide", "reason": "Undermining Oversight" }
  ]
}
```

Blocked calls do not change `outcome`, so a `succeeded` event can list them. `operation` is one line. It is empty when Arc finds no subject in the tool's input. `reason` is null when Arc finds no recorded reason. The list names up to eight calls. `moreDenials` counts the calls that it leaves out, and is absent when it leaves out none.

An event omits `denials` when Claude's result lists no blocked call. An event with outcome `unknown` can lack it too. Events of launches from a window (`arc start --arc-dispatch`), of writable Claude launches and of Codex launches never hold the field. Its absence from an event of those kinds does not show that no call was blocked. [Receipts and reports](standalone-sessions.md#receipts-and-reports) defines the limits and the source of each reason.

## Read acknowledgments

`read` requires `sessionRead` capability and one unambiguous native Claude Code or Codex requester. Its receipt binds activation, requester, unique scoped target, physical source revision, and delivered projection. Unfinished and omitted turns remain outside the acknowledgment.

Status is `applied`, `dry-run`, `refused`, or `unknown`. Applied confirms saved read state and settled publication to attached ready panels. Hidden panels receive accepted state when ready, while their attention remains unknown. Dry runs save nothing. Identical retries retain the first outcome. Conflicting payloads refuse.

Unavailable source facts project no marks. Reader boundaries remain separate, and partial zero counts remain uncertain. Each activation retains at most 256 distinct read operation IDs. New IDs refuse at capacity. Retained retries, ordinary panel reading, preference resets, and source invalidation remain available. Saves share a limit of 256 pending jobs. Reloads invalidate prior receipts.

## Performance capture

`diagnostics performance` requires `--window`. `ARC_WINDOW` and terminal ownership never select its window. The selected window must list `performanceCapture`. Otherwise the command refuses before it connects and says that the window must reload after an update.

Text output names the saved file and its size. `--json` prints `version: 1`, `file`, `bytes`, and `capturedAt`. `file` is the absolute path of the new file that the window created. `bytes` is its size. `capturedAt` gives the capture time in milliseconds since the epoch. The output omits the capture content.

The window refuses without an open folder or `ARC_PERF_OUT_DIR`, and refuses a relative `ARC_PERF_OUT_DIR` without an open folder. It refuses when every [file name that it tries](window-channel.md#performance-capture) exists. A failed write refuses with its reason. A request while another capture runs refuses. A capture that never finishes keeps that refusal until a window reload. Each activation runs at most 256 captures. Every capture that reaches the window counts, whether or not it saves a file. Later requests refuse until a window reload. The exchange allows 20 seconds. A reply that does not arrive in time reports that the window did not answer, and the window can still write the file.

## Cost reports

`cost` prints readable summaries, or one structured object with `--json`. Neither reads stdin. `schemaVersion: 3` identifies the contract. `buildCommit` identifies the bundled commit, or `unknown` without build identity. `rateNote` describes pricing.

In text mode, `cost` tries to write its current phase and elapsed time to stderr every 10 seconds. Synchronous work can delay updates. Progress uses terminal stderr or a regular log file and stops if a write fails. Arc skips progress when stderr goes through a pipe. JSON mode omits progress.

### Source selection

Explicit `--projects` and `--codex-sessions` roots override environment values. Claude uses `ARC_PROJECTS_ROOT`, otherwise `projects` under `CLAUDE_CONFIG_DIR` or `~/.claude`. Codex uses `ARC_CODEX_ROOT`, otherwise `sessions` under `CODEX_HOME` or `~/.codex`.

ID discovery checks Claude project directories and Codex rollout filenames. Missing or multiple matches fail. Existing paths take precedence over ID discovery.

`--until` must be at or after `--since`. Equal bounds produce an empty main request window. That window applies to `parent`, `children`, and `combined`. Bounded reports retain children with requests, recorded failures, or intersecting coverage defects.

`--source-only` makes `children` empty and combined quantities equal parent quantities. Combined summaries never include `modelCosts`. Direct reads retain failures and linked print exclusions. Agent lookup still reads exact adjacent subagent metadata when needed.

### Quantities and missing coverage

The [guide](cli.md#read-a-cost-report) defines top-level summaries and dollar fields. Complete Claude usage omits `coverage`. Codex uses these values:

| Coverage | Meaning |
| --- | --- |
| `recorded-reconciled` | Recorded usage reconciles. A numeric total requires supported prices for every selected request. |
| `recorded-gaps` | Recorded usage is missing. |
| `billed-with-unknown-coverage` | Ownership, cumulative evidence, an unexplained compaction, resets, or contradictory revisions remain unresolved. |
| `unknown-request-coverage` | Evidence lacks identified requests. |
| `legacy-snapshots` | Estimates use snapshots without bills. |

Unique Codex response IDs establish recorded billing requests. Identified compaction usage enters the total once, including when its native bill also exists. Combined coverage ranks gaps above unknown coverage, then reconciled usage.

A compaction preserves reconciliation under these conditions:

- Its `compacted` record names a response with a complete bill from the source thread.
- The next snapshot repeats the total before that bill with zero request counters.
- If `compacted` copies the bill, each response, thread, usage, and cumulative field must equal the native bill.

Each later snapshot must equal its bill's thread total minus qualifying earlier compaction bills' usage since the last snapshot reset. Every counter must match. Any other difference leaves coverage unresolved from that point.

Source summaries carry `coverageDefect` unless coverage is absent or `recorded-reconciled`. Its `kind` repeats coverage. `since` starts the earliest intersecting unresolved interval of any kind, which can precede `--since`. It is null for `legacy-snapshots`, which has no interval. `cause` names why the interval remains unresolved. Combined summaries and `modelCosts` rows omit `coverageDefect`. Unsupported prices appear in `unpricedModels` instead.

| Cause | Meaning |
| --- | --- |
| `compaction-unmatched` | A compaction has no identified bill, its copy in the `compacted` record disagrees with the bill, or the bill does not explain later snapshot totals. |
| `snapshot-unmatched` | A bill has no matching snapshot or no cumulative counters, or a snapshot has no matching bill. |
| `foreign-thread` | A bill or session record belongs to another thread. |
| `conflicting-bill` | Complete revisions of one bill disagree. |
| `cumulative-jump` | Cumulative counters disagree with the identified bills and do not fall below their previous values. |
| `reset` | Cumulative counters fall below their previous values. |
| `anonymous-evidence` | Evidence names no billing identity or no thread. |
| `legacy-snapshots` | The source records snapshots and no bills. |

`requestCountExact: false` marks uncertain recorded request counts. Omission establishes exact recorded identities, not complete provider logging. With bills present, anonymous snapshots appear under `snapshotEvidence`. Request averages remain null when request identity is uncertain. Codex tool attribution and batching remain null.

An empty window omits cost fields without a coverage defect. An intersecting defect retains a null total and uncertain request count, even without selected requests. Evidence outside the window can resolve bills or reveal intersecting gaps.

Source summaries include supported request counts, tokens, context, averages, tool batching, failures, fast-mode pricing gaps, and cache-expiry returns. Claude context uses the final executor pass input. Tokens sum every executor pass and advisor consultation. Codex failures retain a count without attributed request cost.

`cacheExpiry.coverage` is `complete` when coverage is absent or `recorded-reconciled` and every selected request is exact and complete. The request before `--since` supplies the neighbor of the first selected request. It adds no return or charge. When the source cannot establish that request, `cacheExpiry.coverage` is `unknown-request-coverage`.

`cacheExpiry.inputCostAfterExpiryUsd` prices uncached input and cache writes on return requests. It excludes cached reads and output. `extraCostAfterExpiryUsd` prices returning first-pass input that resends prior final-pass context, above the cached-read price. It excludes new prompt text. Unpriced returns leave either amount null.

`cacheExpiry.byBoundary` groups returns by their two requests' visible turns. `afterAUserTurn` counts returns in a later turn. `insideOneTurn` counts returns within one turn. `turnUnknown` counts returns with either turn unknown. The split is by turn and never by cause. Claude opens a turn at a typed prompt only. A tool result and a completion notice from a background subagent open no turn. Claude requests before the first typed prompt land in `turnUnknown`, and so do Claude child requests, which have no visible turn boundary. A Codex request counted from a `token_count` event carries the turn that the latest `task_started` event opened. A Codex request counted from a billing record carries no turn and lands in `turnUnknown`. A rollout with billing records counts its requests from them, except compaction requests that carry a response id.

Compaction between requests crossing cache lifetime increments `cacheExpiry.excludedAmbiguous`. The command never measures that pair from compaction. Codex cache-write counters establish volume, not lifetime. Codex pairs remain observations. Their amounts stay null without independent adjacency evidence.

### Model detail

`--by-model` adds parent and child `modelCosts` rows with recorded model names, billing request counts, coverage, dollar amounts, and normalized token quantities. Missing model names are null. Prices include recorded amounts, provider routes, context bands, and service tiers.

Tokens are observed subtotals. A normalized zero does not prove the source recorded that counter. Source coverage uncertainty applies to every row, including fully priced rows. Unattributable snapshots and tools remain on source summaries. Model rows omit context, averages, failures, and cache-expiry figures.

Model quantities reconcile with source billing before rounding. Full costs require complete or recorded-reconciled coverage and supported prices. Public dollar values round to four decimals after addition. Summed rounded model amounts can differ from rounded source amounts.

### Supplementary results

`--by-tool` splits each parent request's price evenly across the tool results it reads. A Claude request reads the results recorded before it. A Codex request reads the outputs recorded before its billing record, which is the first `token_usage_record` after each output. A Codex rollout without billing records reports every request as `no tool result`. Codex `wait_agent`, `wait`, and `write_stdin` calls form the `wait` kind.

Each `byTool.rows[]` row names a kind and lists its `tools[]`. A tool is the tool name, or the tool and its program for a shell command, such as `Bash git` or `exec_command rg`. Tool shares sum to their kind's share of the same total. Text output indents each tool under its kind. A request counts once for every kind and every tool it touches, so row request counts can exceed the parent total. Top-level `byTool` uses the main parent window.

`--until-text REGEX` requires `--by-tool`. Its separate `untilText.byTool` excludes the first matching parent request and later requests within the main window. Without a match, it includes every parent request there. `untilText.matched` records whether a match exists. Other summaries stay unchanged.

Matching searches Claude assistant text and tool input. Codex supplies empty text. Patterns requiring characters never match Codex. Empty-text patterns also match Codex and empty Claude requests. Multiline `^$` also matches blank Claude lines, including the separator before tool input without assistant text. A literal empty argument refuses.

Regex matching is multiline. Leading `(?i)`, `(?m)`, and `(?s)` select case-insensitive, multiline, and dot-all behavior. `\A` and `\Z` match input boundaries. Unsupported syntax fails.

`--window-agent ID` resolves launches from structured results, exact adjacent metadata, or launch-result text. The `agent-` prefix and `.jsonl` suffix are optional. Its separate `parentWindow` starts with the parent request launching that Agent. It ignores `--since`, includes requests at `--until`, and excludes children. With `--by-tool`, it includes its own tool result.

## Status line

`statusline` consumes one Claude Code JSON object. Text is the default. `--json` prints schema version 1 with `source: claude-statusline`, `model`, `workspace`, `session`, `context`, `cache`, `nextTurn`, and `limits`.

Unavailable or invalid figures use null. Text shows unknown context as `--`, unknown cache as `unknown`, and unpriced next-turn input as `next turn unknown`. Optional unavailable figures disappear.

`--width` overrides `COLUMNS` for text detail. Missing or invalid values mean unlimited width. Required context, cache, and next-turn segments can exceed it.

Text rounds positive next-turn starting prices below $10 upward to cents. Prices at least $10 round upward to whole dollars. JSON retains the underlying amount. [Status-line setup](../cli/README.md#status-line-setup) defines next-turn estimates and settings.

## Errors

Successful commands exit 0. Unless specified below, errors print one `arc:`-prefixed stderr line, exit 1, and produce no stdout report. Returned outcomes such as `refused` and `unknown` are command output.

Cost rejects unknown options, missing values, multiple targets, invalid times or regexes, unreadable transcripts, and unresolved Agent launches. JSON arrays, identifiable Claude stream logs, empty files, and files without native transcript records fail. Metadata-only native sessions and empty request windows remain valid. Repeated cost options use their last value. When cost handles `SIGINT` or `SIGTERM` cancellation, it exits 130 or 143, respectively, and produces no stdout report.

Status-line input rejects empty stdin, malformed JSON, and non-object values. `--json` and `--next-turn` cannot combine. Other unknown status-line arguments are ignored.

`skills install`, `skills update`, and `skills remove` require repeatable `--agent claude` or `--agent codex`. They need no Arc window, network, hooks, or authentication. JSON reports each destination separately. Invalid selectors exit 2 before writes. Failed or incomplete destinations exit 1. Handled HUP, INT, and TERM exit 129, 130, and 143 after filesystem settlement. Repeated signals preserve the first cancellation. [Skill installation and recovery](arc-sessions.md#install-the-parts-you-need) defines destination and preservation rules.

## Command and collection implementation

`cli/src/collect.ts` follows production listing pages and optionally reads turns through the selected window channel. It retains raw observations separately from usable row references and turn outcomes. [Collection output](cli-reference.md#collection) owns recovery, admission limits, and the absence of physical source continuity guarantees.

The command definitions and required help text live in `cli/src/commands.ts`. `sessions.ts` formats session lists and turns for people and passes explicit JSON replies through. `cost.ts` formats readable cost summaries and leaves constant explanatory notes out of CLI JSON. `usage.ts` formats saved account usage readings. `main.ts` dispatches commands and prints help before reading stdin or contacting a window. The CLI rejects a command whose help data is missing.
