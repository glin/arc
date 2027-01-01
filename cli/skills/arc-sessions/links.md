# Report session links

Report known sessions as named Markdown links:

```markdown
[name](arc-session:<id>)
```

Link only destinations established in the window scope containing the invoking conversation. When supplied, `ARC_WINDOW` identifies that window. A successful operation with explicit `--window` does not establish the invoking window. Keep another or unestablished window's sessions as plain text with their known names and IDs. Never invent an ID or link an unverified destination. Never substitute a source hash, transcript path, short reference, or guess.

For lookup reports, use `arc sessions --window WINDOW_ID --json` rows with exact, nonnull `id` and `name`, neither listed in `truncated`, and `ambiguous: false`. Keep incomplete identities and ambiguous rows as plain text. A detailed `arc session` read returns `id`, without a session name. Pair it with an exact, untruncated name from an authorized source before linking.

For an accepted start with a `sessionId`, copy the string in the result's `link` into the reply. Arc builds it from the requested name and the returned ID. A `null` `link` means Arc cannot vouch for a link with that name and destination. Report the requested name, if any, and the `sessionId` as plain text. If naming failed, identify the name as requested and report the error. Do not claim that Arc saved it.

For session links you build from other sources, backslash-escape every ASCII punctuation character in the label to preserve the displayed name. The name `Plan **[draft](notes)**` becomes the label `Plan \*\*\[draft\]\(notes\)\*\*`. Percent-encode the raw ID once using UTF-8. Encode every character outside ASCII letters, digits, hyphen, underscore, period, and tilde. One decode must restore the exact returned ID without normalization. The raw ID `literal%2f` becomes `arc-session:literal%252f`. Keep parser-rejected IDs as plain text, including empty IDs and IDs containing whitespace, control characters, `/`, `\`, `?`, or `#`.

## Read a linked turn

For a turn link in a prompt, `[label](arc-session:<id>#<start>.<prompt ID>)`, run `arc session 'DESTINATION' --json` with the part in parentheses. At a `cmd` prompt, use double quotes. Arc never writes a quote, `$`, a backtick, or white space in a destination, so do not run the command with one that holds any of them. The command needs an agent running in Arc. If `turn` is `null`, report `reason`. `laterPrompts` holds prompts sent during the turn. The output leaves out commands, tool output, and the agent's text between steps.

## Link one turn

Copy the turn's `link` from `arc session SESSION_ID --json`, `arc session --unread --json`, or `arc session --at TIME --json` into the reply as it is. A press on it opens the session and goes to the turn. Never build or edit a turn link. When `link` is `null`, give the session name and the turn's start time as plain text.

To find a turn from its words:

1. List the sessions in the `ARC_WINDOW` window. Search the files that their rows name in `path` for a few distinctive words. The files are JSON Lines, so quotes and line breaks are escaped. A Codex file that ends in `.zst` is compressed, so search its decoded text, for example from `zstd -dc`. In your own session, skip the turn that asks the question.
2. Take `timestamp` from the record that matched. For a Claude record of type `attachment`, take `attachment.timestamp` first, then `timestamp`. Skip a record with no time.
3. Run `arc session SESSION_ID --at TIMESTAMP --json`. It also needs an agent running in Arc. If `turn` is `null`, try the next match, or report `reason` when none is left.
4. Check `prompt`, `laterPrompts`, and the matching record. Copy `link` only if they show the turn the reader described. Otherwise try the next match. Words that [the output leaves out](#read-a-linked-turn) do not rule it out.

## Where links open

These links require Arc's response-link support and open only inside its live extension panel. CLI JSON versions do not establish that support. Exported responses display only the label, without session navigation. Response links complement the existing Dispatched link. Preserve its `ARC_DISPATCH_SESSION` receipt, attribution, and delegated cost accounting.
