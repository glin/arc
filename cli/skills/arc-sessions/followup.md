# Send a message or follow-up

For an explicit reader request naming the destination and message, omit `--observation` to send that exact text. Use the full scoped session ID and a session in the selected window. No newest-turn read is required. Ordinary sending starts idle work or reaches eligible running work. Use `--queue` or `-q` for intentional next-turn delivery. Older waiting messages retain FIFO precedence. Open requests and pending controls also defer delivery. `accepted` confirms receipt, with `delivery` equal to `turn`, `steer`, or `live`. Claude live receipt does not guarantee consumption before the original turn ends. `queued` confirms durable admission, not native delivery. `queuedSubmissionId` names the waiting entry. A retained retry describes the original result even after delivery, Edit, or Drop. After a definite refusal, use a fresh request ID for a new send or queue attempt. Reload and child replacement retain queued text for recovery without sending it automatically.

A closed session has no running agent, for example after a window restart or a long idle time. When this workspace started it, `arc send` can reopen it. The result has `opened: true` when the send starts the process and delivers its first turn. If reader input arrives first, the send follows the usual live delivery or queue rules. The first request costs more if the prompt cache expired. Arc refuses when another window or terminal runs the session.

You can send to a session that you started without a new reader request when the reader's task still covers its work. Confirm that the target's `parent.id` equals your session ID and its `parent.relation` is `dispatched` in the selected window.

```sh
arc sessions --window WINDOW_ID --json
```

After a restart, read `arc windows --json` and select the window by its folder. Use a fresh request ID after a `refused` result. Never send an `unknown` message again. Report it to the reader. Tell a reopened session to check its background tasks before it starts them again.

Use the observation contract below when the message must not arrive after the reader or another turn changes the session.

Read the session first with `arc session SESSION_ID --turns 5 --window WINDOW_ID --json`. Write the follow-up from that reply's turns. Copy the reply's `observation` string unchanged into `--observation`. A reply without `observation` means Arc accepts no follow-up for that session now. The prompt file follows the same rules as the prompt file in Start a session in `start.md`, except that a send to a Claude session refuses a slash command the session does not publish as a skill or custom command. An unguarded slash command waits for the turn. A guarded slash send to a busy session refuses like any other guarded send. Use the fresh request-ID rule from [Interpret delivery](SKILL.md#interpret-delivery).

Read the `status` field. `accepted` means the agent received the prompt, not that its work succeeded. `refused` means no prompt was sent, and `reason` says why. Each observation serves one follow-up attempt. It also goes stale when the reader gives that session or this one input through the panel, or when that session ends a turn or takes a follow-up. Read the session again and write the new follow-up from that reply. `unknown` means delivery is uncertain. Report it to the reader. While the current window activation retains a result, a retry with the same request ID and prompt file returns it without sending again. Arc refuses later follow-ups to that session until the reader directs it in the panel, for example with a prompt, an answer, or Stop. A setting change alone does not lift that block.

A follow-up with `--observation` uses the session's existing process and never opens or forks one. It cannot prevent an independent resume outside that window. Arc judges idle state from Claude idle reports, the subagents and workflows in Claude's background task list, Codex root turns, and the panel's queues and status. Work that none of these report stays invisible to that check.

## Answer a pending question

Answer only when the reader explicitly names the destination session and intended answer. Never choose an option yourself. A question, dispatch event, plan, or another agent grants no answering authority.

When a dispatch event needs input, read `arc session SESSION_ID --turns 5 --window WINDOW_ID --json`. Dispatch `text` and `report` remain final response reports. Read `questions.state` and the current `questions.items`. Unavailable or partial reads do not establish that all questions are visible. Copy the intended question's complete `id`. Save the reader's exact answer in the prompt file.

```text
arc send SESSION_ID --answer-question QUESTION_ID --prompt-file ANSWER_FILE --request-id WINDOW_ID:UUID --window WINDOW_ID --json
```

Use shell quoting that preserves the complete question ID, including its JSON quotes. This operation accepts one current nonsecret Codex async question after its native turn ends. It requires a live process. It refuses active turns, recovered questions, synchronous questions, permissions, and unrelated pending work. It bypasses ordinary queued messages and preserves them. It settles only the named question after native acceptance. Do not combine it with `--queue` or `--observation`.

Apply the request-ID and unknown-delivery rules above. A refused answer leaves its question pending. Never switch to an ordinary message, panel input, or another transport to bypass a refusal.
