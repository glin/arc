# Agent launches

[Agent protocols](agent-protocols.md#hosted-read-only-launches) owns immutable launch restrictions.

## Runtime shape

Arc prepends the immutable private CLI launcher directory to the PATH it gives its children. Windows preserves the inherited PATH key's casing. `ARC_WINDOW` names the current activation when its channel exists. Otherwise remove it. `ARC_EDITOR_EXECUTABLE` names the editor binary. Each child that `AgentSession` spawns receives a fresh `ARC_SESSION_NONCE`. The commands `arc compact request` and `arc session --unread` send the token to identify the calling session. Its subagents and background commands inherit it. Every other Arc CLI environment drops each inherited case variant. `arc run` and standalone starts drop every inherited case variant of `ARC_WINDOW`, `ARC_EDITOR_EXECUTABLE`, and `ARC_SESSION_NONCE`. A standalone worker therefore lacks the launch identity for compaction or unread responses in the calling session.

Arc checks Claude's session skill and snapshot hooks separately. Each accepted plugin adds one `--plugin-dir` argument to the Claude command. Arc still launches the provider directly. [Session tools](native-skills.md#checks-before-startup-and-input) describes the checks before startup and input.

Preparing Claude's session components preserves an unset or empty `CLAUDE_CONFIG_DIR`. Launch values override inherited editor values, including an empty value. Arc resolves a nonempty selected value against the launch directory and freezes it for the child. Without a nonempty value, component discovery uses `~/.claude` without adding the variable. On macOS, explicitly setting even that default selects a separate Keychain login, which requires its own valid sign-in. [Claude authentication](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts) describes separate configuration directories and logins.

Both private launchers set `ELECTRON_RUN_AS_NODE=1` and run their release's `cli/arc.cjs` with that binary. Extensionless `arc` serves POSIX shells and Git Bash. `arc.cmd` serves Windows command shells. Every Arc-owned child uses this environment through `childEnv` in [`agenthost.ts`](../extension/src/agenthost.ts).

Arc refuses to launch if its private tools are unavailable or the window is untrusted. Trusted remote children use commands on their execution host. Watch builds supply development launchers without immutable package identity. [Bundled tools](installation.md#bundled-tools) defines complete development builds.

## Launch selection

[`composerview.ts`](../extension/src/composerview.ts) owns executable selection for the panel and `arc run`. Explicit paths win, followed by the first supported PATH command, then a valid official editor extension binary. The panel reads `arc.claudePath` and `arc.codexPath`. `arc run` reads `CLAUDE_BIN` and `CODEX_BIN` and supplies no editor extension directory. Unix PATH search skips relative entries. Direct PATH executables, official extension binaries, and `~/.local/bin` commands must resolve to regular files. macOS and Linux also require execute permission. Child working directories can differ from the host's.

After the extension binary, Codex checks `~/.local/bin/codex` on macOS and Linux. Windows checks the AppData npm native binary, then its package script. Claude checks `~/.local/bin/claude` on macOS and Linux, or `~/.local/bin/claude.exe` on Windows. Its next fallback is the Windows AppData npm package script. If no candidate qualifies, Arc uses bare `codex` or `claude`. Custom install directories require PATH or an explicit path. Arc does not change the inherited PATH for agent discovery or retry another executable after startup fails.

Official Codex extension binaries use the current platform and x64 or ARM64 architecture. Official Claude extension binaries use the current platform and architecture. Linux also checks musl. Windows ARM64 also checks x64. Claude then checks the legacy native-binary layout. Arc skips invalid candidates within these layouts.

A missing-file startup error names the agent and its panel path setting. It asks the reader to check both the executable and the session folder because either missing path produces this error.

Windows npm batch shims cannot spawn directly without a shell. Resolve their package scripts and run them under `process.execPath`. VS Code's Electron binary requires `ELECTRON_RUN_AS_NODE`. Windows Codex packages prefer the platform binary and its launcher environment, avoiding a grandchild console window. Unsupported architectures use the JavaScript launcher.

## Agent launch commands

Claude framing requires these flags:

```text
claude -p --verbose --input-format stream-json --output-format stream-json --permission-prompt-tool stdio --include-partial-messages
```

Without `--verbose`, Claude refuses stream-json output. The undocumented stdio permission flag enables asks. Without it, headless Claude silently allows tools. Partial-message output supplies text before turn completion.

`spawnArgs` in [`claudewire.ts`](../extension/src/claudewire.ts) owns optional launch arguments. Existing sessions use `--resume`, new sessions use `--session-id`, and temporary children use `--no-session-persistence`. [Claude receipts](agent-protocols.md#guarded-receipts) owns replay requirements.

Codex runs this command. Operations travel through JSON-RPC 2.0 objects, one per line, without a `jsonrpc` field. The official Codex editor extension uses this experimental protocol.

```text
codex app-server
```

### Environment identity

`childEnv` removes inherited identity variables, including every case variant:

```text
CLAUDE_CODE_ENTRYPOINT
CLAUDE_AGENT_SDK_VERSION
CLAUDE_AGENT_SDK_CLIENT_APP
CLAUDE_CODE_REMOTE_SESSION_ID
CLAUDE_CODE_CHILD_SESSION
CLAUDE_CODE_CONTAINER_ID
CLAUDE_CODE_SESSION_ID
CODEX_THREAD_ID
```

Apply launch variables afterward. Attribution selection below replaces both attribution keys again. Without an explicit entrypoint override, print-mode Claude uses `sdk-cli`.

Claude generates headless `ai-title` records only with `CLAUDE_AGENT_SDK_VERSION` or `CLAUDE_CODE_REMOTE_SESSION_ID`. The official Claude extension sets the SDK variable in the shared host on its first query. Removing both prevents inherited automatic titling. Slash-command first prompts do not trigger titles. Resumed sessions with messages do not start titling. Without custom or generated titles, the first typed prompt supplies the name.

### Claude attribution selection

Read `ARC_CLAUDE_BILLING_LABEL` from the extension host environment for each new Claude child. When absent, read only that selector from `.env` in the child's directory. Do not search parents or mutate the editor environment. Trim surrounding whitespace and accept these lowercase values:

| Value           | `CLAUDE_CODE_ENTRYPOINT` | `CLAUDE_CODE_ATTRIBUTION_HEADER` |
| --------------- | ------------------------ | -------------------------------- |
| `sdk-cli`       | `sdk-cli`                | `1`                              |
| `claude-vscode` | `claude-vscode`          | `1`                              |
| `omit`          | `sdk-cli`                | `0`                              |

Unset, empty, whitespace-only, unsupported, and missing-file values select `omit`. Other file-read errors prevent launch. Selector names accept case variants. Launch variables cannot select attribution. Remove every case variant of both vendor keys before setting the uppercase names in the table. Codex retains its launch values.

Arc makes the same selection for metadata children. Existing children keep the environment they started with, including provisional children that Arc reuses. Changing the host environment requires restarting the relevant editor processes. A terminal environment change does not update a running editor. Attribution supplies no subscription-rate guarantee.

Delegated Claude launches default to five-minute prompt-cache lifetime unless an explicit environment value exists. Reader-owned launches set no cache lifetime by default. [`claudeCacheLifetime`](../extension/src/launchpolicy.ts) owns explicit lifetime selection.

A writable `arc run claude` launch also passes a `5m` or `1h` lifetime as a session setting, because the Claude background service supplies the environment of its workers. The setting overrides `CLAUDE_CODE_PROMPT_CACHE_TTL` in the reader's Claude settings files. Without one of these lifetimes, the worker takes the value from those files, or else the value that the service holds. When neither has one, the provider default applies.
