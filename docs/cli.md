# Arc CLI

The experimental Arc CLI reads saved session costs, renders a Claude Code status line, and manages sessions through a running Arc window. npm publication is deferred.

[Install the CLI](../cli/README.md#install) or use the matching commands supplied by the Arc extension. Agents started by Arc can run `arc` from their shell commands. [Session guidance](arc-sessions.md) explains when Arc loads the skill and how to install it yourself.

```sh
arc --help
arc cost --help
arc start --help
```

The [CLI reference](cli-reference.md) defines response fields, limits, and automation contracts.

## Windows

List windows before choosing one:

```sh
arc windows
arc windows --json
```

Check folders and readiness. Replace `WINDOW_ID` with the intended window's `hostId`. Commands use that window's repository scope.

`--window` overrides `ARC_WINDOW`. Without either, integrated terminals select their owning window. External shells require exactly one live window. Automatic selection requires complete discovery. Integrated terminals also require conclusive ownership replies from every window.

Remote integrated terminals and incompatible process namespaces require explicit selection. If ownership is unavailable, reload older Arc windows or pass `--window`.

After reloading or reconnecting, list windows again and select the intended folders. A saved ID still names the old activation. Running processes retain their initial `ARC_WINDOW`. When a window has a channel, launched sessions receive its current ID, as [Agent launches](agent-launches.md#runtime-shape) describes. Preserve uncertain writes and their original request IDs before starting another operation.

An empty window list means no verified live window. `complete: false` means discovery is incomplete, even when reachable windows appear. [Window output](cli-reference.md#windows) explains diagnostics and `ARC_HOME`.

## Sessions

Replace `SESSION_ID` with an ID returned by the listing:

```sh
arc sessions --window WINDOW_ID --json
arc sessions --query 'label:Review -is:archived' --window WINDOW_ID --json
arc session SESSION_ID --turns 5 --window WINDOW_ID --json
```

An agent running in Arc can read unread responses with `arc session --unread` only through the window that launched the agent. See [unread responses](cli-reference.md#unread-responses) for scope, result fields, and source limits. In the same scope, `arc session [ID] --at TIME` reads [the turn at a time](cli-reference.md#the-turn-at-a-time), and `arc session 'TURN_LINK'` reads [the turn of a link](cli-reference.md#the-turn-of-a-link).

`sessions` prints one page of readable rows by default. `session` prints delivered prompts and responses. Use `--json` for fields and receipts. Follow `next` with `--cursor`, retaining the window, query, and limit:

```sh
arc sessions --query 'label:Review -is:archived' --cursor CURSOR --window WINDOW_ID --json
```

A `null` value for `next` marks the last page. A complete listing also requires `coverage: complete` and `freshness: current`. Check each row's `facts` for its own status. Duplicate session IDs have distinct `source` keys and report `ambiguous: true`. `session` refuses ambiguous IDs and never selects by file path.

Listing queries accept `id:`, `session:`, `agent:`, `title:`, `label:`, `is:archived`, and `is:agentrun`. A listing includes archived sessions unless the query adds `-is:archived`. [Session query syntax](session-queries.md#session-query-syntax) defines identities and OR groups. Use [the panel filter](#panel-filter) for live statuses and other search areas.

`session` reads five recent turns by default. `--turns` accepts 1-20. Check `partial`, `state`, and `notes` before treating the reply as complete. Stale replies contain no turns. An unparsed reply does not establish an empty session. Reads never mark turns read.

[Session output](cli-reference.md#sessions) defines row fields, run statuses, pagination, and bounded reads.

## Collect session data

Use `collect` to follow listing pages and optionally read recent turns:

```sh
arc collect --window WINDOW_ID --query '-is:archived' --json
arc collect --window WINDOW_ID --query 'label:Review' --turns 2 --max-reads 2 --json
```

`collect` requires `--window` or `ARC_WINDOW` and never discovers or switches windows. Omit `--turns` to collect listings alone.

| Option | Meaning |
| --- | --- |
| `--limit 1-128` | Rows per page. Default: 128. |
| `--max-pages 1-64` | Listing requests, including retries. Default: 64. |
| `--max-reads 0-32` | Turn requests, including retries. Requires `--turns`. Default: 32. |
| `--deadline-ms 1-60000` | Stop starting requests after this interval. Default: 60000. Started requests can finish later. |

JSON preserves raw replies, usable row references, and turn outcomes. Check whether pagination finished, then check coverage, freshness, and turn outcomes. An empty first page with unavailable coverage leaves repository contents unknown. A turn reply cannot establish that it read the same physical source as the earlier listing. Collection changes no session state and includes no cost aggregation.

[Collection output](cli-reference.md#collection) defines recovery, references, and limits.

## Panel filter

Reveal Arc and replace its session list query:

```sh
arc filter --query 'is:unread -is:archived' --window WINDOW_ID --json
arc filter --clear --window WINDOW_ID --json
```

`--clear` restores All sessions and works through PowerShell argument handling. Filtering preserves selection, sort, groups, folds, Show settings, and saved filter definitions.

An `applied` result means the panel applied the query and Arc saved it. A failed save reports `failed` even when the panel displays the query. Check the panel before retrying an `unknown` result. Reload a window that lacks query capability. [Filter contracts](cli-reference.md#panel-filter) cover compatibility and deadlines.

## Session management

List available setups, then start from a regular prompt file:

```sh
arc setups --window WINDOW_ID --json
arc start codex --prompt-file './review prompt.txt' --name 'Review branch' --label Review --pinned --window WINDOW_ID
```

Use a returned `--setup KEY` instead of explicit provider settings. Prompt files accept at most 48 KiB. Empty prompts refuse launch. A slash command passes to the harness unchanged. Requested settings do not establish observed provider execution.

`--cwd DIR` selects an existing folder in the window's open project or registered worktrees. Omission uses its first folder. Arc creates no folder or worktree.

Starts retain reader ownership by default. Use `--agent-run` for delegated work. `--arc-dispatch` records the requesting session for guarded follow-ups and returns a `launchId` for [dispatch results](#dispatch-results).

The [start output reference](cli-reference.md#session-writes) defines `link` for reporting an accepted session.

For a Claude coordinator waiting on workers, `--cache-lifetime 1h` selects a 1 hour prompt cache. `--cache-lifetime 5m` selects 5 minutes. [Session writes](cli-reference.md#session-writes) defines the default and refusals.

Read [hosted read-only launches](agent-protocols.md#hosted-read-only-launches) before using `--read-only`. Codex denies filesystem writes. Claude restricts tools and git commands but can approve shell writes.

Use the complete session ID to rename a Claude or Codex session.

```sh
arc rename SESSION_ID --name 'Review branch' --window WINDOW_ID
```

Use `CLAUDE_CODE_SESSION_ID` in Claude or `CODEX_THREAD_ID` in Codex to name the current session. An archived session keeps its archive state. See [rename results](cli-reference.md#rename) for automation and retry rules.

Apply labels, pins, or archive changes with `--dry-run` first:

```sh
arc label add SESSION_ID --label Followup --dry-run --window WINDOW_ID
arc pin SESSION_ID --dry-run --window WINDOW_ID
arc archive SESSION_ID --dry-run --window WINDOW_ID
arc unarchive SESSION_ID --window WINDOW_ID
```

Archive removes the pin. Unarchive leaves the session unpinned. `--force` admits running, Needs input, completed unread, and unavailable-state sessions. It still refuses known `subagents` or `background` work. Archive can end background work in a session that this window still runs. It refuses such a session without `--force` when Arc has a record of open background work, when the run status is unknown, or when the facts are not current. Unknown state in any other session can also conceal background work. Forced archive keeps the current turn and any open question.

### Uncertain writes

A disconnected or timed-out write with uncertain delivery returns `unknown` and its request ID. Retry only the identical payload with that ID in the original window activation. Never change the ID to retry an uncertain launch. Reloading creates a new activation and leaves the old outcome unknown.

[Write contracts](cli-reference.md#session-writes) define statuses, request IDs, and capacity limits.

### Follow-ups

`send` delivers literal text to a session in the selected window. Eligible idle sessions start a turn. Eligible running sessions receive live input. Add `--queue` or `-q` for next-turn delivery to a running session. Open requests, earlier queued messages, pending work, and unsupported live delivery defer the message. A slash command waits for the turn. A `queued` result confirms that Arc saved the message for delivery.

Both forms open an eligible closed session that the workspace started. The result includes `opened: true` when the send starts the process and delivers its first turn. If reader input arrives first, the send follows the usual live delivery or queue rules. The first request costs more if the prompt cache expired. A named question answer or an observed follow-up requires its original live process. [Follow-up contracts](cli-reference.md#follow-ups) list the refusals.

A prompt file for a Claude session refuses a leading slash command unless the session publishes it as a skill or custom command. Names compare exactly, including case. A session must start a turn before its `init` skill list exists, and a Claude version without the `builtin` flag refuses every slash command. A send to Codex passes any nonempty prompt.

```bash
arc send SESSION_ID --prompt-file message.txt --request-id WINDOW_ID:message --window WINDOW_ID --json
```

With `--observation`, `send` delivers one prompt to an idle session started by the requester with `start --arc-dispatch`. Read the session first:

```sh
arc session SESSION_ID --window WINDOW_ID --json
arc send SESSION_ID --prompt-file followup.txt --observation OBSERVATION --request-id WINDOW_ID:followup --window WINDOW_ID --json
```

Copy `observation` from the eligible reply. `accepted` confirms prompt receipt, not completed work. `refused` means no prompt was sent. `unknown` blocks further follow-ups until reader intervention in the panel. An identical retry returns the retained result without resending. [Follow-up contracts](cli-reference.md#follow-ups) define ownership, stale observations, and admission.

### Remote Control

`send` with `/rc` or `/remote-control` instead of a prompt file toggles Claude Remote Control for one session. It sends no prompt and starts no turn. A second send turns Remote Control off.

```bash
arc send SESSION_ID /rc --window WINDOW_ID
```

A closed Claude session starts its local process first, also when this workspace did not start the session. When the toggle runs, the command prints the Remote Control state, and the window shows the same notification as `/rc` in the prompt box. An earlier refusal prints its reason and shows no notification. The connected session appears in the Claude app and at claude.ai/code. The reply omits the session link. Agents toggle Remote Control only at the reader's request.

[Remote Control](cli-reference.md#remote-control) defines the fields, statuses, and refusals.

### Keepalive

`keepalive` keeps an idle hosted session's prompt cache warm until an end time. The window submits a short fixed prompt to the session five minutes before the cache goes cold. Each tick is one submitted prompt. Reader input to the session ends the loop. Run the command again with a new request ID to continue.

```bash
arc keepalive SESSION_ID --until 3h --request-id WINDOW_ID:keepalive-1 --window WINDOW_ID --json
arc keepalive SESSION_ID --status --window WINDOW_ID --json
arc keepalive SESSION_ID --stop --window WINDOW_ID --json
```

`--status` reports the running loop, or the reason the last loop ended. [Keepalive](cli-reference.md#keepalive) defines the fields, refusals, and stop reasons.

### Compaction

A hosted session can request its own compaction after the current turn:

```sh
arc compact request --self --after-turn --request-id WINDOW_ID:UUID --window WINDOW_ID --json
arc compact status --request-id WINDOW_ID:UUID --window CURRENT_WINDOW_ID --json
arc compact cancel --self --request-id WINDOW_ID:UUID --window WINDOW_ID --json
```

Replace `UUID` with a lowercase UUID. After `uncertain` admission, observe the original ID. Never retry admission or switch transports. `completed` describes compaction alone. An optional saved continuation has a separate outcome. `compact cancel` drops the session's own request before Arc sends it. [Compaction contracts](cli-reference.md#compaction) define continuation files and status retention.

Turn **Compact when idle** on or off for any session that the window lists, without the panel:

```sh
arc compact idle SESSION_ID --on --window WINDOW_ID
arc compact idle SESSION_ID --status --window WINDOW_ID
arc compact idle SESSION_ID --off --window WINDOW_ID
```

The editor setting `arc.autoCompact.whenIdle` holds the choice for sessions without their own. [Session compaction](session-compaction.md#compaction-of-an-idle-session) defines when Arc compacts the session.

## Dispatch results

Start with `--arc-dispatch` to retain reports. `--completion manual` is the default. Use `--completion wait` for waited completion.

```sh
arc dispatch status LAUNCH_ID --json
arc dispatch result LAUNCH_ID --event EVENT_ID --json
arc dispatch wait LAUNCH_ID --window WINDOW_ID --json
```

Copy `launchId` from the accepted start and `EVENT_ID` from status. Follow `next` through status pages. Standalone `wait` accepts manual or waited completion. Hosted `wait` requires waited completion. Disconnect returns `uncertain`. Deadline expiry returns `deadline`. Read status or recover afterward. Recovery never starts, resumes, stops, or replaces a worker.

Reports remain readable after host shutdown and when full cost is unknown. [Dispatch contracts](cli-reference.md#dispatch-results) define report availability, claims, acknowledgments, and limits.

## Standalone launches

`arc run` starts one explicitly selected provider without a window. Run `arc run claude --help` or `arc run codex --help` for required settings and output options. Claude read-only launches use print mode. Writable Claude uses background mode, which Claude refuses in a directory it does not trust. Trust in a directory does not cover a repository nested inside it. Codex uses `exec` or an attended interactive session. Existing directories, repeated extra directories, executable overrides, and literal argument boundaries remain part of each receipt. Arc creates no branch or worktree. `--cache-lifetime` works as it does for [starts](#session-management). Codex launches refuse an effort that the saved model list does not offer, as the [CLI reference](cli-reference.md#session-writes) describes.

A read-only launch starts with different instruction files on each provider. Claude loads no `CLAUDE.md` or `AGENTS.md`. Codex loads its global file and the repository's files. To start both with the global and repository files, pass `--instructions user,project` to each. [Instruction files](standalone-sessions.md#instruction-files) defines each value and the reported list.

`--log PATH` exposes live print output or writable Claude native logs. Print launches write private stdout and stderr files, preserving byte order within each channel. Ordering between channels is unspecified. Arc empties the private stdout of a [closed launch](standalone-sessions.md#output-of-a-closed-launch). Resumed observation continues captured bytes without restarting the worker or taking over a reused log alias. Writable Claude logs use its accepted background ID and retain native bytes separately from launch output. Codex freezes its final response beside the log, using the log stem followed by `.last.md`. `--report-file` or `--output` selects another report alias. Reused aliases never supply receipt report bytes.

Manual completion returns the launch ID. Waited completion returns an observation or deadline. Each launch has one finite supervisor. Log capture continues after observation ends when requested. Print capture drains remaining output after provider exit. Writable Claude capture follows its accepted background job until native terminal evidence and drains its remaining log. Status separates session identity, worker exit, observation state, report availability, and consumption. Background launcher exit never establishes worker exit. A stopped supervisor permits explicit resumed observation without restarting its worker. Unknown final evidence remains pending.

`--arc-dispatch` waits up to 110,000 milliseconds for accepted native identity, within the waited completion deadline when selected. It prints the existing dispatch marker after the launch JSON. Missing identity produces no marker or replacement launch. The marker names the original transcript session, separate from Arc launch and Claude background job IDs. Absent or false `--agent-run` produces `owned: true`. Explicit true produces delegated work. `--attach` retains reader ownership. Attended Codex captures no transcript identity and prints no marker. Worker report text never supplies a marker. [Dispatch evidence](session-discovery.md#dispatch-evidence) defines which launch output qualifies for a parent link.

`--attach` opens a reader-owned session after terminal admission. It refuses Claude read-only and waited completion. Windows uses Windows Terminal with Git Bash from `DISPATCH_CLI_BASH` or Git's install ancestors. macOS uses Terminal. Other platforms use tmux when `TMUX` is set. Otherwise, they try x-terminal-emulator, then gnome-terminal. Codex runs interactively with a positional prompt and retains its real exit without a captured final response. Attended Codex refuses explicit log and report paths. Writable Claude starts in background mode, then opens its launch-bound native attach command. If terminal attachment fails, Arc keeps the original launch and result.

`arc dispatch logs LAUNCH_ID`, `arc dispatch attach LAUNCH_ID`, and `arc dispatch stop LAUNCH_ID` use the accepted Claude background identity of a standalone writable launch. Native output streams to the current terminal. A successful command returns JSON. Attach refuses without a terminal for input and output. Stop preserves the session and does not establish worker exit. Management refuses missing or ambiguous launch acknowledgments and native background IDs as command targets. `arc dispatch rm LAUNCH_ID` requires the same identity and refuses removal because native session and directory preservation remain unqualified. Extra arguments refuse before native execution. Arc removes no supplied directory, branch, transcript, or receipt.

## Read acknowledgments

Acknowledge delivered completed turns only at the reader's request:

```sh
arc read SESSION_ID --observation READ_OBSERVATION --request-id WINDOW_ID:read-check --window WINDOW_ID --dry-run --json
```

Copy `readObservation` from `arc session`, distinct from follow-up `observation`. Use a fresh request ID without `--dry-run` to save the acknowledgment. Partial replies acknowledge only their included completed turns. Source changes invalidate agent marks, including append growth. Preserve the request ID after `unknown`. [Read acknowledgment contracts](cli-reference.md#read-acknowledgments) define receipts and outcomes.

## Read a cost report

Cost reports read local records without an Arc window:

```sh
arc cost SESSION_ID --by-model
arc cost './session.jsonl' --source-only
arc cost SESSION_ID --since 2026-10-01T00:00:00Z --until 2026-10-02T00:00:00Z
```

Use a saved Claude Code or Codex ID, or an existing transcript or rollout path. An exact path resolves ambiguous ID discovery. `--source-only` requires a path and excludes children. Times require `Z` or an explicit offset. The report includes `--since` and excludes `--until`.

`cost` prints readable summaries by default. `--json` adds the fields below, tokens, context, and cache details.

| Field              | Meaning                                                                |
| ------------------ | ---------------------------------------------------------------------- |
| `parent`           | Selected source's requests.                                            |
| `children`         | Discovered descendant sources.                                         |
| `combined`         | Parent and retained children within the report window.                 |
| `pricedCostUsd`    | Known list-price subtotal.                                             |
| `estimatedCostUsd` | Legacy snapshot estimates, kept separately.                            |
| `costUsd`          | Full estimate, or `null` when prices or Codex coverage are incomplete. |

Treat a null cost as unknown. These estimates use [supported list prices](cost-figures.md#supported-pricing), not subscription charges. Recorded reconciliation does not prove that the provider logged every request.

Run `arc cost --help` for model, tool, text-boundary, and Agent-window options. [Cost output](cli-reference.md#cost-reports) defines coverage, quantities, supplementary results, and custom source roots.

## Read saved usage

Usage reports read saved account usage without an Arc window:

```sh
arc usage
arc usage --agent claude --json
```

Arc saves each account usage reading in `${ARC_HOME:-~/.arc}/usage/bounded-v1/`. `usage` prints the newest current complete reading for each agent, window, and scope. When a window has no current complete reading, `usage` prints its newest current reading and marks it `incomplete`. A reading without a window, such as a money cap alone, is left out. Text shows the share used, the reset time in UTC with the time left, and the read time with its age. A time outside the JavaScript date range prints as `unknown`.

Text and JSON leave out a reading that is not current. A reading is not current when it, or a newer reading of its window, has reached its reset time. It is also not current when a newer complete answer of the same agent omits its window but holds a window that was beside it in the window's last complete answer.

`--json` prints `schemaVersion: 1`, `buildCommit`, the store `directory`, `readings` with the saved field names, and `problems`. `utilization` is a share from 0 to 1. `resetsAt` is in seconds and `readAt` is in milliseconds since the epoch. JSON keeps each saved time as its number.

`usage` reads every slot it can and reports each problem with the store `file` and a `message`. Store problems are a store folder with entries and no `format` file, and an unsupported `format` file. Slot problems are a payload without its metadata file, invalid or oversized metadata, and an unreadable metadata file or payload. A slot that changes during every read and skipped invalid lines are also slot problems. When `usage` skips lines, the problem also includes `skippedLines`. Text output lists the problems below the readings. `usage` exits 1 if it encounters problems and reads no slots, or if it cannot read the store folder or its `format` file. It exits 0 if the store is empty or missing. Text output prints one sentence that says no saved usage exists, and `--json` prints empty `readings` and `problems`. When every saved window is left out and the store has no problem, `usage` exits 0 and text output says that no current usage exists. `--home PATH` reads another Arc home folder.

## Save performance diagnostics

Ask a window to save its performance diagnostics:

```sh
arc diagnostics performance --window WINDOW_ID
```

The output names the saved file. [Performance capture output](cli-reference.md#performance-capture) defines the fields and refusals.

## Status line

[Configure Claude Code](../cli/README.md#status-line-setup) to run `arc statusline`. It reads one JSON object from stdin.

```sh
arc statusline --json < claude-status.json
arc statusline --next-turn < claude-status.json
```

In PowerShell, pipe the same input:

```powershell
Get-Content -Raw claude-status.json | arc statusline --json
```

`--width COLUMNS` reduces text detail. `--next-turn` prints only the next-turn starting price. Use either `--json` or `--next-turn`. [Status-line output](cli-reference.md#status-line) defines unknown values and price rounding.

## Troubleshooting

| Result | Action |
| --- | --- |
| `arc` is unavailable | Follow [installation and absolute-path setup](../cli/README.md#install). |
| Wrong or unavailable window | Run `arc windows --json`, check folders, and pass its current `hostId` with `--window`. |
| Unavailable session catalog | Open Arc in the selected window, then retry. |
| Invalid or expired cursor | Restart without `--cursor`. Preserve the query on later pages. |
| Stale or partial session reply | Read `state`, `partial`, and `notes`. An empty reply alone proves no empty history. |
| Unknown write | Preserve its ID and payload. Follow the command-specific retry rules above. |
| Null cost | Read coverage and the known subtotal. Missing usage and unsupported prices remain unknown. |

[Exit statuses and input errors](cli-reference.md#errors) provide automation details.
