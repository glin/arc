# Catch up on unread responses

For “catch me up since I last read” or “summarize unread responses,” read the current Arc session.

```sh
arc session --unread --json
```

Use the following command when the reader names another session in the same window.

```sh
arc session SESSION_ID --unread --json
```

If Arc refuses because you are outside Arc, summarize the current conversation without calling it unread. If Arc asks you to omit `--window`, retry without it. For any other refusal, report it and do not answer from the current conversation.

Compare the received turns and responses with `turnCount` and `responseCount`. If the harness cuts the output short, read byte ranges through a pipe. Both commands read to the end and keep UTF-8 characters intact.

In a POSIX shell or Git Bash:

```sh
arc_range() {
  arc session ${3:+"$3"} --unread --json |
    LC_ALL=C awk -v first="$1" -v after="$2" '
      function boundary(n) {
        while (substr(line, n, 1) ~ /[\200-\277]/) n++
        return n
      }
      {
        line = $0 "\n"
        start = boundary(first + 1)
        end = boundary(after + 1)
        printf "%s", substr(line, start, end - start)
      }'
}
arc_range 0 16384
arc_range 16384 32768
arc_range 0 16384 SESSION_ID
```

In Windows PowerShell 5.1:

```powershell
function Read-ArcRange([int]$First, [int]$After, [string]$SessionId) {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $sessionArgs = @()
    if ($SessionId) { $sessionArgs += $SessionId }
    arc session @sessionArgs --unread --json | ForEach-Object {
        $bytes = [Text.Encoding]::UTF8.GetBytes($_ + "`n")
        $start = [Math]::Min($First, $bytes.Length)
        $end = [Math]::Min($After, $bytes.Length)
        while ($start -lt $bytes.Length -and ($bytes[$start] -band 192) -eq 128) { $start++ }
        while ($end -lt $bytes.Length -and ($bytes[$end] -band 192) -eq 128) { $end++ }
        [Console]::Write([Text.Encoding]::UTF8.GetString($bytes, $start, $end - $start))
    }
}
Read-ArcRange 0 16384
Read-ArcRange 16384 32768
Read-ArcRange 0 16384 SESSION_ID
```

Keep the same session selection. Use the previous range's end as the next start. Continue until you reach the closing JSON and account for both counts. Repeat the first range at the end because each range reads the current marks again. Start again if either count changed.

Catch-up leaves read state unchanged. Use `arc read` or `arc filter` only when the reader asks for that action.
