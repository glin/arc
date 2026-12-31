# Settings

Search for **Arc** in your editor's Settings. The gear in a session heading opens Settings, which changes the Timeline layout and Auto Compact settings. [Development](development.md#environment-overrides) documents environment overrides. [Performance diagnostics](performance.md#performance-capture) documents performance capture.

| Setting | Default | Effect |
| --- | --- | --- |
| `arc.maxSessions` | `3` | Keeps this many recent sessions up to date. Pinned and open sessions remain available. |
| `arc.agentIdleMinutes` | `60` | Retires an idle child process after this many minutes. After you archive a session, Arc retires its child when the current turn and any open question or permission request settle. A background job still running in that session can end with the child. |
| `arc.autoCompact.whenIdle` | `false` | Compacts a session shortly before its prompt cache expires, if you sent and typed nothing after its last turn. A session with its own choice in the Context popover does not follow this setting. [Session compaction](session-compaction.md#compaction-of-an-idle-session) owns the conditions. |
| `arc.autoCompact.idleMinimum` | `150000` | The smallest context, in tokens, that Arc compacts in an idle session. Arc uses 50,000 for a lower value. The editor takes both `arc.autoCompact` settings from your user settings only, so a workspace cannot change them. |
| `arc.sessionCacheMiB` | `16` | Bounds memory for viewed sessions. The selected session remains loaded. |
| `arc.projectCost.historyDays` | `0` | Limits Project cost indexing to recent source files. Zero reads all history. A period extending before the limit shows a lower bound. |
| `arc.timeline.cardLayout` | `Auto` | Places files, subagents, and commits in Auto, One column, or Compact layout. |
| `arc.timeline.promptPosition` | `Below the response` | Places a turn prompt above or below its response. |
| `arc.timeline.response` | `Latest reply` | Shows the latest reply, every reply, or every reply and message in the response of an open turn. |
| `arc.claudePath` | Empty | Overrides Claude CLI discovery for the next process Arc starts. |
| `arc.codexPath` | Empty | Overrides Codex CLI discovery for the next process Arc starts. |
| `arc.diagnostics.log` | `false` | Writes the diagnostics used for performance capture after the window reloads. |
