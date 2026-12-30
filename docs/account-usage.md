# Account usage

[`usageview.ts`](../extension/src/usageview.ts) normalizes readings. [`webview/composer-controls.ts`](../extension/src/webview/composer-controls.ts) renders detail. [Context evidence](accounting.md#context-evidence) owns session context and pricing.

## Usage status bar

Account limits come from CLI account readings and live events, never transcript token totals.

Arc shows the age of the oldest displayed reading. A fresh event can update its reading without making an older cap appear newer. Arc updates a reading's age when it accepts it, even if utilization stays the same.

Each popover heading shows the plan beside the agent name and the group's oldest displayed reading age on the right when it exceeds two minutes. Its native tooltip shows the full local reading time. A failed or empty read displays a warning line under that heading. A group without figures or a warning displays `No usage reading`. When the last complete Claude answer held no limits, it displays `Claude did not report any usage`. An empty reading that returned no usable figures warns `Claude did not report any usage` or `Codex did not report any usage`.

When the reader selects `refresh`, Arc checks Codex account eligibility before it finishes the refresh. Bedrock Codex accounts contribute no subscription figures, plans, groups, refresh outcomes, or announcements, including after busy-wait expiry. Discovery removes retained Codex limits from workspace state. Arc keeps Claude readings and historical usage files. Unknown accounts, signed-out accounts, and discovery failures retain retryable errors.

Fresh values arrive through live events, child completion, transcript discovery of finished work, idle control reads, or shared usage files. [`agenthost.ts`](../extension/src/agenthost.ts)'s `UsageReadQueue` owns refresh attempts. Newer admitted readings clear feedback without changing expired attempts' outcomes.

Explicitly unavailable Claude limits retain saved figures and their original age without warning. `refresh` retries. An admitted reading restores automatic refresh.

[`usageview.ts`](../extension/src/usageview.ts)'s `foldUsage` combines complete readings and partial events. Complete readings preserve model-scoped live windows absent from the answer. Cap-only answers retain live windows because money caps supply no window clocks.

Without a reported credit reset, the cap uses the next month boundary at midnight UTC and marks it expected. A valid live-event credit clock replaces that estimate.

Named Codex model buckets never replace account figures. Both usage faces omit them. The complete per-limit inventory remains unread until the server actively publishes a bucket.

Claude's unnamed `seven_day_overage_included` bucket is omitted. Named account-response model limits remain available. The rate limit tier of the local Claude profile tells the Max plan from the Ultra plan. Arc applies the tier only to the popover heading. Saved readings and usage history keep the reported plan. Arc shows no usage multiplier. `usagePlanLabel` owns plan spelling.

## Login changes

The bar shows figures for the window's login. Arc resolves each window's configuration folder against its first workspace folder. A child resolves its folder against its own working directory at launch. An unset or empty override names the default login. An explicit path to the default folder names a separate login.

Arc binds each Claude child to its opening account when both profile reads agree. Arc asks each Codex child for its opening account and holds live events until it answers. A Codex usage read checks the login again.

A confirmed account key admits figures from any configuration folder with the same key. When Arc cannot identify the window's Claude login, it admits unidentified Claude readings from the window's configuration folder. An unidentified reading stays in its window. `refresh` reports when it finds no figures for the current login.

Arc restores saved usage after it confirms the matching account key. A parsed Claude profile with different identity or no signed-in account clears its figures. The same update shows the new plan heading when the profile identifies the plan. A failed, incomplete, or oversized profile read leaves the key and figures in place.

A Codex login file change clears the failed-read mark and account exclusion. Arc starts one idle read when the window already has Codex figures or a Codex key. The figures stay while Arc checks the login. A different or missing key from the account check clears the figures. A check whose account read fails keeps the figures, and a refresh that the reader asked for shows the error. Arc discards a limits answer without an account id and keeps the confirmed key and figures. A usage reading that a login file change interrupts passes its unfinished refresh to that idle read, which publishes the figures of the login it confirms or why it failed. Another change during the idle read passes the refresh to the read of the newest change. A window without Codex figures or a Codex key starts no such read, and the interrupted refresh ends without figures, with the error of a reading that failed.

## Usage across windows

Arc shares figures from identified readings through the [latest usage files](data-sources.md#shared-account-usage). A window imports figures for its confirmed account when a panel opens, when a visible panel or its window gains focus, and on a 30-second check while any panel is visible. The timed check lists files when the folder changes.

An import keeps the newest reading for each limit. A newer complete reading removes omitted limits under the same rules as a local reading. An import skips excluded accounts and figures dated more than five seconds ahead. Arc skips figures read before the last Reset Panel State and ignores a reset time more than five seconds ahead, including after reload. An import updates the usage bar, its reset timer, and the workspace snapshot. It clears failed-read feedback for an agent when its figures advance. An explicit refresh in progress keeps ownership of its result. Only readings from the agent enter usage history.

A visible panel in the focused window can start a Codex read when it shows a reading for that login and its newest reading is at least 30 minutes old. Arc imports shared figures first and skips excluded accounts. One window claims the read for the account. A failed attempt counts for 30 minutes and adds no warning. `refresh` takes priority over the background read.

## Refresh contracts

Moving focus from the usage bar into its popover keeps the popover open. The usage popover ignores null focus destinations and redundant focus entry. Preact can remove the focused refresh button during rendering. Redrawing in that focusout handler can retain stale busy content. Outside presses clear both hovered and pinned state.

Arc announces newly observed refresh outcomes once. Reopening the popover does not announce completed refreshes again.
