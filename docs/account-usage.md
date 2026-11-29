# Account usage

[`usageview.ts`](../extension/src/usageview.ts) normalizes readings. [`webview/composer-controls.ts`](../extension/src/webview/composer-controls.ts) renders detail. [Context evidence](accounting.md#context-evidence) owns session context and pricing.

## Usage status bar

Account limits come from CLI account readings and live events, never transcript token totals.

Arc shows the age of the oldest displayed reading. A fresh event can update its reading without making an older cap appear newer. Arc updates a reading's age when it accepts it, even if utilization stays the same.

Each popover heading shows the plan beside the agent name and the group's oldest displayed reading age on the right when it exceeds two minutes. Its native tooltip shows the full local reading time. A failed or empty read displays a warning line under that heading. A group without figures or a warning displays `No usage reading`.

When the reader selects Read again, Arc checks Codex account eligibility before it finishes the refresh. Bedrock Codex accounts contribute no subscription figures, plans, groups, refresh outcomes, or announcements, including after busy-wait expiry. Discovery removes retained Codex limits from workspace state. Arc keeps Claude readings and historical usage files. Unknown accounts, signed-out accounts, and discovery failures retain retryable errors.

Fresh values arrive through live events, child completion, transcript discovery of finished work, or idle control reads. [`agenthost.ts`](../extension/src/agenthost.ts)'s `UsageReadQueue` owns refresh attempts. Newer admitted readings clear feedback without changing expired attempts' outcomes.

Explicitly unavailable Claude limits retain saved figures and their original age without warning. Read again retries. An admitted reading restores automatic refresh.

[`usageview.ts`](../extension/src/usageview.ts)'s `foldUsage` combines complete readings and partial events. Complete readings preserve model-scoped live windows absent from the answer. Cap-only answers retain live windows because money caps supply no window clocks.

Without a reported credit reset, the cap uses the next month boundary at midnight UTC and marks it expected. A valid live-event credit clock replaces that estimate.

Named Codex model buckets never replace account figures. Both usage faces omit them. The complete per-limit inventory remains unread until the server actively publishes a bucket.

Claude's unnamed `seven_day_overage_included` bucket is omitted. Named account-response model limits remain available. The rate limit tier of the local Claude profile tells the Max plan from the Ultra plan. Arc applies the tier only to the popover heading. Saved readings and usage history keep the reported plan. Arc shows no usage multiplier. `usagePlanLabel` owns plan spelling.

## Refresh contracts

The usage popover ignores null focus destinations and redundant focus entry. Preact can remove the focused refresh button during rendering. Redrawing in that focusout handler can retain stale busy content. Outside presses clear both hovered and pinned state.

Arc announces newly observed refresh outcomes once. Reopening the popover does not announce completed refreshes again.
