# Arc cost figures

Arc estimates costs in the panel, CLI, and Claude status line from recorded usage and supported list prices.

[Lower agent costs](lowering-agent-costs.md) owns the decisions about work boundaries, cache reuse, and waiting on subagents. Its [What makes a turn expensive](lowering-agent-costs.md#what-makes-a-turn-expensive) section explains requests and the prompt cache.

## Supported pricing

Direct OpenAI estimates cover published Fast/Priority, Flex, and Batch prices for the supported GPT-6 and GPT-5.6 rows, GPT-5.5, and GPT-5.4. GPT-6 Astra and GPT-6.1 Sol also support published Ultrafast prices. GPT-5.5 and GPT-5.4 Fast prices require the short request band. Their long Fast requests remain unpriced. GPT-5.4 Flex and Batch retain the table's exact category rates. Provider routes keep independent tier support. [Model pricing](development.md#model-pricing) owns the onboarding audit.

GPT-6.3 Astra supports Standard, Fast/Priority, and Batch on direct OpenAI routes. Its Flex and Ultrafast requests remain unpriced.

GPT-6.2 Sol and GPT-6.2 Astra support Standard, Fast/Priority, Batch, and Ultrafast on direct OpenAI routes. Their Flex requests remain unpriced. Ultrafast estimates use 3x Standard before `2027-03-01T08:00:00Z`, then 6x Standard. The boundary follows the [published Pacific-time promotion](https://developers.openai.com/api/docs/pricing).

Their Bedrock routes support Standard, and GPT-6.2 Astra also supports Ultrafast with the same promotion. GPT-6.3 Astra supports only Standard on Bedrock. Other Bedrock tiers remain unpriced. The three models use a documented 30m cache lifetime. Recorded generic cache writes carry no 12h duration, so Arc prices them as 30m writes.

Claude Code and Codex write usage records. The billing provider and route select the published rates.

| Billing route | Supported model identities |
| --- | --- |
| Claude API estimates from Claude Code records | `claude-fable-5-2`, `claude-mythos-5-2`, `claude-fable-5-1`, `claude-mythos-5-1`, `claude-fable-5`, `claude-mythos-5`, `claude-opus-5-6`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-opus-4-5`, `claude-sonnet-5-6`, `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-sonnet-4-6`, `claude-sonnet-4-5`, `claude-haiku-5-5`, `claude-haiku-4-5` |
| Direct OpenAI estimates from Codex records | `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-sol`, `gpt-6-luna`, `gpt-6-astra`, `gpt-5.6-sol`, `gpt-5.6`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5`, `gpt-5.5-2026-04-23`, `gpt-5.4`, `gpt-5.4-2026-03-05` |
| Claude on Amazon Bedrock | The recognized Claude identities above, with recorded Bedrock request evidence. This estimate does not establish AWS availability for each model. |
| OpenAI on Amazon Bedrock | `openai.gpt-6.3-astra`, `openai.gpt-6.2-sol`, `openai.gpt-6.2-astra`, `openai.gpt-6-astra`, `openai.gpt-6.1-sol`, `openai.gpt-6.1-terra`, `openai.gpt-6-sol`, `openai.gpt-6-luna`, `openai.gpt-5.6-sol`, `openai.gpt-5.6-terra`, `openai.gpt-5.6-luna`, with the accepted prefixes below |
| Codex automatic review | `codex-auto-review`, priced from the OpenAI Codex rate card |
| OpenRouter, Azure, Vertex, and other providers | No built-in provider pricing support |

Recognized Claude identities accept dated snapshots with an eight-digit date suffix and bracketed context suffixes. Direct OpenAI support accepts only the identities listed here.

GPT-6.3 Astra and GPT-6.2 Sol and Astra use the same accepted Bedrock prefixes as GPT-6 Astra, GPT-6.1 Sol, and GPT-6.1 Terra. These identities accept bare `openai.`, `us.`, and `global.` prefixes. The [GPT-6.1 Sol AWS model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-sol.html) describes launch routes separately from pricing references. A recognized billing identity does not establish current execution availability. Other supported Bedrock OpenAI identities accept bare, `global.`, and lowercase two-letter prefixes. Bedrock OpenAI pricing requires the recorded provider `amazon-bedrock` or `amazon-bedrock-runtime`.

Claude transcript requests identify Bedrock through a `msg_bdrk_` message identifier. A Bedrock ID or ARN in the request's `requestedModel` field names its inference profile. When the field is absent or holds another kind of name, the latest model attachment names the profile. Either one counts only when it names the model that answered, apart from a snapshot date, a deployment suffix, and a context window. A latest attachment that names no model leaves the profile unknown. An advisor consultation names no profile, so its profile is unknown. The session list reads only the end of a long transcript. A request there with no profile of its own and no earlier attachment in that part uses the latest attachment in the first 128 KiB of the file. A `us.`, `eu.`, `jp.`, `au.`, or `in.` profile costs 1.1 times list for Claude 4.5 and later. A `us-gov.` profile costs 1.2 times list for the models that the AWS price list names in the GovCloud regions: Fable 5.1 and 5.2, Mythos 5.2, Opus 4.8, 5, 5.5, and 5.6, Sonnet 4.5, 5, 5.5, and 5.6, and Haiku 5.5. Every other Bedrock request costs list: a `global.` profile, another model on `us-gov.`, an ID without a prefix or with another prefix, an application inference profile, and a request without a known profile. When the reader picks another model whose ID is not a Bedrock ID, the next-turn estimate of a Bedrock session uses list price. A pick of another model by its Bedrock ID has no estimate. A completed Claude result in a Codex session identifies Bedrock by its recorded model key. A Bedrock ID or ARN there sets the price by the same rules.

Claude records without a provider use recognized Claude list prices. A missing provider cannot establish whether a request used the direct API or a router. Arc does not infer router-specific rates from the model name.

Support requires enough recorded usage to identify the applicable request band and service tier. Unknown combinations remain unpriced. Claude Haiku 5.5 prices a whole request at five times every rate when its total input, cache reads and writes included, passes 100,000 tokens. A recorded cost or a configured Project cost rate supplies a separate pricing source when available.

Subscription limits and recorded request costs use separate sources. [Usage status bar](account-usage.md#usage-status-bar) describes account eligibility and refresh behavior.

## Read the estimate

| Display | Meaning |
| --- | --- |
| Estimated total | A list-price estimate for the recorded usage Arc can price and for the Claude compaction requests it can estimate. |
| `+` after a total | The total is partial. When some usage has no supported price or its record is incomplete, the total can be low. When a request count is uncertain, the total can be off in either direction. Both can apply at once. |
| Context percentage | The recorded current context as a share of the model context window. It does not measure value or remaining work. |
| Main agent | Usage from the selected session. |
| Delegated work | Usage from child agents or linked work attributed to the selected session. |

The Main agent and Delegated work figures show who used the tokens. The token categories show how the provider billed them.

A subagent's own cost figure opens one section per model, largest first. Each section has a fact line and one row per token category with a cost. A row shows its dollars and its share of the subagent's cost, and its hover gives the token count. A total that Claude CLI recorded at list price has no split by category, so its section reads `No breakdown recorded`. A section that also holds split usage names the dollars its rows leave out, as in `No breakdown recorded for $1.23`. A measured output speed sits in the hover of its model's Output row, or in the hover of that section's heading when the section has no Output row. A compaction's cost figure opens one section with the context sent, the summary written, and one row per token category. The rows price each category with the model, tier and request size the figure uses, so they add up to it.

A subagent row can show a warning sign next to its cost. The popover lists cache expiry first and cache-write warnings after it.

For cache expiry, the popover shows a line such as `Cache expiry affected 2 requests and added $0.60`. The child must add at least one cent in expiry cost, so a row can show the warning even when the turn's figure does not. A return marks the first row in the turn that names the child. A nested helper's return has no link to its launching row, so it marks no row. A turn with no row for the returning child also displays no sign for it. The turn's total still includes the cost in both cases. Exported rows carry no expiry sign.

The row shows a cache-write warning in the child's scope after the turn that contains the row finishes. [Respond to low cache reuse](#respond-to-low-cache-reuse) explains the thresholds. A low share of cached input adds a warning sign and appears in amber in the popover's fact line. See [Reading the cache percentage](#reading-the-cache-percentage).

A finished subagent row shows its output speed after its duration, as `33 tok/s` in whole tokens per second. A turn shows the main agent's output speed in the same form. A rate that rounds to zero reads `<1 tok/s`. The figure opens the token popover, whose Output line keeps one decimal and whose hover names the clock that timed the rate. A Claude turn and its subagents use the request clock, so a Claude CLI that records no request times shows no speed. The speed figure holds the token totals, so a row or turn with a speed draws no token totals of its own. With no measured speed, a priced row or turn draws no token or speed figure, and an unpriced one keeps its token figure. The cost figure's category rows hold a priced row's or turn's counts. A total recorded at list price has no category rows, so the cost figure holds no counts for it. A row draws no speed while it runs or when it used more than one model.

CLI reconciliation describes saved usage, separately from missing or unresolved coverage. It does not establish that the provider logged every request. See [CLI quantities and missing coverage](cli-reference.md#quantities-and-missing-coverage) for field meanings and unavailable totals.

### Token categories

| Category          | Meaning                                                                        |
| ----------------- | ------------------------------------------------------------------------------ |
| Uncached input    | Prompt tokens processed without a cache-read discount.                         |
| Cached input read | An eligible unchanged prompt prefix reused from the provider cache.            |
| Cache write       | An eligible prompt prefix stored for later reuse.                              |
| Output            | Tokens generated by the model. A later request can carry this output as input. |

Uncached input, cache reads, and cache writes are input categories. A request assigns each input token to one category, while output receives a separate charge. Rates depend on the provider, model, billing route, cache duration, and service tier. Do not treat one multiplier as universal.

### Match Claude Code terminology

| Arc | Claude Code `/usage` | Claude usage field |
| --- | --- | --- |
| Uncached input | Input | `input_tokens` |
| Cached input reads | Cache read | `cache_read_input_tokens` |
| 5-minute or 1-hour cache writes | Cache write | `cache_creation_input_tokens`, split by `cache_creation` when available |
| Output | Output | `output_tokens` |

`input_tokens` excludes cache reads and writes. Claude Code shortens the labels in its Session block.

Cost details keep the cache facts on one line: `Cached input reads: $3 (94% cached · 8 requests · 200k avg input)`. Turn and session details use the same format. They omit the request facts when the record cannot establish an exact count. The cost popover gives each of its sections a fact line instead: `728 requests · 98% cached · 120k average input`. There `cached` is the share of input tokens served from the cache, and the line omits the request count under the same rule.

Repeated input processing can cost more than output when retained context is large.

Claude Code's [`Prompt cache (main)` line](https://code.claude.com/docs/en/costs#prompt-cache-statistics) adds the request count and the share of input served from cache. It also shows cache misses, expected rebuilds, likely miss cause, tokens re-cached, and current warm or cold state. It covers the current main-agent session and excludes subagents. Use it to diagnose lost cache reuse. Arc uses the same response token fields to price main and delegated work across turns.

The [Skills, Subagents, Plugins, and MCP sections](https://code.claude.com/docs/en/costs#plan-usage-breakdown) in `/usage` answer a different question. They attribute recent plan-limit usage over the last day or week from local session history. `Subagents` is closest to Arc's `Delegated work`. `/usage` reports a recent usage share. Arc reports transcript-derived tokens and list-price cost for the selected scope. Arc has no per-skill usage view.

`extension/src/pricing.ts` calculates the multipliers below for supported model rows. `pricing.test.ts` checks them. Rates and supported models can change. A missing exact model, route, tier, or request band leaves the cost unpriced.

| API route | Cache read | Cache write | Cache duration |
| --- | --: | --: | --- |
| [Claude Fable 5.1, Mythos 5.1, Fable 5.2, and Mythos 5.2](https://platform.claude.com/docs/en/about-claude/pricing) | 0.025x the base input rate | 1.25x for five minutes or 2x for one hour | The request selects five minutes or one hour. |
| [Claude Opus 5.6, Claude Sonnet 5.6, Claude Opus 5.5, and Claude Sonnet 5.5](https://platform.claude.com/docs/en/about-claude/pricing) | 0.05x the base input rate | 1.25x for five minutes or 2x for one hour | The request selects five minutes or one hour. |
| [Claude Sonnet 5 and Claude Opus 5](https://platform.claude.com/docs/en/about-claude/pricing) | 0.1x the base input rate | 1.25x for five minutes or 2x for one hour | The request selects five minutes or one hour. |
| [Claude on Amazon Bedrock](https://aws.amazon.com/bedrock/pricing/) | The Claude API multiple of the Bedrock base input rate, which [Supported pricing](#supported-pricing) gives for each profile | The Claude API multiples of the Bedrock base input rate | The request selects five minutes or one hour. |
| [OpenAI GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) | 0.05x the base input rate | 1.25x the base input rate | The minimum is thirty minutes. |
| [OpenAI GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol) | 0.05x the base input rate | 1.25x the base input rate | The minimum is thirty minutes. |
| [GPT-6.1 Terra on Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-terra.html) | 0.05x the route's base input rate | 1.25x the route's base input rate | Thirty minutes. |
| [GPT-6.1 Sol on Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-sol.html) | 0.05x the route's base input rate | 1.25x the route's base input rate | Thirty minutes is the default and only supported lifetime. |
| [GPT-6 Astra on Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-astra.html) | 0.1x the route's base input rate | 1.25x the route's base input rate | The rate card prices thirty-minute writes. Fallback cache duration is unknown. |
| [OpenAI GPT-6.3 Astra, GPT-6.2 Sol, and GPT-6.2 Astra](https://developers.openai.com/api/docs/pricing) | 0.05x the base input rate | 1.25x the base input rate | Thirty minutes by default. |
| [GPT-6.3 Astra](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-3-astra.html), [GPT-6.2 Astra](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-2-astra.html), and [GPT-6.2 Sol](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-2-sol.html) on Amazon Bedrock | 0.05x the route's base input rate | 1.25x the route's base input rate | Thirty minutes. |
| [Other priced direct OpenAI GPT-5.6 and GPT-6 models](https://developers.openai.com/api/docs/guides/prompt-caching) | 0.1x the base input rate | 1.25x the base input rate | The minimum is thirty minutes. |

GPT-5.5 and `gpt-5.5-2026-04-23` support only `24h` retention. Arc uses thirty minutes for estimated cache timing, from the [OpenAI prompt-caching guide](https://developers.openai.com/api/docs/guides/prompt-caching#cache-lifetime). This estimate establishes no configured TTL, minimum lifetime, or guaranteed expiry deadline.

## Read the next-turn starting price

`Next turn from` estimates the minimum input-side list-price cost of existing context, before new prompt text or output.

For the Claude status command, a warm cache prices `context_window.total_input_tokens` at the model's cache-read rate. A cold cache prices Claude Code's `prompt_cache.recache_tokens_if_cold` at the applicable cache-write rate. When that native re-cache count is absent, the command prices the recorded input context at the cold rate. Native cache state selects the displayed amount.

Claude Code supplies `prompt_cache.warm`, `expires_at`, `hit_ratio`, and `recache_tokens_if_cold` directly to the status command. These native fields set the timer and warm or cold estimate without transcript inference. The panel does not receive the status-command payload. It derives cache state from transcript request timing and token categories, then changes to the cold face 90 seconds before the inferred expiry. Near that switch, the warm face says `under 2m`. The detail shows the other price when it differs.

Changing the model prices the next turn uncached. Changing Claude effort does the same when the recorded request effort differs and either the Claude process that this editor window runs for the session reports that an effort change rebuilds the cache or the detectable route rebuilds it. A session that runs in a terminal or another editor window gives no report. A report that names a model applies only to a next turn on that model. A rebuild report overrides Arc's model table. A report that an effort change keeps the cache leaves the table in charge. A report ends with the process, and a window reload drops it. The table then decides until a new process takes a prompt and reports. On Amazon Bedrock, a model that keeps its cache after an effort change does so only from Claude Code 2.1.347. Arc reads the version from the request record. An older, missing, or malformed version prices the next turn uncached. The effort estimate retains the recorded write lifetime. Google Cloud, the Claude apps gateway, HIPAA, and disabled experimental betas have no separate route signal. Without a report, their cache behavior remains undetected.

A selected Claude speed prices the next turn at that speed. Fast and Standard keep separate prompt caches, so the next turn is uncached while the selected speed differs from the recorded one. This includes a turn that ran at Standard while Fast was selected. The estimate retains the recorded write lifetime. A recorded API service tier other than `fast` counts as Standard. It keeps its own price while Standard or no speed is selected. [Session controls](session-setup.md#session-controls) owns which speed is selected.

In simplified form:

```text
warm starting price = recorded input context × cache-read rate + latest answer × input rate
cold starting price = (tokens to re-cache + latest answer) × cache-write rate
```

The shared pricing function also applies provider routing, service tier, and long-context pricing. A provider without a separate cache-write product uses its ordinary input rate for the cold side.

The status figure includes the latest response's output tokens because the next request sends that answer back as input. It excludes the new prompt, future output, tool fees, and later model requests. Both displays round a nonzero starting price upward so the displayed minimum never understates its calculation.

For example, 240,000 warm Opus 5 input tokens at a $0.50-per-million cache-read rate cost $0.12 to re-read. A latest answer of 1,000 tokens adds $0.005 at the input rate. The $0.125 result displays as `$0.13` after conservative rounding. If the cache is cold, writing all 241,000 tokens for one hour starts near $2.41 instead.

Session cost sums recorded work. The next-turn starting price estimates the next request's context charge.

The estimate is closest when the next request preserves the cached prefix and stays in the same pricing band. It will remain below the whole request because the user prompt and generated output are unknown. A cache miss can make a warm estimate materially low. Multiple model requests can make the whole turn much more expensive.

### Respond to low cache reuse

`Low cache reuse in this session` applies to a completed main session with at least five requests. The session must spend more than $5 on cache writes and write more than half its recorded input tokens into cache. `Low cache reuse in delegated work` applies the same check to one delegated agent. The line compares cache-write cost with the total cost for that scope. The next line shows the cached-input share.

The warning does not assign a cause.

Check whether the provider changed cache keys, cache duration, routing, or request prefixes. Compare recent provider status and client releases. Inspect whether stable instructions moved or changed between requests. Start a fresh session when unrelated retained context causes repeated writes. Report the evidence to the provider when the same stable workload suddenly stops reusing cache.

The warning stays absent until the scope is complete and every required cache-write category has a supported price. A normal high cached-input share does not trigger it.

### Respond to a high wait share

`Waiting on subagents took $0.42 · 27% of the main agent's cost` means requests reading wait returns cost at least a fifth of the main agent's estimated cost. A wait return comes from `wait_agent`, `wait`, or `write_stdin`. At least five such requests must cost at least $1 in total. Delegated work does not enter the share. The line gives the wait cost, then the share in a quieter tone. Hovering the line shows the main-agent cost, the wait count, and the timeout count. A session list row gives the share in its accessible name and the dollars in its [hover box](rail-and-navigation.md#session-list). A turn's line reads `this turn's main agent cost` and applies the same numbers to that turn alone. The turn, session heading, and Session list cost figures carry the warning sign.

A timed-out wait returns without a completion or update. [Lower agent costs](lowering-agent-costs.md#wait-without-repeated-model-requests) explains native wait configuration and its limits. A request after a subagent message or completion also carries the parent's reasoning and reply, so the share overstates pure waiting.

The line stays absent until the main agent's usage is complete and every main-agent request has a supported price. Claude records no waits, so a Claude session never shows the line.

### Read the cache expiry warning

A cost popover draws its warnings in one order: the wait line, then the cache expiry line, then cache-write lines. A turn's expiry line reads `Cache expired after a 1h 12m gap and added $2.34`. The session heading's line reads `3 cache expiries added $3.65 · 9% of the total`, with the share in the quieter tone. A lower bound, of the count or of the cost added, reads `added at least $3.65` with no share. A partial session total drops the share too. The session line counts the main session's and its children's expiries together and shows from $1 of cost added. Below that floor the expiries stay in `Included above`. The session heading and Session list cost figures carry the warning sign whenever the line shows.

### Read the Bedrock surcharge

A Claude request on a regional Amazon Bedrock profile can cost more than list price. The last row of `Included above` in a cost popover shows that part of the total, as in `Bedrock US +10%` with `$0.14`. [Supported pricing](#supported-pricing) gives the price of each profile.

The row names one region, or two as in `Bedrock US and EU +10%`. The names are `US`, `EU`, `Japan`, `Australia`, `India`, and `GovCloud`. It reads `Bedrock regions` for three or more regions, and when Arc does not know the region of some of the amount. Session totals do not record the region, and neither does the dispatched usage that a turn or session counts. A dispatched row's own popover reads that session's transcript, so it can name the region where the turn's popover reads `regions`. On an exported page, a linked session's usage takes a region only when all of its usage of that price class in its saved turns names the same one. The estimated cost of a compaction takes the region of the turn's other usage with a surcharge when all of that usage names the same one. The percent shows only when it is the same for the whole amount.

Usage at list price, OpenAI models on Bedrock, and a cost that Claude Code recorded add nothing to the row, and the row is absent when nothing adds to it. The row is in the popovers of a Claude turn and a Claude session, and of a Claude subagent row or dispatched Claude session row in a Claude turn. The row of a subagent or dispatched session covers the work of the subagents under it. A Codex session, its turns, and the rows in them have no such row, also when they dispatch Claude work. A linked session that a reader started has none on its row in an exported page. The closed cost figure includes the amount, but the figure and its accessible name do not name the surcharge.

## Read the cost of waiting on subagents

When a parent waits longer than the prompt cache lifetime, the next-turn starting price shows the cold estimate.

`arc cost <path> --by-tool` shows requests that read each tool's results. Its `wait` row includes `wait_agent`, `wait`, and `write_stdin` returns. A `clock.sleep` call belongs to `other`. Check that category and the transcript when the parent uses timers.

[Wait without repeated model requests](lowering-agent-costs.md#wait-without-repeated-model-requests) explains how Claude Code and Codex parents wait and how to lower the cost.

## Arc message delivery

Arc preserves separate submissions during a running turn. It holds prompts in its own queue during a reader compaction. Outside this hold, Arc writes busy-time prompts to Claude Code as they arrive. Claude Code queues each prompt for a tool boundary in the same turn or for a later turn. Stop outside a reader compaction clears messages that Claude Code still holds. [Prompt delivery](prompt-delivery.md#compaction-and-reset) describes the queue and cancel rules.

For Codex, Arc sends ordinary prompts through `turn/start`, which can steer an active steerable turn. Guarded live input uses `turn/steer` and requires exactly one eligible running root turn. Arc also uses `turn/steer` to answer an async question in its originating turn.

Waiting in Arc's local queue consumes no model tokens. Delivery can create a normal model request with the retained context.

## Check cost outside the panel

The [CLI guide](cli.md) provides cost and status-line examples. The [CLI reference](cli-reference.md#cost-reports) defines output fields and coverage.

A native Codex status line can show model, context, token counts, limits, Git state, and thread cost, depending on client and account. The panel's transcript-derived estimate remains a separate list-price figure with its own supported routes and missing-data limits.

## Limits

- An estimate is not a personal subscription charge, plan-limit meter, or invoice.
- A high cached-input share can reflect useful reuse. It does not indicate poor work.
- A context warning asks for a boundary decision. It does not prove that a fresh session costs less.
- Tool fees remain absent when the provider record does not include a billable count.

## Reading the cache percentage

The cost detail shows the share of input served from cache. Amber requires a rate below 80%, at least five model requests, and at least $0.50 of estimated input cost. Input includes uncached tokens, cache reads, and cache writes. Output does not contribute to this minimum. Incomplete pricing keeps the percentage muted.

A cost section's fact line draws an amber share with the warning sign, as in `294 requests · ⚠ 62% cached · 195k average input`. The Main agent section applies the rule to its own usage on the turn and session cost popovers. A subagent's own cost popover applies it to the usage of each model section. A compaction's fact line has no cached share. The session's Delegated section is amber only when its combined share is under 80% and one delegated invocation meets all three minimums by itself. Many short children therefore never turn it amber. The turn's Delegated section is never amber. Its own subagents' costs carry no invocation scope, so the rule cannot read them one invocation at a time. In the Main agent section, incomplete usage, unclassified cache writes, recorded totals and unallocated recorded cost keep the share muted. A subagent's section mutes the share for a running or partly read subagent, and for that model's incomplete usage or usage-priced unclassified cache writes. In the Delegated section, incomplete usage or an unclassified cache write anywhere keeps it muted. A recorded total or unallocated recorded cost mutes only its own invocation, so another invocation that meets the minimums still turns the share amber.

Short subagents often finish before reusing much context. The cost minimum keeps cheap runs from triggering amber. The percentage and separate low-cache-reuse warning remain available. Amber does not prove avoidable waste.
