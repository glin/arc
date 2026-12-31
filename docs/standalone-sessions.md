# Standalone sessions

[CLI launch options](cli.md#standalone-launches) owns command usage. [`cli/src/standalone.ts`](../cli/src/standalone.ts) owns process observation and capture. [`dispatchreceipts.ts`](../extension/src/dispatchreceipts.ts) owns receipt validation and publication.

## Explicit service-tier checks

When a launch specifies a Codex tier, Arc starts a temporary read-only app-server check before it reserves a receipt or launches the worker. It uses the worker executable, environment, working directory, and model. Opening has a 15-second deadline. Cleanup closes input, requests termination after the exit grace period, and awaits exit on every outcome. The check sends no model turn. A successful check establishes launch-time capability and accepted normalization, not future account access. Exec and attended launches receive the normalized `service_tier` configuration override. If the launch omits the tier, Arc skips this check.

## Instruction files

`--instructions` requires `--read-only`. Without it, the launch keeps the provider's default loading and reports no files.

| Value          | Claude                                                            | Codex                        |
| -------------- | ----------------------------------------------------------------- | ---------------------------- |
| `none`         | No user or project instruction file                               | Refuses                      |
| `project`      | The repository's files from its root down to the launch directory | Refuses                      |
| `user,project` | The `project` files, and the user's `CLAUDE.md`                   | The default loading of Codex |

Every Claude value keeps the empty setting sources of a [read-only launch](agent-protocols.md#hosted-read-only-launches), because a settings allow rule skips its permission checks. Claude ties ordinary `CLAUDE.md` loading to the same setting sources. [`instructions.ts`](../cli/src/instructions.ts) therefore passes each directory from the repository root to the launch directory with `--add-dir`, and sets `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`. Claude then loads `CLAUDE.md`, `.claude/CLAUDE.md`, and the rules without `paths:` from those directories, and none of their settings or skills. The session can read every file under the repository root.

This loader runs once at startup. Claude does not add the `CLAUDE.md` of a subdirectory or a rule with `paths:` when it reads a matching file. It skips an import outside the launch directory. The launch excludes the instruction files of directories that the caller adds with `--add-dir`. Outside a repository, `project` covers the launch directory only.

The user's `CLAUDE.md` comes from `CLAUDE_CONFIG_DIR`, or `~/.claude`. Arc passes it with `--append-system-prompt-file`, alone or in the joined file below, so it enters the system prompt and Claude expands no imports in it.

The added-directory loader reads no `AGENTS.md`. When no directory from the repository root to the launch directory holds a `CLAUDE.md` or `.claude/CLAUDE.md` other than the user's file, Arc reads the `AGENTS.md` of each of those directories itself, root first. It reads no other file name, no subdirectory file, and no `AGENTS.md` of a directory added with `--add-dir`. On a file system that ignores case, such as the Windows and macOS defaults, a file named `agents.md` also matches, and Arc reports its real path. Arc skips a file that is not a regular file, is empty, fails to read, is the user's file, or has a real path outside the repository root, or outside the launch directory when no repository applies. The launch continues without it. Claude keeps only one `--append-system-prompt-file`. With one source, Arc passes that file's own path, and Claude reads the file when the worker starts. With two or more sources, Arc writes their text to `instructions.md` in the launch folder of the [dispatch receipt store](data-sources.md#source-catalog) and passes that path. The text holds the user's file first in `user,project` mode, then each `AGENTS.md`, and each part starts with a `Contents of <path>:` line. The file stays as long as its launch folder. A failed write refuses the launch. Arc expands no `@` import and keeps HTML comments in this text.

The launch JSON adds `instructions` with the `mode` and the loaded `files`. Each Claude file has a `scope`, a `path`, and its size in `bytes`. Arc reads the list from the transcript, where Claude records it before the first model request. Claude records no appended file, so the user file and the `AGENTS.md` files that Arc passes come from Arc's own selection. They name the files that Arc selected, and they do not prove that Claude read them. Managed files and auto memory appear in the list when Claude loads them. When Claude reaches its first model request without a list and no directory from the repository root to the launch directory holds a project `CLAUDE.md` or `.claude/CLAUDE.md`, `files` holds only the files that Arc selected, which can be none. `files` is null when Claude reaches that request without a list and a project `CLAUDE.md` applies. It is also null when the transcript shows neither a list nor that request within 30 seconds or before the launch ends, when the transcript exceeds 16 MiB or Arc cannot read it up to the first list or that request, and for every Codex launch, because Codex records the combined text without paths.

## Link a launched session

Claude and Codex parents both support wrapper markers and fresh `codex exec --json` launches. A Claude parent supplies transcript evidence for shell launches only through its Bash tool. A Codex parent's direct `claude` launch supplies no transcript evidence for a link. [Dispatch evidence](session-discovery.md#dispatch-evidence) defines which launch output qualifies.

`arc run` records the requesting session from `CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID` with or without `--arc-dispatch`. It refuses the launch when both variables have values. When neither variable has a value, the receipt has no requester. In that case, only a marker line can link the run. An accepted `arc start PROVIDER --arc-dispatch` with a session ID prints a marker that can link the session. Its saved receipt names the requesting session when Arc knows it, and then links the started session without the marker. Without a requesting session in the receipt, only the marker can link the started session.

Pass `--arc-dispatch` as a separate argument to a wrapper.

```bash
python review.py --arc-dispatch task.md
```

Print one unquoted stdout receipt per launch, after framing receipt-shaped worker text:

```text
ARC_DISPATCH_SESSION={"agent":"claude","session_id":"4f4bf298-958f-4751-8782-d8688ff808a6","name":"Review branch"}
ARC_DISPATCH_SESSION={"agent":"codex","session_id":"aaaaaaaa-1111-1111-1111-111111111111","name":"Review branch"}
```

`name` is optional. Add `"owned":true` for reader-requested work. No other `owned` value qualifies. Codex requires a full UUID. Claude accepts a full UUID or eight hexadecimal characters from background launch. Resolve within the named provider's current project. Detached wrappers must capture identity before printing.

## Standalone observation contracts

Arc identifies the session from provider frames or from Claude registry entries bound to the launch. Claude print also accepts a new native user record matching its session hint, physical directory, and submitted prompt.

The comparison of a Claude user record with the submitted prompt ignores whitespace at the edges of both. For a prompt that is not a slash prompt, all other text must be equal. A slash prompt also matches the command record that Claude saves for it, after Arc normalizes the tags and whitespace of both.

Keep native identity separate from relationship readiness. Receipts retain accepted source identity, pinned directory, physical cwd, opening length, and digest. Unknown paths require a launch-private binary pathname-digest set and immutable bounded manifest. Preparation failure preserves ordinary launch and output observation, with relationship evidence unavailable. Recovery never reconstructs the prelaunch set or replenishes its source allowance. A separate binding retains root witness identity.

Relationship verification of a standalone launch requires an existing launch cwd that resolves to the saved physical cwd. Shared cache entries retain successful verification across cwd removal. Each entry binds the exact receipt, binding witnesses, and their physical identities. Every read rechecks those files, scoped session identities, and the original provider opening. Changed or redirected evidence rejects the link. A missing cwd without retained verification establishes no link. Concurrent checkpoints preserve an existing entry when its verification matches. Discovery prunes cache entries when their launch folders no longer exist. Removing the cache discards retained verification.

Source observation and continuity share work allowance, cancellation, and deadline. Check stable Codex and background-Claude identities once during framing. Revalidate at publication against one coherent source revision. Source changes restart validation within the original cumulative allowance and deadline. Missing original receipt evidence cancels remaining source work. Preexisting, redirected, replaced, and conflicting sources cannot qualify startup evidence. Observed replacement stays refused across observations. Unsettled sources leave reports pending. Final stdout reports require accepted binding. Ready background baselines wait for source readiness.

### Process release and management

Arc publishes foreground native endings after one source check. Pending checks continue in the same supervisor within its deadline. While a check is pending, native completion sets `released: true` and `phase: "witness-pending"` on that monitor owner. Live or uncertain pending owners block acquisition until settlement. Dedicated unattended supervisors leave cwd before native release and before the wait for a print producer. Manual, attended, and library observations retain caller cwd.

Resolve explicit configuration selectors against launch cwd before admission. Absent Claude selectors stay absent, while receipts keep absolute transcript roots. Without selector evidence, Claude background launches retain saved reports but refuse native management, registry recovery, and capture. Logs, attach, and stop use the immutable background binding's original executable, cwd, and nonsecret selectors. A background job ID grants only that launch's management, without transcript identity or process termination authority. Registry disappearance supplies neither exit nor success evidence. The supervisor, output producer, and provider that Arc spawns with the standalone environment never receive `ARC_WINDOW` or the caller's `ARC_EDITOR_EXECUTABLE`. They receive the executable of the CLI process that starts them as `ARC_EDITOR_EXECUTABLE`. On Windows that value uses forward slashes. A private launcher on the launch PATH then runs `arc`.

Foreground process identity uses Windows creation and command data, Linux boot identity and start ticks, or macOS start and command data. Unavailable identity stays null. Changed commands do not prove changed process lifetime. Shell and Codex runtime launchers keep separate observation identities without native worker handoff. Background launcher identity supplies no worker ownership. Deadlines preserve captured exit evidence and otherwise retain unknown worker exit. Unavailable process lookup permits retry.

### Receipts and reports

Arc reserves a private launch directory in the [dispatch receipt store](data-sources.md#source-catalog) before it starts the worker. Bound complete serialized receipts before reservation. Retain reservation time, activation, requester, policy, prompt digest, completion route, and native argument/command-line digests. Bind prepared file identity before publishing accepted native turn identity. Missing root witnesses recover only matching binding bytes and identity. Observation admission checks complete saved bytes and status metadata. Retry transient publication replacement errors only within the finite deadline.

Immutable events retain private Markdown report paths and digests. Aliases supply no authoritative bytes. Refresh reads launch-private reports through retained physical identity. Claims and dispositions bind exact events. Receipts supply no usage or billing evidence. Relationship discovery retains reader ownership and original-source cost attribution. [`run.ts`](../cli/src/run.ts) owns dispatch-marker output, separate from worker output.

The final event of a read-only `arc run claude` launch keeps the calls that `permission_denials` in Claude's result lists. The list never changes the outcome, the report or its availability, whatever its form. The event keeps the first eight calls that name a tool and counts the others. A tool name has at most 100 characters, and an operation and a reason have at most 300 characters each. An operation follows the subject rule of activity rows and can hold private text, which stays in the event after Arc empties `stdout.log`. When the list and the count pass 6 KiB of JSON, Arc cuts the longest operations and reasons to one shared length.

The reasons come from the transcript that the launch accepted. After the last source check and before it publishes the event, the supervisor of a run with blocked calls saves how the worker ended, so a later monitor can publish the outcome if the supervisor stops first. It then reads that transcript once and matches each call by its `tool_use_id`. The read checks the same file identity, folders and opening digest, and skips a line above 64 KiB. It stays within the remaining work allowance. Arc checks the time and cancellation before each slice of at most 64 KiB and after the last one. It stops the read at the first check after one second, or after half of the time before the deadline when that is shorter. Arc reads a reason only from a record of an auto mode denial, as the text between the recorded lead and advice. A transcript that Arc did not accept, a pending source check, an ending that does not save, a read that does not finish or any other record layout leaves the reason null. Arc does not retry the read, and a later observation publishes no event for a changed list of blocked calls alone. A refreshed event copies the list.

Discovery drops a removed launch folder's receipt claim when it next reads the store and publishes the updated links. If the receipt supplies the only link, the session lists without a parent and the parent's cost excludes it.

Saved response reads reuse provider reducers and bounded forward recovery through the accepted scoped catalog. Keep complete raw JSON text through 49 MiB before metadata reduction. Each source retains at most 512 MiB of conservative payload charge. Retain at most 32 sources. Frozen UTF-8 reports have an independent eight MiB limit. Claude agreement requires complete final text and message identity. Codex requires exact native turn identity. Hosted prompt agreement also accepts a nonempty saved prompt that equals the cleaned launch prompt. Codex response agreement ignores whitespace around the recorded answer, and the report keeps the live text. Missing evidence stays pending. When no receipt write needs a retry, Arc skips ended evidence that disagrees while it can confirm the same file revision and root observation. Receipt errors preserve observations for retry without changing accepted delivery.

Hosted waits end at channel deadline or disconnect without changing workers. Event indexes have bounded segments without a total launch or event-count limit. Status omits disposition text and native ending evidence. Exact-event reads retain both. `DispatchReceipts.status` owns projection and page sizing.

Immutable write-lock successors serialize writes and dead-owner recovery. Successor and release files preserve ownership history. Live or uncertain owners retain locks. Windows refuses to replace a launch file while a reader holds it open. Launch-folder writes retry transient rename failures. Outcome publication retries under its acquired write lock. Identity checks detect observed replacement and redirection, without protecting concurrent metadata-preserving rewrites.

### Output capture

Detached providers write inherited files independently of supervisors and editors. Private stdout and stderr have no total size limit. [Output of a closed launch](#output-of-a-closed-launch) states when Arc empties the private `stdout.log`. Keep stdout, stderr, combined diagnostics, native Claude logs, and frozen responses distinct. Requested aliases remain separate from result observation.

Claude native capture holds an exclusive output claim and drains bounded slices from durable positions. Native terminal evidence ends capture after remaining bytes drain. Exhausted drains retain positions and private output for recovery. Capture checkpoints keep private positions and alias physical identities. A separate receipt lock reloads committed positions before append. Preserve another launch's alias. Without an alias witness, resume private output only.

Requested print logs use a separate capture process, forwarding provider PID and close events to the finite supervisor. `output-owner.json` retains ownership, state, and source failures. While the provider runs, the producer retries a stalled or busy flush every 50 ms. After close, the pause starts at 50 ms and doubles after each stalled or busy turn, up to 30 seconds. Committed progress resets it to 50 ms, including source positions and log bytes that another capture commits between two turns.

On a source checkpoint, the first turn after close that cannot open, write or trim the requested log starts a minute. The first turn that finds the minute gone and the same fault ends the drain. Committed progress, or a stalled turn with another cause, clears the minute, and the next turn with the log fault starts a new one. When a turn that is itself a log stall finds committed progress, the new minute starts on that turn. A busy turn leaves the minute running, and it never ends the drain. A busy turn can pause past the end of the minute. If the minute expires before a log-stall pause starts, the producer retries without a pause.

Receipt-lock contention, a failed checkpoint or queue file write, held boundaries and combined checkpoints keep the fixed drain deadline after close. No other pause passes the end of the minute, and no pause passes the drain deadline. `produceStandaloneOutput` owns flush retries and drain allowances. Source failure ends capture while inherited provider files remain.

Print captures with source checkpoints publish bounded slices from private `stdout.log` and `stderr.log` directly to the requested log alias. They retain source positions and identities in `capture.json`, with an empty `worker.log` as an identity witness. Each pending slice retains its channel and end position before alias publication. While the slice stays unpublished, each flush queues the output that arrives behind it in `capture.json`, stdout before stderr. A flush that fails publication first queues the rest of the output it read, then the output of later channels. Each queued boundary enters the private `capture-queue.log` in arrival order before `capture.json` names it. Boundaries past the checkpoint allowance wait in the queue file, and retries read them after the checkpoint slices.

A capture that starts after a producer ended or failed a checkpoint save takes the queue file boundaries that the checkpoint does not name, ahead of later output. Such a record that stops partway or fails its checksum leaves the order of later output unknown. The capture deletes the queue file when the queue drains. A new queue truncates a queue file that a drain could not delete. Retries publish the queue in arrival order, within the current byte allowance. Before a slice publishes, the capture reads the queue file records that the checkpoint takes next. A record that cannot be read leaves the slice unpublished and the checkpoint unchanged. A close that reaches the byte allowance of a channel with output left reports the log incomplete, even with slices still queued. Recovery then drains stdout followed by stderr within each source allowance. Failed alias writes leave source positions uncommitted for retry. A running producer keeps capture alive while publication stays pending.

A transient failure of the checkpoint or the queue file leaves the previous checkpoint in place for a retry. The retry writes the boundaries of a failed queue file write ahead of later output. Until the retry succeeds, the capture keeps its write lock, so no other capture publishes output that follows those boundaries. A capture that closes before the retry tries the write once more. If that write fails, the capture writes `capture-write.lost` and releases the lock. If the capture cannot write that file, it keeps the lock until its process ends, and later recoveries report the log incomplete until then.

Every deferral names itself in its lock record. A capture that takes the lock after such an owner's process ended first writes `capture-write.lost`, because the owner can have lost boundaries that it observed. If that write fails, the capture does not take the lock, and its recovery reports the log incomplete. A queue record that stops partway or fails its checksum writes the same file. Only a confirmed absence of the file admits later output. A failed metadata lookup of the file does not write the file.

A flush whose lookup fails queues no new output. It keeps its new boundaries and the write lock, as after a failed queue file write. The flush still publishes the queued output and the complete records that follow it, because their order is known. It publishes no output past the saved queue. A saved queue that reaches the end of both sources completes the log.

After an access or sharing fault, the capture retries, and a later flush whose lookup confirms the absence of the file queues the held boundaries ahead of later output. After any other fault, the first output past the saved queue looks up the file again. If that lookup confirms the absence of the file, the held boundaries join the queue and capture continues. If that lookup fails too, the producer ends capture.

A live capture retries its flush every 50 ms until its final drain. That drain ends capture if its lookup still fails, or if the drain deadline passes before a lookup. Without held boundaries, capture writes no marker, and the next recovery after the fault clears completes the log. With held boundaries, the capture retries the queue file write when it closes, as a capture that closes before the retry does. If the fault cleared and the queue file write succeeds, that retry saves the held boundaries and writes no marker. If the lookup still fails, the capture writes `capture-write.lost`, and the log stays incomplete past the saved queue, even after the fault clears.

A write whose lookup fails at the start of a new slice publishes nothing. While the file exists, captures publish the queued output and the complete records ahead of the lost boundaries, and then report the log incomplete when later output arrives. If every boundary was saved and recovery reaches the end of the source output, recovery reports no incomplete log. Each write that starts a new slice checks the metadata of `capture-write.lost` once. A launch without an outage makes one lookup per published slice.

Alias tail trimming follows source publication. A failed trim retains committed source positions. The producer retries a failed trim and an alias that it cannot open on the pause schedule and limits of the drain. An absent or replaced alias loses publication authority while private output continues.

Capture initialization selects its mode from the accepted checkpoint. Combined captures and recovery without a checkpoint retain private output in `worker.log`. Background Claude capture retains its separate native log path.

`FrameStream` and `logChunks` own frame and read-chunk limits. Versioned checkpoints keep completed frames, bounded pending bytes, and file identity. Recognized versions check device, inode, and minimum size before restoring positions. Missing, replaced, or truncated output supplies no new report. These checks prove neither prefix integrity nor historical truncate-and-regrow detection. Older versions remain readable. Unknown versions restart from original output.

Checkpoints encode at most one 49 MiB pending frame as base64. JSON allowance also covers an eight MiB report and retained native message identities. Serialization and parsing have no hard latency bound. Appends share one cumulative allowance and deadline. Snapshot EOF alone does not establish work exhaustion.

### Output of a closed launch

The first supervisor of a foreground launch can close the launch and then empty its private `stdout.log`. The launch keeps every other file. The provider transcript keeps the history. The supervisor closes the launch only when all of these are true:

- The final event is `succeeded`, and its saved report is readable.
- The accepted session and startup records are saved, and no source check is pending.
- The supervisor read every byte of `stdout.log`.
- With `--log`, the print producer ended within 30 seconds after the source checks and saved `finished`. The requested log is the original file and holds every byte of both channels.

Any other launch keeps its output, and `arc dispatch monitor` can resume its observation. That includes a failed, timed-out or recovered run, a background launch, and a `--log` launch without a producer process. While the supervisor waits for the print producer, `arc dispatch monitor` refuses the launch.

The supervisor flushes the receipt, final event, their anchors, report, state, observation, and requested log. It then replaces the monitor owner with a record that has `released: true`, `phase: "closed"` and no process number. Every later monitor refuses that record, and `arc dispatch monitor` returns the saved status. The supervisor empties the file last, through a handle that it opened before the worker started. If that step or any step before it fails, the output stays. After a power loss, the order of these writes depends on the file system.

The worker appends to `stdout.log`. A process that outlives the run therefore leaves only its own later bytes there. Output that such a process writes after the supervisor compares the size of `stdout.log`, and before it empties the file, is lost. Arc does not copy its later `stderr.log` text to the requested log.

### Attended launches and refusal

Attended Codex uses interactive arguments and inherited terminal I/O. On Windows, the console supplies the input when the CLI has terminal output and no terminal input. Its exit supplies no final response evidence. Writable attended Claude attaches only after background binding. Terminal failure retains the launch and result. Terminal scripts carry the selected receipt root and nonsecret selectors into existing terminal environments.

Claude background launch refuses untrusted working folders, including new folders within trusted ones. Codex exec refuses untrusted folders outside Git. Publish recognized refusal as failed only with nonzero exit, no signal, blank stdout, and complete reads of both logs. Growth during reading makes a log incomplete. Resume retains recognized refusals without rereading logs, and preserves saved provider messages when logs become unreadable. Other endings without acknowledgment or native turn keep their outcome and add the first stderr line to the reason.

Standalone callbacks require proven daemon parent authority and remain unavailable. Use `cli/test/run.test.ts` and `dispatchreceipts.test.ts` for identity, replacement, observation, and capture checks.
