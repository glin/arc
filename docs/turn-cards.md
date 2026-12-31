# Turn cards

[Session list](rail-and-navigation.md) owns session headings and list behavior. [Panel rendering](panel-rendering.md) owns browser updates. [Panel navigation](panel-navigation.md) owns response links and navigation. [UI design](ui-design.md) owns shared visual patterns. [Comments](comments.md) owns selection offsets and comment recovery. [Prompt delivery](prompt-delivery.md) and [attachments](prompt-attachments.md) own submission state.

## Card sources

Turn headers show model, effort, and recorded speed as separate fields. Arc hides the visible agent name when the header shows a model. A header without a model keeps it. Accessible names retain the complete identity. The model in a static heading also carries it as a native title. Child rows separate those facts with literal spaces, and a middle dot comes before `Mixed speeds`. Headers, child rows, cost detail entries such as `Main agent · Opus 5.5`, and prompt box status text use the compact model name. The prompt box model field reads a listed model's catalog name and falls back to the compact model name. Section summaries and model rows in the cost popover use the reading name.

A model ID that starts with `claude-` reads its [display name](data-sources.md#source-catalog) or its family name, such as `Opus 5.5`, in both forms. When neither names it, its compact name is the recorded ID minus a leading `claude-` and a trailing eight-digit date, such as `mystery-1`. A model ID that starts with `gpt-` reads its display name in both forms. Without a display name, an ID in the canonical form reads the hyphenated spelling, such as `GPT-6.1-Sol`. An ID outside that form, such as `gpt-4o`, reads the recorded ID. Any other compact name is the recorded ID minus a trailing eight-digit date, so a bare alias such as `opus` stays as recorded. Any other reading name uses a held display name, then the recorded ID.

Bedrock IDs use the base model's display name or family name. The namespaces are `anthropic.` for Claude and `openai.` for GPT. Each accepts an optional two-letter profile, `global`, `apac`, or `us-gov`. The base model also omits Claude deployment suffixes such as `-v1:0`. A catalog label for the full Bedrock ID, such as the one for the `us.` profile of a model, names that ID before the shared base-model label does. [Model display names](data-sources.md#source-catalog) gives the rule. If no name applies, both forms show the recorded Bedrock ID.

A live turn card reads the display name of a selected alias. With no selected or confirmed model, a live prompt card reads the applied default by its compact model name. A loading or unavailable default leaves the agent name. A live prompt card keeps the model, effort and speed that its prompt went out with, so a later pick changes only the next prompt. A queued prompt and a retry each take the settings of their own delivery.

The effort on a live prompt card is the selected one. Without a selection, a session with no answered turn shows the applied default. A Codex session and a running Claude process that recorded the last reply show the last turn's effort while the model stays the same. A new Claude process shows an effort only when the applied default is known and the last turn records the same effort or none. A Claude session on a newly selected model shows that model's applied default. The card shows no effort in every other case, such as a Codex session on a newly selected model, a model or effort pick that the agent has not answered, a prompt that joins a running Claude turn recorded at another effort, a model or effort that changes while the session's process opens, or a model whose catalog row does not list the effort. A clear card shows no effort.

A live compaction card keeps the model, effort and speed that Arc reads when the compaction starts. A Claude compaction that the reader or the session requests follows the effort rule above. Codex applies a picked model or effort with the next prompt, so its compaction card names the model and effort of the newest recorded turn. A compaction that the agent runs on its own names them too, for either agent. Before the first reply of its turn, it takes the settings of that turn's prompt or the current ones. A recorded compaction card names no model or effort in its heading.

In the Model control of the prompt box, a reply ID that the catalog lists in more than one context window reads the recorded ID minus a leading `claude-` and a trailing eight-digit date. A reply ID cannot name its window.

A running Claude turn with no reply takes the model in its card's heading and spoken name from the newest `model` attachment, without a window suffix. The effort beside it comes from the turn's newest [request record](data-sources.md#source-catalog), and only while that request names the same model. Without an effort, the heading shows the model alone, and without a `model` attachment it shows the agent name alone. The reply's recorded effort then replaces it. An effort from a request changes only the card's heading and spoken name. The heading keeps its form at the reply only when the reply comes from the same model at the same effort. A Claude recorded card keeps the agent name when its turn ends without a reply. A reply from another model clears the attachment, so the next turn keeps the agent name until a new attachment or its own reply.

Known differing tiers read `Mixed speeds`. Missing evidence suppresses a positive speed annotation, and cost detail explains the gap. Standard has no compact suffix. A lone retained context request supplies whole-turn speed only when the turn records exactly one request. These labels describe recorded settings, without promising delivered throughput. [Delegated attribution](accounting.md#delegated-attribution) owns child scope.

`turncard.ts` prepares the browser-facing card. Its `headingAgent` field carries the visible agent name, and is null when the card has a model. The separate `agent` field retains the complete agent name. Static headings retain an omitted name as visually hidden text. `webview/card.ts` draws it without repeating decisions about wording, status, marks, cost, context, or file meaning. Keep presentation decisions in the host projection when adding a field.

The folded running card shows the newest running tool, or the latest commentary when no tool runs. Commentary previews show inline Markdown link labels, preserve literal code and written entities, flatten whitespace, and stop at 120 characters. Markdown hard breaks separate words. Reference-style links remain literal. Activity keeps ordinary narration whole.

The projection reuses each commentary preview while its recorded update or live activity and source text remain unchanged. In-place text changes replace the saved preview. Preview storage follows the source object's lifetime.

`chipsOf` in [`turncard.ts`](../extension/src/turncard.ts) builds figures. The host resolves dispatched children through its catalog and appends their figure.

Card layouts and chip popovers share `DetailRowList` in [`webview/card-rows.ts`](../extension/src/webview/card-rows.ts). The host names the record collection. Popovers receive a row-rendering callback instead of importing row components.

`PromptLead`, `PromptSection`, and `PromptBlock` in [`webview/card.ts`](../extension/src/webview/card.ts) own prompt disclosures. Preserve their comment anchors when changing placement.

Auto places a record beside the response when the card content is at least 74em wide. The card stacks at smaller widths and keeps a prompt set to Below the response ahead of the record. One column puts the record below Activity. Compact keeps record details in the figures' popovers.

A [scheduled turn](glossary.md) replaces the `You asked` heading with `Scheduled wake`. A running scheduled turn shows `Still working.` in its heading. It is never unread and cannot be marked read, because a scheduled wake opens it and the reader's own turns carry the unread state.

[Card sources](timeline.md#card-sources) owns live activity reconciliation. [Snapshots and diffs](snapshots.md#diff-selection) owns file evidence. Do not infer missing state from a figure's absence or an incomplete child record.

## Activity

`Activity` in [`webview/card.ts`](../extension/src/webview/card.ts) owns filters, disclosure choices, and focus retention across completion and repainting.

`logOf` in [`turncard.ts`](../extension/src/turncard.ts) projects chronology and bounded tool runs. Trimming calls must preserve message positions, original totals, tool mix, and failures.

A text that the response draws has a brief row at its recorded place in Activity, with its first line as plain text. Every other reply and message has a bubble there. The panel cuts each bubble at the same height, and a saved page cuts a reply at a longer limit. A text over its limit has `Show all`. The newest reply of a card that lists replies has a brief row too, unless it matches no closed answer. Hovering over a brief row gives its time. A brief row has no control and takes no comment. The host sends the first line of a listed reply, and the panel reads the first line of a message from its HTML. Each of these rows counts as a message, except an empty reply in the panel. The reply count and the Replies filter hold the earlier answers, so the rows of the response and of Codex messages stay out of both.

Activity opens with every row on a running card. On a finished card it opens with the messages and replies that the response does not draw, and with no list when the response draws them all. `Show all activity` shows the whole record, and `Show messages only` returns to the view that a finished card opens with. Pressing a message or reply count shows every text that it counts. In the panel, an empty reply, which is an answer marked `no-response-requested`, stays out of the view that a finished card opens with, both counts and the lists that the counts open, and `Show all activity` draws it. A finished card whose only messages there are empty replies opens with no list. In a saved page, a finished card opens with every message.

Codex writes no completed command for one that it rejects before it runs. [`codexrejection.ts`](../extension/src/codexrejection.ts) reads such a rejection from the output of the script that asked for the command. It accepts two forms. A thrown rejection is the error that ended the script. A caught rejection is a JSON object that the script printed as a whole output block or as one line of a block, with exactly the fields `status` and `reason`. A line of a larger JSON object is no rejection when the object is the whole block, its first line does not end with `}` and its last line does not start with `{`. In any other block, each line is read alone, so a line of a larger object counts when it has the form of a caught rejection. In both forms the error must be complete, with nothing after it. Any other text leaves the row of the script as it is.

A script can print any text, so a caught rejection has two more conditions. The script's own code must call `exec_command`. No command that finished while the script was open may have an output that contains `exec_command failed: CreateProcess`. A finished command does not name its script, so it counts toward every script that is open. A command that finishes changes nothing for a script that already returned. One script gives at most 20 rejected rows. The rule misses a rejection when the script also prints a file with such text, or when a script that is open at the same time does. A script that returns through a later `wait` call gives no rejection.

A rejected command has one failed row, which reads `Rejected` and the command. The command comes from the rejection when the rejection quotes one. If the rejection quotes none, it comes from the script when the script holds exactly one `exec_command` call with a literal command and no command finished while the script was open. In every other case the row reads `Rejected command`. The rejection takes the row of its script, unless that row stands for a command that finished. It does when the command finished while no other script was open, or when the script's input contains the text of the command. Such a row then names the finished command, and names none when Codex recorded no readable text for it. It is failed, and counts in the `N failed` figure, when Codex recorded that command as failed or with an exit code other than 0. The row opens to the command and, in a box of its own, to the recorded reason. It is no subagent and has no cost.

A caught rejection adds no entry to `turn.failures`. It counts in the Activity figure and not in `Failed calls` on a subagent row, in the panel and in a saved page. A script that catches a rejection and then fails for another reason counts there as one failed call. The hidden step fields `rejectionReason` and `rejectedCommand` keep the reason and a command that only the rejection names. An export leaves both out because they can hold private text. A saved page says that Codex rejected the command, and names the command only when the script gives it. The script gives a quoted command when its input contains that text.

A call that Claude blocked keeps its failed row. The row opens to `Claude blocked this call. Reason:` and the recorded reason in a box of its own. Without a recorded reason the row gains no text. [`claudedenials.ts`](../extension/src/claudedenials.ts) counts the `toolDenialKind` values `automode-blocked` and `permission-rule` as blocked. A call that a person rejected, a call that was cancelled or interrupted, a check that gave no verdict (`automode-unavailable`) and an unknown value do not count. Only an `automode-blocked` record can give a reason.

The row of a command that started a Claude worker opens to one line for each call that Claude blocked in that worker. Without a recorded reason the line ends with `The result gives no reason.` A call whose input names no subject shows its tool alone. One row shows at most eight lines, and its last line counts every other blocked call of the row. When one row started several workers, their lines follow the order in which the commands started, then the order in which the workers of one command started. A command without a recorded start time takes the time of its row, and commands with the same time keep the order in which they finished. A turn keeps its last 60 steps outside an export, so the lines leave the card with that row.

The calls of a dispatched worker come from the facts that Arc reads for its `Dispatched` row, so they appear when the newest turn of the worker has ended, or when an unfinished one has recorded nothing for an hour. They cover the whole session of the worker and not its subagents. A call that was blocked after someone resumed the worker shows on the row of the command that started it. A worker that more than one command names belongs to the first command. A worker that only a dispatch receipt links names no command, so only its own card shows its blocked calls. The calls of a direct `claude -p` run in a Codex session come from its printed result, which holds no reason. When the window lists the session of that run, the reasons come from its session list facts. Those facts cover the end of the transcript that the session list reads, or the whole transcript after a wider read. When they do not cover the turn of the run, its reasons are missing and its lines say that the result gives no reason. A direct `claude -p` run in a Claude session links to the session that its printed result names. When the window lists that session, its lines come from its facts as those of a dispatched worker do. Otherwise the row shows no lines, because Arc does not read the blocked calls in that printed result.

A Codex command that no Activity row stands for uses the row of the script that started it, also when that script returned before the command ended. That is the only script of the turn that was running when the command started and whose input contains the command's text. When no such input contains the text, it is the only script that was running then. Without a recorded start time only the text counts. A script that returned while its cell still runs counts as running until a `wait` call reports the end of the cell. When a row takes the text of another command, it drops the blocked calls of the first. In every other case no row shows the calls. One row stores at most 64 blocked calls and counts the others.

The hidden step fields `blockedReason` and `claudeRuns` and the hidden turn field `blockedCalls` keep this text. An export leaves them out because they can hold private text.

Never put a native title on a row that draws Markdown, in Activity or in the response, because that title shows beside the panel hint of a link.

`snapCut` measures the last complete line box, table row, or image inside the message's height limit. The limit comes from its font size. Using the resized box as the limit creates a ResizeObserver feedback loop. Clipping updates interactive descendants' tab stops and measures again after expansion. CSS line clamping does not clip blocks containing `pre` correctly.

Marks summarize existing turn fields or the closing summary. They supply navigation, not another state source. Failed calls establish neither recovery nor a failed group outcome.

## Markdown disclosures

[`richtext.ts`](../extension/src/richtext.ts) owns disclosure grammar. It accepts balanced bare `<details>` with one nonempty `<summary>` first, to 32 levels. Attributes and other raw HTML stay escaped.

Pass Markdown to the renderer without pre-escaping it. Preserve recorded line breaks. Code, escaped tags, comments, and malformed disclosures must remain literal without truncation.

`richtext.ts` scans structure before Marked lexing, which otherwise consumes tight bodies as HTML. Marked supplies list and blockquote boundaries. Leading tabs expand before container recognition. Before masking literal content, position maps translate stripped lines and expanded tabs back to their original positions. Fragments share reference definitions before inline lexing. Each render keeps its own configuration.

`Summary` in [`webview/card.ts`](../extension/src/webview/card.ts) retains disclosure state through [`webview/summary.ts`](../extension/src/webview/summary.ts). Create descendant controls before restoring focus. Preserve comment offsets and original source when selecting or copying disclosures.

## Fenced code colors

The extension host colors fenced code in turn responses, Activity messages, and compaction summaries. Agent questions and saved session pages stay plain.

- These fence names get color, without regard to case. A fence with another name or no name stays plain.
  - Diffs: `diff` and `patch`.
  - Shells: `bash`, `sh`, `zsh`, `shell`, `powershell`, `ps1`, `pwsh`, `bat`, `batch`, and `cmd`.
  - Scripts: `ts`, `typescript`, `tsx`, `mts`, `cts`, `js`, `javascript`, `mjs`, `cjs`, `jsx`, `python`, `py`, `ruby`, `rb`, `php`, `lua`, and `r`.
  - Data: `json`, `jsonc`, `jsonl`, `yaml`, `yml`, `toml`, `ini`, and `properties`.
  - Markup and styles: `markdown`, `md`, `html`, `htm`, `xml`, `svg`, `css`, `scss`, and `less`.
  - Queries: `sql`, `graphql`, and `gql`.
  - Compiled languages: `go`, `golang`, `rust`, `rs`, `java`, `kotlin`, `kt`, `kts`, `swift`, `dart`, `c`, `h`, `cpp`, `c++`, `cc`, `cxx`, `hpp`, `hh`, `hxx`, `csharp`, `cs`, `c#`, and `hlsl`.
  - Builds: `docker`, `dockerfile`, `containerfile`, `make`, `makefile`, and `mk`.
- Keys, selectors, and attributes get the name color in the data, HTML, XML, and style fences. The other fences leave them in the text color. An HTML fence also gives that color to the properties of an embedded script.
- A Markdown fence colors `#` headings, list markers, inline links, `<url>` links, and inline code. Underlined headings, bare URLs, and reference links stay plain. A nested fence takes its language from the tokenizer's own names, not from the list above, so a nested `console` fence gets color. A nested fence in one of those languages gets the colors of that grammar, but its keys, selectors, and attributes stay in the text color. A nested `diff` fence, or a nested fence in a language that the tokenizer lacks, gets the inline code color.
- A diff gets one color for each added, removed, or header line. The code inside a line gets no color of its own.
- A fence stays plain when it has more than 32,768 UTF-16 code units or needs more than 2,048 colored spans. A Markdown fence stays plain above 8,192 code units, because the time of its grammar can grow much faster than its source.
- One message colors at most 65,536 code units and 4,096 spans, counted in document order. A fence that passes either count stays plain, and a later smaller fence can still get color.
- A fence that fails to tokenize stays plain, and the rest of its message keeps its formatting. When tokenizer setup fails, every fence stays plain.
- Highlighting adds only `<span class="tok-...">` elements. The text of the block does not change, and its final newline stays outside every span.
- Highlighting is an argument of `renderRichMarkdown`. `richtext.ts` holds the registered highlighter and never imports `codehighlight.ts`, because the worker and CLI bundles include `richtext.ts`.

## Command colors

The extension host colors the exact command that an Activity step row opens to, with the colors of fenced code. The one-line row, a folded card's running command, and permission cards stay plain.

- A `Bash` command uses the Bash grammar and a `PowerShell` command uses the PowerShell grammar. A `shell`, `shell_command`, `exec`, or `exec_command` step records no shell, so it uses the PowerShell grammar on Windows and the Bash grammar on macOS and Linux.
- The Bash grammar leaves heredoc bodies and their closing lines plain. The opener's `<<` is plain, its delimiter word gets the string color, and the rest of its line keeps its color. The PowerShell grammar leaves a here-string plain from its `@` to its closing `@`.
- The scan for these regions does not recognize an escaped quote in Bash `$'...'`, a Bash comment inside a double-quoted substitution, a backtick-escaped quote in PowerShell, or CRLF line ends in a Bash heredoc. With these, heredoc or here-string text can get color, or later text can stay plain.
- A command stays plain when it has more than 32,768 UTF-16 code units or needs more than 2,048 colored spans.
- One turn colors at most 262,144 code units and 4,096 spans, counted in row order. A command that passes either count stays plain, and a later smaller command can still get color.
- A command that fails to scan or tokenize stays plain. When tokenizer setup fails, every command stays plain.
- A row carries `commandColors`. For each colored piece of its exact text, it holds the gap since the end of the previous colored piece, the length, and the class index. The panel draws the pieces only while the row is open. Saved session pages do not carry them.
- Command colors have their own cache, apart from the fence cache. It holds at most 8,192 commands and 16,000,000 units of keys and positions, and drops the least recently used command first.

## Stored Markdown

[`richtext.ts`](../extension/src/richtext.ts) keeps rendered HTML in two stores in extension host memory. Every panel of one extension host shares them. An unchanged text reuses its HTML while its store holds it. Agent questions and saved session pages use neither store.

- `renderStoredMarkdown` holds turn responses, earlier answers, and mid-turn messages. `renderTurnCard` calls it for each loaded turn in every collection.
- `renderStoredCompactionMarkdown` holds compaction summaries. `renderCompactionCard` calls it for each compaction that a collection draws, and for each drawn compaction card when a model display name changes.
- The key is the code mode and the exact text. Plain and highlighted HTML of one text are separate entries.
- The turn store holds at most 16,000,000 UTF-16 code units of keys and HTML together. The compaction store holds at most 4,000,000. Each store counts only its own entries and drops its least recently used entry first. Neither store keeps an entry of more than 1,000,000 code units.
- The compaction store keeps no entry for an empty summary.
- Registering the fence highlighter clears both stores, because the HTML drawn before it has plain fences.
- Neither function takes an image resolver. `picturedFor` renders a text that contains `![` again for each panel, because a resolved image address belongs to one webview. A new input of `renderRichMarkdown` that can change the stored HTML must join the key.

## Card and disclosure contracts

`repliesOf` in [`turncard.ts`](../extension/src/turncard.ts) lists the [replies](glossary.md) of a turn, oldest first. It shares one order with `logOf`, so the list and Activity agree. A card carries `replies` only when the list holds an entry other than the response. A card without them draws the response with no row in Activity. An entry names its comment part and holds its HTML. The entry of the response holds none, because `summaryHtml` on the card holds it.

`Response` in [`webview/card.ts`](../extension/src/webview/card.ts) draws the newest entry whole. Under it, `responseTexts` in [`view/response-texts.ts`](../extension/src/view/response-texts.ts) adds the earlier texts that the Response setting names, newest first: none, each earlier reply, or each earlier reply and message. An answer that is not a reply, such as a repeated notice, stays in Activity under every value. So do the messages of a card with neither a reply nor a response. `SaidBlock` draws a text the same way in the response and in Activity: a filled bubble for a reply and an outlined one for a message. In the panel, the headline and the waiting marks do not read the list, so a listed Codex message changes neither. Copy Response copies the Markdown of the texts that the response draws, in the drawn order, with a Markdown rule between two of them. It reads the same `responseTexts` and the current setting when it runs, for an open and a closed card. The menu offers it on every card whose response draws a text.

`createCardRenderer` keeps which texts of each turn the reader opened with `Show all`. The state follows a text between the response and Activity, and from a live Codex message to its recorded one. It survives a repaint, a closed card and a session switch. A panel reload starts again. When a draw moves the text that holds the focus, the focus moves to the same control in its new place, or to the Activity word when that control is gone.

`SavedResponse` draws the list of a [saved page](export-session.md) and does not read the setting. It draws every entry whole, oldest first. The line above each entry after the first gives its age at capture, and hovering over the age gives the time. A response that matches no closed answer comes last, below a line without text. Every entry before the newest three is held back behind `Show N earlier replies`. Copy Response copies every entry, also those held back.

`DetailRowList` uses explicit child file and commit collections first. Ordinary native rows without them use parent rows. Dispatched rows without them use empty collections. Explicit empty collections stay authoritative. A child figure's files record offers no whole-turn diff, because it contains only that child's share.

`attributedFiles` combines parent and child files by recorded identity or normalized path and sums recorded counts. Arc attributes a path to one child only when no other child or the parent changed it. Browser membership uses recorded identity when available, otherwise the card's path spelling. Child commit membership accepts abbreviated and full hashes by prefix. Its commit record excludes landings.

File totals retain counted lines alongside unknown-count evidence. The footer explains each cause and whether counts are unknown or partial. Keep visible and spoken figures consistent. [`diffHalves`](../extension/src/view/stat-detail.ts) and [`webview/stat-chip.ts`](../extension/src/webview/stat-chip.ts) own zero-half rendering.

On an interactive turn card, `recordSections` passes the shared limit to `DetailRowList`. `BatchRows` in [`webview/card-rows.ts`](../extension/src/webview/card-rows.ts) implements the [turn card record list pattern](ui-design.md#turn-card-record-lists). The button stays mounted to retain focus. A fully revealed list stays open as it grows. The card and chip popover use the same row components.

The Commits section applies one limit across repositories and branches after grouping. A landing on a heading takes no row. The button counts commits, merges if every row is a landing, or rows if the list holds both.

`groupCommitRows` groups commits by branch within repository. The wire array remains flat. Host headings carry branch facts. The browser supplies times through `writeCardClock`. It also rewrites the copies of a commit's details and time in the native titles and the maker link hint, which the [hint rule](panel-accessibility.md#hints) places.

## Subagent and dispatched rows

A current Codex collaboration spawn supplies its recorded thread id and nickname. A machine-marked terminal notification takes precedence. Without one, a direct child rollout's terminal boundary can settle an open parent row as completed, failed, or interrupted. Terminal child usage attaches once. Project and lifetime spend discover child rollouts structurally.

[Card sources](timeline.md#card-sources) owns structural review attachment and parent-row precedence. The newest child outcome supplies state, and its transcript supplies model and usage. Descendants never flatten onto the root turn.

`agentFigures` and `agentDisplay` in [`turncard.ts`](../extension/src/turncard.ts) own child figure allocation and wording, including the dollars, duration, output speed, commits, files, and tokens order. An unfinished child without live evidence reports no recorded ending rather than claiming continued work.

Claude foreground tool counts come from Agent results. Background counts come from completion notices' `<tool_uses>`. Finished children without either count total their own calls. Codex children total their own calls. A `claude -p` row under a Codex parent supplies no tool count through that attachment path.

A `claude -p` command that Codex ran gives one row. Its name is the command's `--name` or `-n`, and `claude -p` without one. The row shows the recorded model with the most tokens when a priced result records one, and the model that the command names with `--model` otherwise. An alias such as `opus` from the command names no version, and `default` shows no model. The effort always comes from the command's `--effort` value. These two command values appear only at the right of the row, and cost figures do not read them. [`claudeprintoptions.ts`](../extension/src/claudeprintoptions.ts) reads the three values only from a plain command that a POSIX shell or PowerShell runs: one short command with one `claude` run, known options, and no unquoted expansion. Any other command gives none of them, and an option given twice gives no value.

`AgentRow` in [`webview/card-rows.ts`](../extension/src/webview/card-rows.ts) owns child navigation and figure keyboard controls.

A Claude turn card lists every subagent that has a request in that turn and prices it by those requests alone. A subagent can run again in a later turn, for example after a `SendMessage` resume. It then shows on its launching card and on each later card that holds its requests. A later card's row carries no duration, tool count, commits, or files. The launching row keeps those figures. A launching row whose turn holds none of the subagent's requests reads as no billed usage. [Delegated attribution](accounting.md#delegated-attribution) owns the rule that places each request in a turn and the cases it leaves on the launching card.

Background children can outlive a completed, failed, or interrupted newest turn. The newest card includes carried subagents in the same live-child count used by the session list and popover heading. An open Claude child with no write time from discovery takes its write time from its expected [child transcript](data-sources.md#source-catalog) path, so a fresh child counts before discovery lists it. A session ID that two Claude transcripts share gets no such check. A running or stopped newest turn counts none through `childrenOutliveTurn`. Open-child and background-command expiry belong to the session outcome sources in `turnrail.ts`, rather than browser timers. Keep row state, card counts, and session status on those shared answers.

Dispatched rows use catalog status and open the child's full session id. Their explicit files and commits include editor-action paths and repository directories. Arc marks figures as lower bounds when a child stops unfinished or a dispatched spend read is still pending. The parent's own files, commits, and ordinary subagent attribution remain separate. `movedDispatchedCards` compares contribution prints. Ledger completion, hydration, source changes, pending-source changes, and discovery readiness redraw affected cards through one `activity` message without transcript reads or catalog refreshes.

## Recorded command and commit contracts

Arc creates a commit row from a printed hash only when the activity that printed it can run Git. Git prints a space after the `]` of a commit header, so a line with text directly after the `]` is not a header. A header with no subject and no stat line is bare. A bare header makes a row when its command holds a literal `git commit`, with or without global options before the verb. It also makes a row when the command names `commit` and holds a nested command that Arc cannot read. A completed Codex command without a known folder counts as output without command text. In such output, a bare header needs white space after its `]`. Carriage returns alone do not count. That header then makes a row unless a completed Codex command of the same turn dropped a bare header with that hash. Literal Bash and PowerShell inspection also supplies repository candidates. Unknown targets and exhausted inspection leave navigation unresolved. Complete candidates resolve through exact objects and common Git directory identities. Competing objects, independent repositories, and inconclusive reads keep the hash unavailable for navigation. Unproved rows remain readable text.

A row keeps up to eight distinct headers printed for its hash. When only a later header has a stat line, the row shows the subject, head and figures of the later header.

A completed candidate lookup also compares subjects. Two subjects differ only when both are printable ASCII and neither starts with the other after trailing dots and spaces are removed. An empty, cut or wrongly decoded subject therefore does not differ. The row shows the printed header whose subject does not differ from the subject of the commit that Git found, and an equal subject comes first. When every printed subject differs and the commit is more than ten minutes older than the output that printed its first header, Arc removes the row and takes its hash out of the child's commit figure. A row with eight headers stays. A row also stays unchanged when its lookup is missing, incomplete or ambiguous, and when its full hash names another commit. An export makes no lookup and compares no subjects.

Quiet commits need command-scoped attribution. Claude uses the tool-call window. Codex uses a completed command's execution window. A turn-wide window includes unrelated parallel work. Recovery accepts exactly as many commits as the command's `git commit` count. Git timestamps use seconds, so selection widens the window to whole seconds. The repository count and head log also permit a quiet commit behind a trailing pipe.

Conditionals, generic or-else expressions, and command separators remain refused when success does not establish a commit. A guarded or-else qualifies only for one commit leading directly to `git log --oneline -1`. Final output must supply that log's hash. Its fixed `echo` fallback cannot print a log-shaped line. The repository candidate must match the witnessed hash.

Repository identity comes from `git rev-parse --git-common-dir`, rather than path containment. The branch is read with commits and retained, so later branch movement does not rename historical rows. If the command directory for a known hash is unavailable, Arc can resolve the hash through open folders using `git log --no-walk`. Every answering folder must agree on the full hash. The answer cache follows the open-folder set. Unknown commits never borrow an open folder's time window.

Fast-forward landings require `merge <ref>: Fast-forward` head-log entries inside the merge-call window. Later checkout entries identify the branch moved. Commit time never selects a landing. Each invocation remains separate, including repeated landings on one hash. A landing stays outside `turn.commits` and the commit total. Shared rows and figures present commits and landings together, such as `1 commit · 1 merged` or `1 merged`.

Capture the merged branch with the landing. Use the named ref, or the first branch from `git for-each-ref --points-at` excluding the branch moved. A later lookup loses that answer after branches move or disappear. `attributedCommits` merges child commits by `sameCommitSha`. The child's row wins a duplicate, preserving its maker. Turn figures, accessible names, and session totals use that merged list.

Codex child navigation also requires verified direct-parent evidence. `codexhistory.ts` classifies both raw streams and rejects conflicting ownership operations through the commit and evidence commands. Creation must finish before the matched commit starts. Missing or inconsistent intervals refuse navigation. Each source retains at most 256 operation facts and 33 combined relationships, commit identities, and output pairs. The worker retains one parent cursor and at most eight child cursors, evicting the least recently used. Resume requires the last pending token on the same child revision.

The host reserves at most 1 MiB per request and 64 MiB per physical source revision before dispatch. Accepted pending, complete, or exhausted replies replace reservations with actual bytes read. Stale, cancelled, rejected, and lost replies retain full reservations. Shared parent or child revisions reserve sequentially. Aborting releases both revision admissions while retaining its full reservation. Unfunded head and anchor checks end exhausted. Complete replies require both revisions and complete classified coverage. Parent-only changes invalidate navigation independently of spend. A complete reply still answers for the rows that stay after a subject comparison removes another row.

`CommitRepositories` binds saved direct observations to commit occurrence, accepted source stamp, full hash, surviving checkout, and common Git directory. Physical root and common-directory identities, Git identity, and the exact object must validate. Validation expires after thirty seconds. Repeated reads share bounded answers during that interval. Replacement directories and matching clones supply no replacement proof.

Rows retain repository grouping while validation runs and while the source only grows. A row has no directory until a check of its current source revision passes. The row keeps that directory while its source revision, root and common directory match, also after the check expires.

The end of the last check of a round requests a `commit-repositories` redraw. `CommitRepositories` spaces these redraw requests at least five seconds apart. A round that ends sooner requests its redraw when the five seconds pass.

An unmerged `commit-repositories` refresh skips the validation of saved proofs. Capture and rebind still queue Git work. A redraw request merged with a request for another reason validates the proofs that went out of date. A refresh that checks queues each out-of-date proof once in a round.

A failed check gets one more try at the end of its round. That second try drops the held Git reads of its row when it starts. A redraw also leaves a row with no check of its current revision unchecked. The next refresh for another reason that reaches collection queues that check. A failed check removes grouping until a later successful check, including across revisions.

Opening validates an expired or grown proof first, and opens only when that check passes. Opening waits for the check of its own row, not for the rest of the round. Quiet recovery requires a usable directory. Fresh capture requires the original command directory and saved identities to survive. Coverage-qualified pruning removes only sources proved absent. The optional derived cache owns persistence. Deleting it discards these observations.

Commit opening rechecks the repository through `commitTarget` and `openCommit` in [`panelhost.ts`](../extension/src/panelhost.ts). Saved proofs restrict opening to their proven root. Otherwise [`RepositoryCommits.navigable`](../extension/src/gitcommits.ts) uses the recorded directory or its nearest existing ancestor, within 64 levels. A removed directory requires exactly one matching commit object in that ancestor's repository. The card retains its recorded directory.

`git.viewCommit` can select another open repository when its target is unregistered and consumes the lookup error. `git.openRepository` completion does not prove registration. The host must confirm the exact root through `vscode.git` before opening. A containing repository does not qualify. `sameRepositoryRoot` resolves symbolic links and junctions, falling back to literal paths when resolution fails. Windows and drive paths compare without case. Other paths retain case on macOS and Linux.

## Webview rendering constraints

Keep clock fields outside card content fingerprints. The shared clock updates mounted text only when its wording changes, preserving selection. `writeCardClock` owns card-specific clock fields. Session list clocks and their separate cache rules belong to [retained rendering](panel-rendering.md#retained-rendering-contracts).

The `activity` message's single-card form updates mounted content. Its list form replaces matching cards and draws the timeline once, retaining focus and selected text. A list draw supersedes held single-card updates. Full timeline draws own structural and layout changes. A full draw and a changed single-card update keep the topmost Activity row, opened row text or response block that the reader sees in place, so a reply that arrives above it does not move it. When the newest reply moves into a bubble, its same block holds the place, or the bubble when the cut hides that block. `uncoveredBounds` in [`webview/dom.ts`](../extension/src/webview/dom.ts) leaves out what a sticky heading or the Prompt box covers. A row that another run holds after the draw is found again by its id, and so is its opened text. When that row no longer shows, the next one holds the place, and then the top of the card. Repaint deferral must preserve comment editing, comment-list interaction, and active selection through the interaction owner.

[`webview/stat-detail.ts`](../extension/src/webview/stat-detail.ts) owns popover pinning, dismissal, and keyboard routes. Popovers mount on `body`, outside the document Tab walk used to leave a record. Escape keeps a figure under the pointer closed until pointer or focus departure, or another press.

Outer and nested record popovers keep separate anchors. The outer instance treats the nested instance as internal for departure checks. Suspend focus-departure handling while replacing rows, because removing focused rows does not represent reader navigation.

Interpretation-changing lines stay in the visible footer. Standing explanations stay under About these figures. Notes select the dialog role. The figure's description names the breakdown rather than those notes.

Panel resource addresses belong to their receiving host. Do not reuse another host's addressed card. Parse every host and browser message at the protocol boundary. A new message needs its union variant, parser branch, and handler. Browser code receives narrow ports rather than the object returned by `acquireVsCodeApi`.
