# Questions and recovery

[`questionrecovery.ts`](../extension/src/questionrecovery.ts) owns persistence. [`agenthost.ts`](../extension/src/agenthost.ts) joins saved and live questions. [`questionrecords.ts`](../extension/src/questionrecords.ts) reads answer evidence independently of ordinary transcript cursors.

## Recovery and delivery

Save questions in workspace storage so they can outlast the child. Permission requests cannot recover after restart. Failed capture leaves the live question answerable and reports the save failure. Arc saves both the attempt and the outcome when the reader answers a live question, except that an entry whose delivery is already unknown records no second attempt. Either save can fail, leaving the question marked unanswered even after delivery. Never retry automatically. Readers must check the session before answering saved questions again.

A saved Codex question can return when its child exits, even while the editor stays open. A restored Arc tab reads its recovery origin from webview state. Arc saves the origin in workspace storage when it reads it from a restored page or adopts an editor tab. Repair reads that saved origin. The open command also reads it when Arc holds no editor panel and an Arc tab remains in any editor group. With no Arc tab in the editor, the command keeps the host's current origin. Immutable lease successors grant one replacement activation delivery ownership after predecessor release or proven process death. Another origin cannot acquire an absent activation's questions. Unknown process liveness blocks recovered delivery. Live panel answering remains independent of recovery ownership. A saved question that no live session asks shows only in the window that owns it. A live request that repeats a saved question of an earlier activation is answerable even when the earlier delivery is unknown, so the agent can receive an answer twice. A window that does not own the question yet saves the new outcome once it owns it. Until then, automatic resume, messages from agents, queued ones included, and the prompt that follows an agent's own compaction wait for the hidden question. A queued prompt of the reader does not wait for it.

Preserve source identity and original question indexes separately from transport IDs. Match fresh native requests by source identity and answer through their current transport. Repeated wording with another identity is a separate request. Unmatched current requests block contextual answers to older questions. Transcript-only questions never become actionable.

A reader answer explicitly resumes a stopped session. Recovered Codex async answers use their original envelope in a new prompt. Other nonsecret questions use identified contextual answers without a fresh native request. Secret answers require fresh native requests and never enter saved answers or recovery prompts.

Persist recovered attempts before provider input. Confirmed acceptance settles delivery. Unknown delivery blocks another submission of the saved question. Completed live answers stay hidden in their capturing activation. Replacement exposes remaining unknown delivery. Exact source evidence reconciles captured identities, including another client's Codex answers. Claude shutdown interruptions leave captured questions unresolved. Clear and Codex `/new` durably close predecessor questions before resetting. A closed question stays closed when a later outcome is uncertain.

## Codex asynchronous questions

`delivery: async` identifies messages returned without ending the model's turn, including items with `phase: final_answer`. Exclude them from `Turn.summary` and turn outcomes. A recorded message without a titled question joins the [reply list](turn-cards.md#card-and-disclosure-contracts) that the card draws as its response. A live one stays an ordinary Activity message until Codex records it. Only titled `questions` entries create asks. [`codexwire.ts`](../extension/src/codexwire.ts) owns Activity projection.

Question IDs are JSON text of `["request_user_input_async", itemId, index]`. Keep original indexes when answering only part of an ask. Async questions survive turn completion because no server request waits for their answer. [`codexreply.ts`](../extension/src/codexreply.ts) owns the reply envelope:

```text
<send_user_message_question_reply>
[{"questionItemId":"QUESTION_ID","question":"QUESTION","answer":"ANSWER"}]
</send_user_message_question_reply>
```

Each answer joins picked labels and written text with commas. Send through `turn/steer` while the question's turn runs. After completion or definite steer refusal, send the same text as a new prompt on the original thread. Both paths wait for skill admission. Stop cancels unsent answers through admission, steer refusal, and fallback preparation. Stopped unsent answers, admission failure before input, and prompt refusal offer the question again and release delivery state. Unknown steer or prompt delivery never retries.

An explicit CLI answer names one current question through `--answer-question`. It requires an ended native turn in the existing live child. Recovered questions, synchronous questions, permissions, and secrets refuse this operation. Durable recovery owns named-answer admission and saves the attempt before native input. Missing saved identity, unknown delivery, changed source, unavailable ownership, and failed attempt persistence refuse input. Accepted partial answers preserve the remaining questions and their original indexes. Definite refusal releases only its matching attempt. Failed outcome persistence retains unknown delivery across activation replacement. [Window contracts](window-channel.md#named-question-answers) owns other admission and queue handling.

A new thread closes earlier-thread questions. Dismissal sends nothing, so the card's button reads `Dismiss`. An envelope-only user message answers named questions, including replies from another client. Close an ask only when all its questions settle. Surrounding text makes a message ordinary prompt text.

Saved async items use `event_msg` / `item_completed` with `AgentMessage`, `delivery: "async"`, `phase: "final_answer"`, and `questions`. The adjacent `function_call` is not a repeated response. No `response_item` repeats the text, and `task_complete.last_agent_message` excludes it. [`codex.ts`](../extension/src/codex.ts) owns saved-item projection. It marks a saved item without a titled question `toReader`. An update that Arc already holds gains no mark when a saved item joins it, and it loses its mark when that item has a titled question.

## Synchronous questions

The panel omits `collaborationMode` on `turn/start`. Codex refuses synchronous `request_user_input` in default mode and uses prose instead. Synchronous question cards therefore come from another client's thread. Async questions also work on panel-started threads. The server accepts answers outside offered options unchanged. The tool schema excludes Other because the client supplies free text.

Codex questions carry `isSecret` and `isOther`. Read `isSecret` to hide secret answers on answer tabs. Ignore `isOther` and offer written answers on every question.

## Question recovery contracts

Store captured payloads, dispositions, settled identity barriers, and activation leases beneath the workspace partition. Claims stay exclusive across windows. Unresolved and unknown entries never enter age or history eviction.

Arc reuses source lookups only while it synchronously publishes one waiting state. [`extension.ts`](../extension/src/extension.ts) owns that cache. Later publications and answer-time checks resolve sources again. Store snapshots and ownership checks remain independent.

Identified Claude context replies have a 2 MiB frame limit and five-second deadline. Check complete reordered envelopes before parsing. Framing buffers and unrelated stdout remain unbounded.

Question Markdown preparation caps combined request text at 64 KiB before parsing. Larger requests retain complete escaped text. [`composerview.ts`](../extension/src/composerview.ts) owns rendering and its cache. Keep answer identity outside that cache.

Use `agenthost.test.ts` for saved identity, leases, unknown delivery, secrets, and reset closure. Use `codexwire.test.ts` and `codex.test.ts` for async wire and disk behavior.
