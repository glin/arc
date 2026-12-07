# Catch up on unread responses

For “catch me up since I last read” or “summarize unread responses,” read the current Arc session.

```sh
arc session --unread --json
```

Use the following command when the reader names another session in the same window.

```sh
arc session SESSION_ID --unread --json
```

If Arc refuses because you are outside Arc, summarize the current conversation without calling it unread.

Compare the received turns and responses with `turnCount` and `responseCount`. If the harness cuts the output short, read byte ranges through a pipe.

```sh
arc session --unread --json | node -e 'process.stdout.write(require("node:fs").readFileSync(0).subarray(0, 16384))'
arc session --unread --json | node -e 'process.stdout.write(require("node:fs").readFileSync(0).subarray(16380, 32768))'
```

Keep the same session selection. Overlap ranges by four bytes to preserve split characters. Continue until you reach the closing JSON and account for both counts. Catch-up leaves read state unchanged. Use `arc read` or `arc filter` only when the reader asks for that action.
