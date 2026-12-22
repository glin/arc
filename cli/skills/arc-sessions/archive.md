# Rename and curate sessions

## Change labels, pins, and archive state

1. Start with `arc sessions --window WINDOW_ID --json`. List every page as [List sessions](SKILL.md#list-sessions) describes. When Arc refuses the cursor, discard the rows from that listing and restart once without `--cursor`. Listing changes no state, so retry the same cursor once after a timeout or an unavailable catalog. Then rank known Needs input and unread work before idle sessions. Preserve unknown, stale, and incomplete facts.
2. Bounded reads leave reader attention unchanged.
3. Curation accepts an explicit identical-payload retry with the same request ID in the same activation. The commands are `arc label add|remove SESSION_ID --label NAME`, `arc pin SESSION_ID`, `arc unpin SESSION_ID`, and `arc archive SESSION_ID`. Each takes `--dry-run`, `--window`, `--request-id`, and `--json`. A dry run checks window readiness, a unique scoped ID, and archive or pin refusals. Run the dry run of an archive without `--force`, because its `reason` decides whether `--force` applies. When the dry run passes, or its `reason` permits `--force` under step 6, run the real archive directly after it. A dry run does not check whether a later save will succeed. Arc retains no dry-run result, so a retry checks again. Give the real action a fresh request ID.
4. Establish a bounded set from the reader's request and scoped session identities. Establish completion or inactivity from a fresh scoped listing with `facts: current` and `runStatus: done` or `runStatus: none`. Completed turns from `arc session` alone do not establish current run status. When the completed-set grant below applies, it covers unread sessions and hidden attention. Do not ask the reader to show Arc then.
5. Arc lists a session as `subagents` or `background` while it has no record that the work ended, and that can outlast a crashed or killed process.
6. A request that names a session grants `--force` for that session and no other. When the dry run refuses with a `reason` that offers `--force`, archive with `--force` and ask no second question. This includes the `reason` for a hidden panel, although it says to show Arc. A `reason` that asks for the reader's confirmation is the exception. Tell the reader that the archive can end background work in the session, and ask for the confirmation that the `reason` names. Pass `--force` only after the reader gives it.

Commands curate one session at a time. Archive removes the pin and keeps the current turn and any open question. Unarchive preserves labels and reader state and leaves the session unpinned.

## Rename a session

Rename your own session when the reader or a skill asks. Get its ID from `CLAUDE_CODE_SESSION_ID` in Claude or `CODEX_THREAD_ID` in Codex. Rename another session only at the reader's request. Find its complete ID in the selected window's scoped listing.

Pass the ready window's `hostId` as `WINDOW_ID`. Use a fresh lowercase UUID for the first request.

```text
arc rename SESSION_ID --name NAME --window WINDOW_ID --request-id WINDOW_ID:UUID --json
```

- `applied` confirms the new `name`.
- `refused` means Arc sends no rename. Report `reason`. If it ends with a `/rename` command, give the reader that exact command on its own line.
- `failed` means Arc has no confirmation. Report `reason`. The new name can still be present.
- `unknown` leaves delivery uncertain. Preserve the selected window, name, and request ID. Retry only the identical request with that ID, and only when directed.

Use a fresh ID for a new attempt after `refused` or `failed`. Rename has no dry run.

## Archive a completed set

Running, Needs input, completed unread, hidden, and unavailable sessions refuse archive without `--force`. Pass `--force` only with explicit reader authority. A request such as "archive my finished sessions" grants `--force` for the completed members of that set. Completion requires the fresh listing described above. The grant excludes running, waiting, Needs input, background, stale, unknown, and unavailable sessions. It also excludes a session whose refusal asks for the reader's confirmation, even when the listing reads `done`. Leave excluded sessions out and name them to the reader. Archive one only when the reader names it, under step 6 above.

## Archive this session

Archive this session only at the reader's request. Skip the dry run. The request grants `--force` for this session and no other. Get the session ID from `CLAUDE_CODE_SESSION_ID` in Claude or `CODEX_THREAD_ID` in Codex. Finish every other task and end all background work first. Never archive it with background work running. Then run this as your last tool call. Write the session ID, window ID and UUID as literal text.

```text
arc archive OWN_ID --force --window WINDOW_ID --request-id WINDOW_ID:UUID --json
```
