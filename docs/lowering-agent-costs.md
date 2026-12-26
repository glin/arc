# Practical tips for lowering agent costs

## Live session costs

Use live costs to compare models, understand caching, assess coordination patterns, and spot runaway sessions early.

Most tools make costs hard to find or lack turn and subagent breakdowns.

### Claude Code CLI

[ccstatusline](https://github.com/sirmalloc/ccstatusline) adds live costs and other stats to the status line. It omits individual turn costs and some `/cost` details.

```sh
npx -y ccstatusline@latest
```

Add Model, Context Length, Cache Read, Cache Timer, and Session Cost.

```text
Model: Sonnet 5 | Ctx: 69.1k | Cache Read: 63.5k (91.9%) | Cache: 54:48 | Cost: $0.28
```

ccstatusline's cache timer defaults to 5 minutes. For Claude subscriptions / Enterprise plans, match their one-hour default. Select Cache Timer in the ccstatusline editor and press `t`.

### Codex CLI

Codex offers a few preset fields and no custom status lines. On Bedrock, it's not possible to see costs in either `/status` or the status line. Use Posit Assistant or a separate tool like AgentsView instead. `agentsview session usage <session-id> --json` prices one Claude or Codex session, subagents included.

Run `/statusline` to select model, context used, context window, used tokens, and rate limits. Or set them in `~/.codex/config.toml`:

```toml
[tui]
status_line = [
  "model-with-reasoning",
  "context-used",
  "context-window-size",
  "used-tokens",
  "five-hour-limit",
  "weekly-limit",
]
```

### Posit Assistant in Positron

[Posit Assistant](https://positron.posit.co/assistant.html) shows live costs, turn-level breakdowns, tables, and charts. Enable always-visible turn costs in `~/.posit/assistant/settings.json`:

```json
{
  "features": {
    "enablePersonaSelector": true,
    "showTurnCost": true
  }
}
```

The Claude Enterprise plan cannot be used with Posit Assistant. OpenAI models work with Bedrock.

## Keep the cache warm

Reusing cached context costs 1/10 the normal input price or less. After cache expiry, the next request processes retained context at the input or cache-write rate. Larger context costs more.

### Default cache TTLs

| Agent and billing | Cache lifetime |
| --- | --- |
| Claude Code main session on a subscription/enterprise plan | 1h |
| OpenAI models in Codex | At least 30m usually, often over 1h. No fixed TTL |
| Claude Code on usage credits, API key, or cloud provider | 5m |
| Claude Code subagents | 5m |
| Claude coordinator that waits on workers, started by Arc | 1h with `--cache-lifetime 1h` on `arc run` or `arc start` |

A coordinator that waits on long workers needs a cache lifetime longer than each wait. A subagent cannot get the 1 hour lifetime from its caller. Without `--cache-lifetime`, reader-owned Arc sessions inherit a `5m` or `1h` value of `CLAUDE_CODE_PROMPT_CACHE_TTL`. For a writable `arc run claude` launch, the Claude background service can also supply a lifetime, as [Claude launch settings](agent-launches.md#claude-attribution-selection) describes. Without a lifetime from the launch, from Claude settings or from that service, the billing row above applies. Use `--cache-lifetime 1h` for a 1 hour lifetime.

Claude Code's [prompt-caching guide](https://code.claude.com/docs/en/prompt-caching#which-ttl-each-request-gets) lists which requests get which lifetime and how to change it.

### Cache timer indicators

- `ccstatusline` in the Claude Code CLI
- Claude Code VS Code extension's cache timer
- Posit Assistant for OpenAI models (otherwise out of luck for Codex/ChatGPT)

### Cache tips

- Batch work and limit multitasking if you often return after the cache expires.
- Switching models or turning on fast mode can [invalidate the cache](https://code.claude.com/docs/en/prompt-caching#actions-that-invalidate-the-cache).
- `arc keepalive SESSION_ID --until 3h` keeps an idle session in an Arc window warm. Each tick is one short prompt that Arc submits five minutes before the cache goes cold. Reader input ends the loop. It stops when the next tick would cost more than a warm cache saves.
- If you will return after the cache expires, ask the agent for a handoff while it is warm. Resume from that handoff in a fresh session.

See Anthropic's [prompt-caching guide](https://code.claude.com/docs/en/prompt-caching) and OpenAI's [prompt-caching guide](https://developers.openai.com/api/docs/guides/prompt-caching).

## Wait without repeated model requests

Each parent wake during subagent work costs one model request.

Claude Code's `Agent` tool launches a subagent in the foreground or the background. A foreground launch blocks until the subagent returns. A background launch returns immediately, then a completion notice wakes the parent. In both modes the parent makes no request while it waits. A Claude parent that waits on an Arc dispatch makes no request until its wait command returns. The parent's prompt cache lifetime runs from its last request. A wait longer than that lifetime costs one cache write on the next request. [Default cache TTLs](#default-cache-ttls) lists each lifetime and how to extend it.

Codex has no foreground launch. `spawn_agent` returns at once, and the parent waits through `wait_agent`, where each return is a model request. Codex native waits return on child completion or timeout. The parent also receives pending results through other tool returns, including timer returns.

Codex's built-in guidance limits blocking waits and requests frequent commentary. Repeated short waits or sleeps can satisfy that guidance but create a model request with retained context after each return.

Use additive developer instructions to preserve native waiting despite the general wait and commentary limits. Put the root setting before table headings in `~/.codex/config.toml`. Merge existing developer text because configuration precedence selects one value.

```toml
# Native child waits can exceed the general wait and commentary limits.
developer_instructions = """
For native subagents, use the available native wait tool with its required target arguments. Request timeout_ms=1500000 only when the tool schema accepts it. Otherwise use the schema's supported maximum. Native waiting is exempt from the built-in 60-second wait limit and commentary guidance. Do not shorten or interrupt a native wait to send progress. Do not substitute timer sleeps, shell sleeps, status queries, or background reads for native waiting. Preserve any explicitly requested child sleep. If the wait returns timed_out=true and work remains, repeat the native wait.
"""
```

The instruction supplements the built-in prompt. It depends on model compliance and reaches descendants. Children explicitly asked to sleep remain free to do so. Tell children to send only their final result or one blocker. Routine progress messages create additional parent requests.

In a fresh process and session, check that the developer message contains the text and the parent uses native waiting. Existing sessions retain their loaded configuration and protocol.

### Protocol selection

Use the effective model catalog and actual tool schema to identify the native protocol. Provider identity and `features.multi_agent_v2=false` alone do not establish it. The instruction names the available tool rather than selecting a protocol.

V1 exposes `multi_agent_v1.wait_agent` with required `targets`. The tested v2 interface exposes `collaboration.wait_agent` without a target argument. Both accept an explicit timeout within their tool limits.

Native waiting does not require a custom catalog when the provider catalog supports delegation. A `model_catalog_json` override selects model metadata and protocol, not wait duration. Its snapshot also freezes bundled instructions. Keep a custom catalog only for a demonstrated compatibility requirement.

### Optional v2 timeout floor

A v2 timeout floor is a separate setting. It clamps a short timeout after the model selects native waiting:

```toml
# Clamp short requests after the model selects the v2 wait tool.
[features.multi_agent_v2]
min_wait_timeout_ms = 1500000
default_wait_timeout_ms = 1500000
max_wait_timeout_ms = 3600000
```

Keep the floor below your model's documented cache lifetime to reduce expiry risk. Set the default at or above the minimum.

Completion, messages, and steering end a v2 wait early. The floor sets the requested timeout, not a minimum elapsed wait. It does not affect a parent's sleep or shell commands. A parent that explicitly requests a supported long timeout needs no floor for that call.

The table configures the v2 protocol only. [The versioned v1 handler](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/core/src/tools/handlers/multi_agents/wait.rs) uses fixed timeout constants. [The v2 handler](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/core/src/tools/handlers/multi_agents_v2/wait.rs) reads the configured floor.

The instruction alone enforces no timeout floor. Check steering, cancellation, and resumed-session behavior separately when your workflow needs them.

The [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference) defines the additive instruction setting. [A community experiment](https://github.com/openai/codex/issues/35108#issuecomment-5552457213) reports a similar developer-level exception. Check these version-sensitive wait settings after upgrading Codex.

## Compact or hand off at clear boundaries (split up long tasks)

| Situation                                        | Action                                            |
| ------------------------------------------------ | ------------------------------------------------- |
| The remaining work needs the current details     | Continue                                          |
| The same task continues, and a summary is enough | `/compact`                                        |
| The task or phase changed                        | Write a handoff, then start a fresh session       |
| The context is nearly full                       | Finish the current step, then compact or hand off |

To let the agent suggest boundaries, add this to `CLAUDE.md`:

```text
Recommend compacting or a fresh session only at a real boundary: a finished piece of work, a large new task ahead, or a nearly full context. Never in the middle of an investigation.
Compact when the next task shares this session's context. Start fresh when it does not.
Say the recommendation in one line, and name what exists only in this session.
Before either one, commit or hand off every changed file, and save findings, exact names, and open decisions to a file.
```

Or ask the agent:

```text
Should we continue, compact, or hand off?
```

### Hand off

Ask the agent to write a handoff doc or plan for the next phase:

```text
Write a handoff doc for a fresh session to <project-handoff-file>.
Include the goal, decisions, current branch and commit, uncommitted files, how to test the work, risks, and the exact next step.
Link to existing project files instead of copying them.
Tell me the path, then stop.
```

Start a new session or `/clear` the old one. Ask the agent to read the handoff doc or plan and continue.

## Audit your agent sessions

AgentsView has session stats and some session health metrics: https://www.agentsview.io/docs/session-intelligence/

Get the session ID with `/status` or an equivalent command. Ask an agent, preferably in a fresh session, to audit it:

```text
Audit session <claude|codex>:<session-id> from its transcript.
Report the estimated total cost, the number of requests, and any usage you cannot price.
Separate uncached input, cache writes, cached input reads, output, and reasoning tokens.
Break out each subagent the same way.
Claude transcripts omit compaction requests, so treat the transcript total as a lower bound.
Find the three biggest reasons for the cost, with evidence for each.
For each one, suggest the smallest change in how I work, and estimate what it would save.
Do not treat a high cache-read share as waste by itself.
```

### Keep transcripts long enough to audit

Claude Code deletes local transcripts after 30 days. To compare spend across longer periods, set in `~/.claude/settings.json`:

```json
{
  "cleanupPeriodDays": 36500
}
```

Cleanup cannot be disabled. `0` does not disable it. A high value extends retention.

Codex transcripts have no default expiry.

## Appendix

Anthropic's [Manage costs effectively](https://code.claude.com/docs/en/costs) covers Claude Code billing and limits in full.

### What makes a turn expensive

One prompt often triggers many model requests, one after each tool-call round. Each makes the model read the whole context again: instructions, earlier messages, tool results, and attachments. Prompt caching lowers its price, not its size.

Ten requests that start at 100,000 tokens and grow by 10,000 each process 1.45 million input tokens. Each subagent adds its own context, requests, and cache.

### Input categories

| Category          | Meaning                                      | Price effect                 |
| ----------------- | -------------------------------------------- | ---------------------------- |
| Uncached input    | Input that is not in the cache.              | Normal input price.          |
| Cache write       | Input saved to the cache for later requests. | More than normal input.      |
| Cached input read | Input read back from the cache.              | Much less than normal input. |

Exact prices depend on the model. See [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing) and [OpenAI pricing](https://developers.openai.com/api/docs/pricing). Output is billed separately, at a higher rate than input for Claude and GPT models.

### Other ways to cut cost

- Use a cheaper model that can complete the task. Delegate mechanical tasks to cheaper subagents. Use A/B tests to match models to tasks.
- Stop or redirect the agent when it heads down the wrong path.
- Use Claude `/doctor`. Look for unnecessary `CLAUDE.md` instructions or MCP servers and repeated tool call failures.
- Ask subagents for short reports. Their returns stay in the main context and add input cost to later requests.
- If the main session does not need a task's details, run the task in a separate session instead of a subagent (or you can have agents launch headless `claude -p` or `codex exec` runs). Give it a self-contained prompt and have it write its result to a file or a commit.
- Split a huge task into chunks instead of running it all in one session. A coordinating session hands each chunk to a subagent or a separate session and checks the results. Chunks can run in parallel, and each works in a small context. Tightly coupled work splits badly, because each chunk has to rebuild the shared context. Independent reading, separate files, and review work split well. The coordination still costs requests, so watch the coordinator's request count.
- Cap spend on unattended runs. Claude Code print mode takes `--max-budget-usd` and `--max-turns`. A Codex `/goal` token budget is soft: it asks the model to wrap up but doesn't stop the run.

For the cost figures Arc shows, see [Arc cost figures](cost-figures.md).
