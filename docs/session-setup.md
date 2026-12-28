# Session setup and controls

[`composerview.ts`](../extension/src/composerview.ts) projects controls and launch setups. [`webview/chrome.ts`](../extension/src/webview/chrome.ts) owns the New session menu. [Account usage](account-usage.md) owns account-wide limits.

## Starting the first session

New session appears below the empty timeline message while Arc lists no sessions for the workspace. The action waits until Arc finishes reading saved setups. It does not wait for session discovery to finish. The scan of dispatched sessions and compressed Codex rollouts that Arc has not read do not delay it. A failed discovery keeps the action. The action follows New's setup rules. Routine refreshes keep the action while the same scope remains empty. A session that a refresh lists removes the action and closes its menu. Workspace or repository scope changes also remove the action and close its menu. With no reusable setup, the menu focuses Agent so the reader can choose Claude or Codex and review the defaults. Creating the draft opens and focuses the Prompt box. Send starts the session.

Opening Servers can start a provisional Claude child without creating a transcript or durable session record.

After the first prompt is accepted, Arc keeps the provisional shell interactive until a complete render identifies its durable replacement. Delayed queue edits follow adoption. Delayed refusals restore text only when its revision remains unchanged.

New inherits the selected session's setup and stored permission, including an agent-default permission. Without a stored permission, it uses `Auto` for Claude or `Approve for me` for Codex. Without a selection, it uses the latest available recent setup, even when a pin hides that row. Pins never change New's primary setup. Recent setups keeps an unpinned setup that matches Same setup as current.

Current-setup launches and handoffs wait for pending model evidence before capturing the setup. Explicit model picks, recent setups, and pinned setups start without waiting. The session and panel that started the launch keep ownership.

Pins and recents belong to the launch project, using the first folder in a multi-root workspace. Handoffs keep their source folder. Successful draft submission or first remote input updates that destination's recents even after project selection changes.

[`domain/session-setups.ts`](../extension/src/domain/session-setups.ts) owns setup validation and recent-list limits. [Navigation](panel-navigation.md#context-menus-and-copy) owns response-link handoff content, setup, folder, labels, and source navigation.

## Session controls

The Model control shows the model name, then the effort and any speed other than Standard in quieter text, as in `Opus 5.6 high Fast`. Under the pointer and while the menu is open, both take the ink of the name. A model without an effort setting shows none. An effort that Arc does not know is named in the hover. That speed is the one selected for the next turn, else the recorded one. A Codex session that has chosen and recorded no speed shows the one that its settings name. No known speed shows nothing. A Claude session with Fast selected shows `Fast` also after a turn that did not run fast. When the recorded turn ran at more than one speed, the button shows the selected speed if it is not Standard, and otherwise nothing. The hover then names the selected speed, if the button shows one, and `Mixed speeds`. A new session draft shows a selected speed the same way. In a narrow prompt box the model name shortens before the effort and the speed. The Speed choices of the Model menu and [`/fast`](prompt-delivery.md#local-controls) change the speed. The control's hover names a speed that waits for the next turn. It does not name a single recorded speed, even one the reader selected. Its accessible description names both, and distinguishes them. Unknown or interrupted-model evidence never borrows another model's speed. The live card carries speed separately and displays it only for its confirmed model. [Context evidence](accounting.md#context-evidence) owns the prospective pricing basis. A recorded model outside the menu rows uses the [compact model name](turn-cards.md#card-sources).

The Model menu has a section for the model, and one each for the effort and the speed when a listed model offers a choice. A model that offers only Standard shows that speed alone, and a model without efforts reads `Effort is not available for Haiku 4.5` there. The menu grows until its longest set of pills fits on one line, as far as the panel allows. Each section keeps the room of its largest set of choices, and an older model that was chosen when the menu opened stays in view, so the rows stay in place when the reader picks another model. A speed in use stays in the menu when the model of the next turn does not offer it. The menu shows a press at once and stays open. [`webview/model-menu-picks.ts`](../extension/src/webview/model-menu-picks.ts) holds each press until the host applies or refuses it, and shows the efforts and speeds of the pressed model. The host applies the presses of one session or draft in order. It checks an effort against the model that applies then. A refusal returns the menu to the value in use and shows its reason in a notification. The list puts the newest version of each model first, in the agent's order. `N older models` opens the others. Two names belong to one model when only their version number differs, so `Opus 5.6` and `Opus 5.6 with 1M context` are two models. A number that letters follow, as in `120b`, is no version. Neither is a number joined to a unit, as in `4-bit`. A name without a version is never older. The chosen row is the model on the button, and it always stays in view. The model and the effort that the agent's settings make the default end in `(default)`. Effort and speed pills that need two lines share them evenly. When the agent lists no model that Arc can show, the menu keeps the Effort and Speed sections of the model in use. [`view/model-picks.ts`](../extension/src/view/model-picks.ts) owns the order.

A saved Claude speed is a separate field from the Codex service tier. Without one, and without a speed that the running process accepted, the Model control shows only the recorded speed. A saved Fast names the resolved model it was chosen on. A running process shows the speed it last accepted, whatever is saved, also after a `/model` typed in the session. Without that speed, Fast applies only when Arc knows the model of the next launch and it is the saved one. A listed model that Claude does not report for fast mode uses Standard. So does Opus 4.8, listed or not, because the API rejects fast requests on it. The launch model is the selected model. Without a selection it is the applied default, and it is unknown when the session's recorded model differs. An alias without a row is also unknown. When Fast is selected and the newest finished turn began after the choice, the detail compares the tiers that the turn's requests on its model hold. If each holds a tier and none is `fast`, the hover reads "Fast is selected. The last turn did not run fast."

Edit on a pinned setup opens Edit pinned setup inside the New session menu. Save pin updates the setup and keeps its order. Arc restores the main view and its previous choices after a successful save or Cancel. Closing the menu before submitting a save discards the edit. Edit on a recent setup loads its values into the main view. Create draft uses those choices to open a draft.

The New session fields and the Agent and Permissions controls use the shared [combobox contract](panel-accessibility.md#keyboard-and-screen-reader-contract). Choosing the already selected row preserves saved launch values. Choosing a different default Model omits model and effort overrides. Choosing a different default Effort omits only effort.

Catalogs belong to agents. Selected and pending choices belong to sessions. Recorded turns settle pending choices. Claude effort commands that start turns wait for running work to finish.

A Claude launch alias such as `opus` names the model that the installed CLI gives it, so a running child and the model list can disagree after a CLI update. While a child of this window runs, idle or busy, the last model that it recorded names the Model control and the live card and prices the next turn. A fallback model counts as recorded. It is also the chosen menu row, when the list has a row for it, and supplies the effort choices. The saved selection and inherited setups keep the alias. A model pick ends this until a turn that starts after the pick records a model. The alias resolves from the model list when the child exits, and until a new child records a model. A turn that starts after a pick and records a model confirms that pick, also after the child exits. An unconfirmed Claude pick that differs from the recorded model and has no row in the model list gives no next-turn price, and keepalive refuses it. Codex sends its selected model with each turn, so its selection always applies.

A model list belongs to the CLI file that gave it. Arc records the resolved path, size, and modification time of the file that each launch starts from. A package script that Node runs is that file. Arc compares the file at each request for account usage or models, before each new child, and again when an answer arrives. A changed file drops the held list, its saved copy, and an earlier read failure, and it starts a new read of the applied defaults. An idle child of the changed file then answers for models. A running child of an older or unknown file cannot answer for a known file, and a late answer or failure from an older file is discarded. When the read of a changed file fails, the first request two minutes or more later reads it again. Until a list arrives, saved models, inherited setups, pinned setups, and recent setups keep their values. When Arc finds no file, such as for a bare command that `PATH` does not hold, nothing counts as a change. When the path setting is empty and another installed CLI takes the place of a missing one, that CLI is a changed file. A read that fails while the file is missing runs again after the file returns. Arc resolves a relative CLI path from the workspace folder for this file comparison.

Codex presets map approval policy, approval reviewer, and sandbox policy. Without an Arc choice, Codex configuration and folder trust decide effective values. Thread and turn sandbox spellings differ. Preserve the wire adapter's translation.

A stopped Codex turn without a model displays the session's last reported model. That identity supplies no effort, context, or price. Newer reported models and existing selected or pending choices retain precedence.

A draft takes its setup from its profile alone. Session picks and per-agent permission choices do not change it. Pending or successful first submissions block setup changes because the child uses the captured setup. In that time a setup control with choices keeps its normal look, and its hint says why it takes no press. A control with an empty menu stays dimmed, and its hover does not say that the draft is starting. Failed first submissions permit retry changes. Typing or draft-control changes retain a draft after selection changes. The launcher's custom form alone does not retain an untouched draft.

[`webview/composer-controls.ts`](../extension/src/webview/composer-controls.ts) owns Remote Control presentation. [`composerview.ts`](../extension/src/composerview.ts) owns its words for each agent. [`webview/composer-presentation.ts`](../extension/src/webview/composer-presentation.ts) owns next-turn price changes and focus transfer. [Context evidence](accounting.md#context-evidence) owns pricing and cache qualifications.

An explicit programmatic service tier belongs to its launched session in the saved session-settings store. Reload, model and permission changes, child replacement, resume, clear, and fork retain it. Omitted selections remain absent. Independent sessions inherit no sibling tier.

A typed [`/fast`](prompt-delivery.md#local-controls) stores its selection in the same store. A press on a speed in the Model menu runs the same steps with that speed as its target. Standard needs no current speed. Any other speed needs the evidence that the command needs. A refusal shows its reason in a notification. A draft holds it until adoption and starts no session. An accepted speed counts as a setup change, and a draft keeps it through navigation. A Codex speed does not carry to a Claude draft. A draft that changes during the speed reading refuses the command. In a Codex session, the command changes `priority` to an explicit `default`, and it changes Standard and Ultrafast to `priority`. Model and effort stay unchanged. Without a saved Codex selection, the command reads the child's applied speed, then Codex settings through a control read. An absent speed reads as Standard. A malformed, conflicting, or unsupported reading, or a failed read, refuses with no saved change. A later model without Fast refuses delivery until the reader selects Standard or a supported model.

In a Claude session, the command changes Fast to Standard and any other state to Fast. A speed never chosen in Arc counts as Standard. A saved Fast that the current model cannot run turns off. A Claude speed carries through a draft's effort and permission changes. Picking a Claude model other than the one Fast is on turns Fast off, in a draft and in a session, and a changed agent drops the speed. A running process leaves Fast before it receives the new model. A refused model restores Fast on that process when Fast is also saved. Any other failure of the process retires it and leaves the store unchanged. The settings save comes last. When that save fails, the process stays on the new model at Standard.

## MCP controls

Opening Servers reuses a running Claude draft child through pending server startup and first-prompt delivery. Drafts and recorded sessions keep separate readings.

Claude supports status, toggle, and reconnect. Codex supplies status only. Only `disabled` means off. Preserve unfamiliar states without treating them as disabled.

Arc reads an attached Codex session's server list from that session throughout a turn, even while an account refresh waits. Returning to the session restarts an unfinished first read. Reopening Servers during a read shares the request for that thread. Codex applies the session's project configuration and trust rules. Arc uses a separate child for status when the session has no attached child.

Claude sometimes answers a status request with an empty list until its claude.ai connectors load, shortly after the child starts. When a Claude child answers an empty list within 10 seconds of its opening exchange, Arc asks again every 250 milliseconds until the list fills or that window closes. A failed retry keeps the last list. The read stops when the child exits or retires, or when no caller's check holds. Opening Servers again replaces the earlier caller of a read in flight, and a read that no caller still wants stops. Selecting another session stops the first read of a session that is not running. A stopped read leaves the server list unchanged. A turn-end read joins a read that is still asking, and otherwise sends one request. A refresh of pending servers stops at an empty list.

Claude persists some MCP changes only during orderly shutdown. Close child input before killing an unresponsive process. Status reads started before a toggle cannot overwrite its result.

[`agenthost.ts`](../extension/src/agenthost.ts) owns MCP discovery and child shutdown. Authentication and server configuration have no panel workflow.

## Context detail

[`webview/context-detail.ts`](../extension/src/webview/context-detail.ts) renders detail. [`webview/composer-controls.ts`](../extension/src/webview/composer-controls.ts) owns its disclosure and focus.

The Context popover opens after a short hover. Focusing or pressing the context figure opens a closed popover immediately.

The main bar shows used context as a share of the context window. A mark on it shows the auto-compact limit when Arc knows one. Arc draws a short bar for each category when the category totals equal the occupied tokens. Otherwise it shows only the percentage table.

For Claude, free space supplies Remaining, separately from compaction reserve. Claude counts free space against the auto-compact window when one applies, so Remaining is the room before Claude compacts. The limit is the occupied tokens plus free space while auto-compact is on.

For Codex, the limit is 90% of the whole context window, or the reader's `model_auto_compact_token_limit` when that is lower. Codex records 95% of the whole window as its usable window, so Arc derives the limit and marks it with `about`. Remaining counts to the limit. The limit does not need the category breakdown, so the mark stays when the breakdown is unavailable. Arc takes the settings only from a completed read for the session's folder after the last settings change. Without that read, or when `model_auto_compact_token_limit_scope` is `body_after_prefix`, Arc knows no limit and Remaining counts to the usable window. When a completed read changes the settings, Arc refreshes the context of that folder's Codex sessions.

[`claudecontext.ts`](../extension/src/claudecontext.ts) saves the last Claude reply of each session. Arc also asks for one after a turn, when Claude reports idle and no prompt waits or runs. The process stays open until that reply is saved. When no live process holds the session, the popover shows the saved breakdown and limit with the used context from the record. It does not show a saved reply after a later compaction, after `/clear`, or for another model. It also does not show one when every turn that Arc holds started after the reply, because an unread compaction can lie between them.

Inspection starts no child or model turn. Invalidation affects only that session and rejects obsolete replies. An open Context popover keeps its last measured detail until a reply replaces it. A Codex reply that waits on pending tool calls or a new measurement never replaces a measured detail. [Context evidence](accounting.md#context-evidence) owns provider estimates and unavailable states.

The foot of the popover holds Compact, Remaining, and the **Compact when idle** button, which is pressed while the choice is on. Its hint gives the wait of the session's agent, or the smallest context that Arc compacts while the session is under it. A tick stands before its words while the choice is on. The button shows the same state for a session with its own saved choice and for a session that follows the VS Code setting. A change of the choice shows on the button without a redraw. After a press, the button keeps the reader's choice until the host answers that press. [Session compaction](session-compaction.md#compaction-of-an-idle-session) owns what the choice does.

## Project setup storage

[`projectsetups.ts`](../extension/src/projectsetups.ts) serializes each host's project pins and recents together. Simultaneous windows can lose one same-project change. Arc reads other-window pins before a panel launch from a pin, a pin change, or a project refresh. Actions carry displayed project ownership. Recent-row pinning carries displayed values so shifted history cannot pin another setup.

Saving, launching, and unpinning from the panel check the displayed pin against the project's saved values. Arc refreshes the list if the pin changed or disappeared before the action. A save that matches another pin fails. Saving keeps the pin's key. An Arc CLI launch by key uses the setup the window offers when it receives the request.

If a project refresh interrupts Save pin, Arc asks the reader to open the New session menu and edit the pin again.

Project identity uses the canonical common Git directory across checkouts, registered worktrees, and opened subdirectories. Non-Git folders use canonical folder paths. Failed identity reads retain successful identities or leave storage unavailable. Folderless windows have no reusable setup.

When Arc initializes a project entry, it saves copied legacy pins and empty recents together. An existing entry blocks another import even if it is invalid or empty. Arc leaves the legacy storage unchanged.

## Model resolution

Setup summaries and draft Model controls describe an omitted model as the agent's default. When a ready reading resolves a model, summaries include its label and a default marker. Loading, unavailable, or absent readings name only the agent default. Launching, editing, pinning, and saving preserve omitted model and effort overrides.

Use [`view/model-picks.ts`](../extension/src/view/model-picks.ts)'s `recordedChoice` across controls, inherited setups, and price projection. It handles model windows, Bedrock prefixes, snapshots, aliases, and deployment suffixes. Keep ambiguous API identities unresolved. Several rows with one identity resolve to the visible model-menu row.

`defaultIdentity` projects applied defaults onto that row without changing saved or wire values. While the Model field shows the saved selection, a `default` value reads as its menu row. The applied default read does not change that. A row that combines aliases with a model row shows that model's label. A sole `default` row shows its resolved model id. A `default` row without a resolved model keeps its own label. A saved model id, such as `claude-opus-5-6`, resolves to the named row that shares it with the `default` row. Window-added values such as `opus[1m]` resolve across controls, launching, and setup checks. Inheritance retains a recorded differing window. Per-model defaults and switch values still require exact resolution.

## Draft initialization

Arc registers reader-started parents before the first selected-only refresh. That refresh builds the selected row synchronously from held catalogs. Later persistence or focus messages do not rebuild the parent projection.

## Catalogs and applied defaults

The first visible ready panel requests catalogs independently of history loading. MCP-only requests skip catalog children. Saved same-CLI-path catalogs remain pending until the first fresh answer. Pending catalogs keep stored setups startable. Loaded catalogs restore missing-value checks. Failed reads restore checks only without a saved catalog.

Profile changes retire distinct provisional children unless a child accepted its first prompt. Acceptance uses the agent and draft key and survives later save or adoption failures.

Key defaults by agent, working directory, and committed model value. Requests also carry the configuration revision. Windows folder comparisons ignore case. Saved readings remain visible while one fresh read runs per key. Fresh answers replace displayed and saved values, including unavailable answers. A reading answers without waiting for its process to exit. When a New Session launcher lookup is the first to hold its key and finds a saved value for it, the panel gets that value at once.

Unobserved configuration changes, including environment changes, can leave saved readings stale. Selecting the displayed default omits the override, so the CLI applies its actual default. [Configuration watches](development.md#configuration-watches) owns invalidation.

Claude metadata children omit effort overrides. Codex metadata uses app-server defaults, excluding TUI-only managed model defaults. Missing metadata leaves omitted launch values valid. Visible model rows combine aliases without changing raw pricing or attachment catalogs.
