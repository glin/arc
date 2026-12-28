# Design goals

Use these goals to decide whether a proposed feature belongs in Arc. [`architecture.md`](architecture.md) maps the implementation. [`criteria.md`](criteria.md) records the author's personal pass or fail requirements.

## Product job

Arc helps one reader direct several coding agents and review their work in VS Code. It reads the records their CLIs write, and it sends prompts, answers, and comments through each CLI's protocol. It does not choose tasks or assign agents.

The session list shows which sessions need attention. The timeline shows turns inside the selected session, newest first. A turn card puts the agent's response beside recorded files, diffs, commits, activity, cost, and context. The Prompt box lets the reader act on that review without switching tools.

Arc follows the author's workflow. The CLI status companion also works for teammates without an editor. The panel is where the reader reviews work and directs agents.

## Example use cases

These examples show how a reader uses Arc today. They change often, and none is a requirement.

- Work directly in one session and review each turn.
- Talk to one session that directs the others, and open a worker only when something looks wrong.
- Return after some hours and see what finished and what needs an answer.
- Ask an agent to find an earlier session or request.
- See the commits a session made without reading each diff.
- Check the remaining account usage before a large task.

## Simple and composable

Arc must stay simple and composable within VS Code. It must fit existing tools without requiring a new workflow. Each feature must remain useful independently.

Arc must not prescribe branching, worktrees, planning, or handoff formats. Features must work without naming conventions for plans, handoffs, or repository files. The reader and agents choose handoff content and workflow.

Prefer primitives that readers and agents can combine. Name the decision that will vary. What facts or actions must Arc supply? Can the reader or agent change the workflow in a skill or short script without waiting for an Arc release?

For example, a reader wants to know whether a narrower review saves money without missing bugs. An agent needs each review's findings and estimated cost to compare both approaches on the same change. The reader decides which tradeoffs matter and which findings warrant an interruption.

## First-class agents

Claude and Codex have equal standing. The session list supports several sessions of either agent at once. A new agent needs its own protocol, record reader, and pricing support. Shared presentation preserves differences that matter to the reader.

The CLIs and their records remain the source of agent work. Arc reads sessions started in another client and sends new input through the agent's own protocol. A reader can choose the client that fits the moment.

## Review after the work

The reader reviews completed work rather than approving each edit as it happens. The response is an agent claim. Recorded file changes, diffs, commits, and usage sit beside it, with limits shown when the record is incomplete.

A session has several reading levels: a short heading, turns, activity, and detailed records. The reader opens detail when it helps a decision. Newest turns appear first because the reader usually returns after work has happened.

A figure on a chip or row must tell the reader something essential about the session, or inform what the reader does next. A figure that is only interesting stays in the detail behind a chip. Before adding a figure, name the reader decision it informs.

Read and unread state, archive, pins, labels, and saved views help the reader track attention across sessions. A group connects sessions that serve one piece of work inside the current project. These are reader-owned labels rather than facts inferred from file names or agent summaries. A session list filter that an agent sets at the reader's request belongs in Arc. The filter changes no label, pin, or archive state, and the reader can change or clear it.

Comments remain attached to the turn or selected passage they answer. Sending a later prompt carries unsent comments to that session. A review that finds a problem can therefore produce a directed response in place.

## Cost and context

Every turn shows what the record can establish about usage and cost. The breakdown separates main-agent work from delegated work. An unsupported price or incomplete child record remains visibly partial.

Context and prompt-cache information help the reader choose whether to continue, compact, or hand off. Arc reports recorded facts and labels estimates. It does not turn an estimated list price into a subscription charge.

Keep the last known figure visible while Arc loads or rebuilds. New records alone never hide it. Hide it only when its scope, reporting period, pricing, or settings change. A change that hides a known figure names each trigger and its measured time from disappearance to return on a large project, across repeated rebuilds.

## Boundaries

Arc uses VS Code for the file tree, editor, diff viewer, terminal, theme, and platform controls. It adds a graphical agent surface inside that editor. It has no account or hosted service. Each window opens a local channel for the reader's own agents, and the channel closes with the window. Panel usage metrics stay on the machine and are internal. They have no setting or command, and they are off unless their `panel-usage` folder exists.

Arc's interfaces must stay local to the machine. This boundary covers direct remote connections, tunnels, relays, and inbound webhooks. Remote access and remote control use native Claude Code or Codex features where available.

Arc has no code-hosting integration for pull requests, issues, reviews, or remotes. It adds no persistent VS Code status bar UI. The panel covers the open project and its registered worktrees, not every repository on the machine or several unrelated workspaces. It opens existing worktrees but creates and deletes none.

The CLI reads sessions and starts agents through the selected local window. An explicit standalone launch runs without a window and keeps its result in local files. At the reader's request, the CLI acknowledges delivered, completed turns or delivers messages to sessions. A message to a closed session that the workspace started opens the session. The CLI queues a message when the reader requests it for a running session or delivery has a temporary blocker. Within a task that the reader gave, a session can also message a session that it started. The CLI sends observed agent follow-ups to sessions the requester started. It changes session names, labels, pins, and archive membership. It asks the selected window to save its performance diagnostics.

A hosted agent can request repeated self-compaction after its turn, with one explicit saved continuation per request. Arc never chooses that continuation or renews execution limits. The reader can turn on an automatic compaction, for one session or as a setting for all, which runs once in each idle wait, shortly before the prompt cache expires. It is off by default. Arc has no standalone desktop or web application.

The panel must remain responsive with many sessions. Reads are bounded, derived caches are rebuildable, and expensive history work waits for an explicit request or a background budget.

A feature must make review or direction easier for this reader. It must not make one agent the default or hide uncertainty in a cost or activity figure. After a restart, a session row shows its saved turn count and cost without a mark until session discovery replaces them.
