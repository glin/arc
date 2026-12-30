# Development workflow

## Fast iteration

Start with quick, named checks locally. Use the cheapest check that reaches the change, in the order `AGENTS.md` gives. Run the relevant extension Node or browser test files directly.

```bash
node extension/test.mjs node <files>
node extension/test.mjs browser <files>
```

Paths are relative to `extension/` or the repository root. An invalid filename stops the command with an error. Use the [isolated editor](isolated-editor.md#isolated-extension-host) for changes that need a real VS Code window.

For broader local checks, the first command runs direct units and the second includes static checks.

```bash
npm run test:iterate
npm test
```

Format your changes before handoff. In an isolated worktree, format every covered file.

```bash
npm run format
```

With upstream access and authorization, use the [GitHub tests workflow](../.github/workflows/tests.yml) for heavy test lanes and the full suite. Use [perf-compare](performance.md#github-workflow) under the same conditions for supported startup comparisons. Prefer these workflows even when local memory is available.

A new push to a branch cancels the older tests run of that branch, except on `main`. When you need a result, let its run finish before you push again.

Use Node 26, the active long-term release, for local work. VS Code runs the extension on the Node.js version that it bundles, so the test jobs of the GitHub tests workflow run those versions: Node 22 of the oldest supported VS Code on Linux, and Node 24 of a current one on Windows and macOS.

The host work check runs only on Windows with Node 26. The `host-work` job of the GitHub tests workflow runs it there, and the other jobs skip it. A landing on such a machine comes before any GitHub run, so run the check first, from `extension/`:

```bash
npx --no-install vitest run src/startup.host-work.budget.test.ts
```

Only the repository owner authorizes publishing candidates upstream. Check that `origin` points to the upstream repository before pushing an authorized candidate there on a temporary branch. External contributors use local checks. Use the [local commands](testing.md#checks-and-lanes) when you lack access or authorization. Use them for checks outside workflow coverage. Follow [Handoff checks](testing.md#handoff-checks) and run any local checks that a landing gate requires.

Before pushing `main`, confirm that the `host-work` job of the GitHub tests workflow passed for the exact commit on a temporary branch.

Record the full tested commit SHA and results. List unrun checks as pending in the handoff. Preserve the tested commit elsewhere. Delete only the temporary local and remote branches you created for these checks.

### Machine load

`scripts/test-suite.mjs` applies each lane's load rules, even when it runs only one lane. These commands include `npm test`, `npm run test:all`, `npm run lint`, `npm run typecheck`, and `scripts/verify-landing.mjs`. `extension/test.mjs browser` takes the admission of the browser lane. `extension/test.mjs full` admits each lane when its selection reaches both the Node and browser lanes. Its Node lane includes the integration tests, so it uses the `extension-integration` lane's limits. `extension/test.mjs node`, a one-lane set of named files passed to `extension/test.mjs full`, and a direct Vitest run skip the memory wait. Named browser files still take the browser lane lock.

`LANE_LOADS` in `extension/test/machineload.mjs` gives every suite lane one of three classes:

| Class | Lanes | Admission |
| --- | --- | --- |
| Static | Format, lint, type checks, webview globals, and the CLI build | The lane starts at once |
| Unit | Unit, subprocess, hook smoke, and CLI smoke lanes | The run waits while free physical memory is under the lane's floor |
| Heavy | `browser`, `panel-mockup`, and `extension-integration` | The run takes the lane's lock, then waits while free physical memory is under the lane's floor |

A platform lane takes the floor of the lane that holds its tests, and `extension-platform` also takes the lock of `extension-integration`.

Each floor is 1.5 times the lane's measured peak private working set at four workers, summed over the lane's process tree. A unit floor is at least 1 GB, and a heavy floor is at least 2 GB.

Two runs can run different lanes at the same time, and the same static or unit lane at the same time. Only one run at a time holds the lock of a heavy lane. A run releases that lock when the lane ends. `extension/test.mjs browser` takes the browser lane lock as a single lane, and the [panel startup measurement](performance.md#startup-measurement) takes every heavy lane lock.

Each lock is `arc-<lane>-tests.lock` in the directory that `os.tmpdir()` returns. The browser lane lock is `arc-browser-tests.lock`, which the isolated editor also takes. Runs whose `TEMP`, `TMP`, or `TMPDIR` values differ use different locks and do not wait for each other. Waiting runs take a lock in the order they arrived. While another run holds the lock, a waiting run prints the holder's PID, start time, and command every 30 seconds. Every wait line names how many runs are ahead of it in the queue. Each waiting run keeps a ticket in a `.queue` directory beside the lock. A ticket loses its place when its process ends, or when another waiting run sees it go unrefreshed for three minutes. The lock releases at once when its holder's process ends. A live holder that stops refreshing the lock for three minutes also loses it. The takeover of a stale lock has a rare three-run race. That race can let two runs of one heavy lane run together. A lane that overlaps another through this race does not show a defect in the change under test.

While it waits for memory, a run prints the free memory and the floor every 30 seconds. Windows reads available physical memory. Linux reads `MemAvailable` from `/proc/meminfo`. macOS counts free, inactive, and speculative pages from `vm_stat`.

A child lane skips memory waits if its parent already admitted the run. The run adds its PID and a random token to `ARC_TEST_SUITE_HOLDER` for its children. While it runs, it keeps a marker file for that token in the `arc-test-holders` directory beside the locks, and refreshes it every 30 seconds. A run counts as nested when that variable names another live process with a marker refreshed in the last three minutes. A heavy lane lock records its holder's token. A nested run still takes a heavy lane lock, unless the lock names a PID and token from that variable.

| Variable | Effect | Default |
| --- | --- | --- |
| `ARC_TEST_LOAD_DEADLINE_MINUTES` | How long a run waits for each heavy lane lock, and how long it waits for memory before each lane | `40` |
| `ARC_TEST_MEMORY_FLOOR_GB` | The free memory floor in GB for every unit and heavy lane. `0` disables the memory wait. The GitHub workflows set `0` | The floor of each lane |

| Exit status | Cause |
| --- | --- |
| `75` | Another run held a heavy lane lock, or earlier queued runs still waited, until the deadline. A suite report marks the waiting lane blocked and later lanes cancelled, also when the lane's own child waited. `scripts/verify-landing.mjs` also exits `75` |
| `76` | Free memory stayed under the floor until the deadline. A suite report marks the waiting lane blocked and later lanes cancelled. `scripts/verify-landing.mjs` also exits `76` |

A Vitest lane runs at most four workers, as [Browser selection](testing.md#browser-selection) describes. `scripts/typecheck-parallel.js` runs two checks at a time. `extension/test/machineload.mjs` owns the lane classes, the lane locks, the memory read, and the worker cap.

## Source commits

Use the assigned topic branch for initial candidates and correction commits. Stage only the task's changes, then run this command from that checkout:

```bash
node scripts/commit-topic.mjs <assigned-topic> -- -m "fix(scope): describe the change"
```

`scripts/commit-topic.mjs` checks the checkout's attached branch against the assigned topic before running `git commit`. It refuses `main`, including an assignment to `main`, detached checkouts, mismatched branches, and Git environment overrides for checkout or index paths. Arguments after `--` pass directly to `git commit`. The existing quality hook still runs. Keep test and acceptance decisions at [landing](testing.md#checks-and-lanes).

This command protects commits made through this workflow. Raw Git commands and direct fast-forward merges bypass it. Topic delivery still requires the existing landing preflight against the exact candidate and current target. The private plans repository uses its separate commit policy.

## Subject guides

Use [Installation and packaging](installation.md) for installer checks and bundled tools. Use [Performance diagnostics](performance.md#performance-capture) before profiling.

Use [Testing](testing.md#verification) for test categories and [Demo assets](demo-assets.md) for screenshots and static demo changes.

Use [the isolated editor](isolated-editor.md#isolated-extension-host) for `scripts/isolated-editor.mjs run` checks. The owner opens a manual window with [`launch-isolated-extension.ps1`](isolated-editor.md#restored-tab-check).

Use [Handoff checks](testing.md#handoff-checks) for shared checkout and landing checks. [Landing acceptance](testing.md#checks-and-lanes) retains complete failure reports and explicit unrelated-failure dispositions. Use [Timeline checks](testing.md#timeline-checks) for the read-only Claude sweep.

## Dependencies

Use Node.js 22.12+ for source builds.

Install extension and CLI dependencies before building or testing:

```bash
npm install
npm --prefix extension install
npm --prefix cli install
```

Installing the extension's dependencies with `npm install` or `npm ci` also downloads Playwright's headless Chromium shell, which the browser tests launch first. The download is about 100 MB. It happens on the first install and when a Playwright update needs a newer build. It writes to the per-user Playwright cache outside the repository. It also deletes browser builds in that cache that no Playwright installation on the machine uses. The install skips the download when `CI` or `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` is set, or when development dependencies are omitted. `install.sh` sets `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD`. A failed download does not fail the install. To download the browser after a failure, run `npm --prefix extension exec -- playwright-core install chromium-headless-shell`. [Browser selection](testing.md#browser-selection) explains the channel order.

The panel shots and their test write WebP files with the ImageMagick 7 `magick` command. Put `magick` on the `PATH` before running the full test suite:

- macOS: `brew install imagemagick`
- Windows: `winget install -e --id ImageMagick.ImageMagick`
- Linux: install ImageMagick 7 from the distribution when it packages version 7, or the AppImage from the [ImageMagick download page](https://imagemagick.org/download/). An ImageMagick 6 package has no `magick` command.

`npm install` reuses existing dependencies and updates the lockfile when needed. Replacing an in-use package conflicts with running tests on Windows.

Type checks and type-aware lint use `tsrs`, a Rust port of the TypeScript 7.1 compiler. Both disable fast mode and ignore `TSRS_*` environment overrides. `scripts/check-types.mjs` starts a type check and `scripts/oxlint.mjs` starts Oxlint. The root, extension, and CLI packages pin the same `tsrs` version. npm installs the native executable as a platform-specific optional dependency. `tsrs` publishes executables for x64 and arm64 on Windows, macOS, and Linux. On another platform a type check names the supported platforms and fails, and type-aware lint and source analysis fail too.

Tests and scripts that analyze source import `extension/test/source-parser.mjs`, the only module that starts the `tsrs` API. It starts one `tsrs` helper process when it loads, ignores `TSRS_*` environment overrides, and releases each file after it is parsed. The helper ends with the process that imported the module. `extension/tsconfig.json` sets `module` to `Node20`, because the extension's test files are CommonJS and import this ES module.

The extension host and CLI `tsconfig.json` files name their ambient packages in `types`. For the files that each project includes, type checks and type-aware lint load Node types, and in the extension host also VS Code types. The script files outside them, such as `cli/build.mjs` and `scripts/test-suite.mjs`, belong to the root `tsconfig.json`, which no type check uses. That includes the script files of `extension/` and `cli/` outside their projects. Type-aware lint takes their Node types from the root `@types/node` package through `scripts/lint/node-types.d.ts`. `tsx`, Vite, and editors also read the root `tsconfig.json` for a file with no nearer one, so a new option there can change how a script runs or builds. Add a new script folder to its `include` list, and name a `.mjs` file that has a `.d.mts` file beside it in its `files` list.

Keep the extension's `@azure/msal-node` override directly under `@azure/identity`. npm 10.9.9 ignores it beneath an additional `@vscode/vsce` override. The extension also overrides `minimatch` under `@vscode/vsce`, because the range that `@vscode/vsce` declares holds no patched version. Remove this override when `npm audit` passes without it.

`esbuild` is native. Install dependencies on the operating system that runs the commands. A `node_modules` tree copied from another operating system will not run it.

Validate the Claude plugin and marketplace before changing their packaging:

```bash
claude plugin validate --strict ./plugins/arc-hooks
claude plugin validate --strict .
```

### Dependency updates

`.github/dependabot.yml` owns the update schedule, the groups, and the ignored versions. Dependabot opens the pull requests. The repository owner reviews and merges each one, and nothing merges an update automatically.

Before the merge:

- Read the release notes of each direct dependency in the pull request.
- Every job of the [GitHub tests workflow](../.github/workflows/tests.yml) must pass. Its `checks` job refuses a new dependency with a known vulnerability of high or critical severity, and an installed package without a valid registry signature.
- For an action, check that the new commit SHA belongs to the named version in the action's own repository.
- Dependabot sends no alert for an action that a workflow pins to a SHA. Search the [GitHub Advisory Database](https://github.com/advisories?query=ecosystem%3Aactions) for each action that the workflows use, and read the advisories that cover its version.
- For an action in `vsix-candidate.yml`, `perf-compare.yml` or `web-demo-site.yml`, run that workflow manually on the branch. For `perf-compare.yml`, set `repeat` to 1 and `idle_minutes` to 1, which gives the shortest run. A manual run skips the release job of `vsix-candidate.yml`, so the next release is the first run of an updated `actions/download-artifact`.

## Panel-mockup link

`.agents/skills/panel-mockup` and `.agents/skills/isolated-editor` link to the skills of the same names under `.claude/skills/`. The links let Codex find the same skills.

On Windows, enable links before checkout and create them with administrator rights or Developer Mode:

```powershell
git config core.symlinks true
```

Git writes a text file instead of the link when it cannot create links. Repair the link before using the skill.

## Worktree dependencies

Root checks need `node_modules`, `extension/node_modules`, and `cli/node_modules`.

Link each dependency tree to its installed counterpart in the main worktree, or run [Dependencies](#dependencies) here.

Installing through a dependency link changes the main worktree. A branch changing a `package.json` dependency or a lockfile needs its own installation. Remove its links first.

Remove a link without following it. Use a command that deletes only the link. Never delete recursively through a link, because that empties the dependencies of the main worktree. Count the files under the link target before and after the removal, and confirm that the link is gone before removing the worktree.

The owner's VS Code loads the main worktree. A check in the owner's window therefore needs the change landed and built there, and the owner performs it. When the owner's window loads another checkout, the owner confirms the loaded worktree and bundle first. An agent checks a worktree build in the [isolated editor](isolated-editor.md#isolated-extension-host), which loads the checkout it names.

Compare commits in equally configured checkouts, including build output and dependency links. Differences between a worktree and the main checkout alone do not establish a commit effect.

## Model pricing

Change model and provider pricing in `extension/src/pricing.ts`.

Pricing tests must use fixed quote times or controlled clocks. Review promotion guidance against its published source without making test results depend on today's date. Preserve promotion metadata and promotional rates after their review dates.

1. Read primary pricing and cache-policy sources before adding a model or provider route. Check effort-change retention for each exact model identity and provider route. For Claude Code, consult [Changing effort level](https://code.claude.com/docs/en/prompt-caching#changing-effort-level).
2. Define the exact model identity, base rates, request threshold, fallback context window, and explicit sourced cache policy once.
3. Check `effortChangeKeepsCache` independently of `cachePolicy`. General prompt-cache support does not establish retention after an effort change. Set `true` only when primary retention evidence covers the whole pricing row. Use an exact-identity `RegExp` when primary evidence covers only part of the pricing row. Leave the field absent when primary evidence does not establish retention.
4. Preserve detectable route exclusions, including the Claude Code version that Amazon Bedrock requires for effort-change retention. Undetectable routes retain the direct-model policy in this table. [Read the next-turn starting price](cost-figures.md#read-the-next-turn-starting-price) owns the report that overrides this table. Record conflicting primary evidence as a route-detection limitation. Missing route signals do not establish a direct route.
5. An absent retention policy returns false. A false result does not establish provider rejection.
6. Add explicit provider support beside that definition for every confirmed provider. Every Codex shorthand target requires an independent decision for direct OpenAI and Amazon Bedrock in `pricing.test.ts`. The guard reads the exported shorthand map and the independent support matrix. A supported route requires rates and cache policy. An unpriced route requires an exact, sourced reason beside the matrix. Removing production and expected support together must fail the guard.
7. Specify each provider's accepted prefixes, regional multiplier, effective dates, fallback window, and explicit sourced cache policy.
8. Reuse shared rates only when published provider rates establish equivalence. Set a provider rate override when they differ.
9. Before landing each Claude row, compare global and non-global category rates with the AWS `AmazonBedrockFoundationModels` price list. Compare the GovCloud regions separately, and add a model that the list names there to `GOVCLOUD_CLAUDE`. `pricing.test.ts` fails for a Claude model without a GovCloud decision. Record the price list publication date and regional coverage in the plan entry.
10. Keep service tiers specific to their provider. Price recorded cache tokens without inferring caching support or a lifetime.
11. Extend the independent exhaustive support matrix in `pricing.test.ts` before adding any model or provider route. Include rates, request bands, tiers, windows, accepted identities, cache policies, and effort-change retention. Require compact and reading names for each supported Bedrock model ID without a catalog.
12. Extend existing independent effort-change policy tests for exact identities, dated snapshots, context suffixes, broad-row exceptions, and detectable provider routes.
13. Require documented duration, recorded duration, unsupported caching, or sourced unknown duration. Never infer duration from token-field names.
14. Add symptom regressions to the existing pricing and consumer tests. Include saved usage and both request bands.
15. Bump the generation of the affected agent in `PROJECT_SPEND_PARSER_GENERATIONS` in `projectspend.ts` when model support changes saved request bands or derived usage facts. Bump both generations when the change affects both agents. Bump no generation when a saved value marks every affected record. Then make only those records stale at load, as `restoreSavedSpend` in `projectspendstate.ts` does.
16. Bump the affected agent's `METADATA_GENERATIONS` value in `derivedcache.ts` when model support changes saved session cost or context. Bump both generations when the change affects both agents. See [Cache ownership](session-history.md#cache-ownership) for the rules that require a new generation. Bump `DISPATCH_FACTS_VERSION` in `derivedcache.ts` when model support changes saved spend for a dispatched session.
17. Remove the new provider support temporarily and run the symptom regressions. Also remove its cache policy, price, and independent route expectation separately. Remove production and expected provider support together. Change a shorthand target to an unreviewed model. Remove the new effort-change retention policy and its independent expectation separately. Also widen each exact-identity retention pattern. Require each guard to fail, then restore from plain backups.
18. Update exact model coverage in [Supported pricing](cost-figures.md#supported-pricing). Update README provider summaries when provider coverage changes. A test in `pricing.test.ts` fails when a priced model ID is missing from that section.
19. Check personal billing consumers against the same request evidence and Arc build. Record independent pricing behavior until each consumer uses Arc billing.

For each direct OpenAI model, audit Standard, Fast/Priority, Flex, Batch, and Ultrafast against primary rate tables. Record independently expected category rates and supported request bands in `OPENAI_TIER_AUDIT` in `pricing.test.ts`. Mark unpublished combinations explicitly. Audit exact identities, snapshots, rate aliases, promotions, and provider routes. A new model without a tier decision fails the independent support matrix.

Keep applied settings separate from returned request evidence. An applied tier establishes a recorded selection, without proving delivered throughput or an invoice. Preserve unknown evidence. Normalize equivalent aliases only for the provider that defines them. Keep configured prices authoritative for their named mode.

Use model-specific multipliers only for uniform ratios. Declare restricted bands and exact category rates when published tables require them. A short-only tier needs request-size or retained-band evidence. Missing evidence leaves its price unavailable. Inspect recorded cache-duration counters before admitting another cache product. A speed change establishes no cache lifetime.

Check request, session, Project cost, next-turn, child, saved-cache, and export consumers. Keep pricing separate by raw model, provider, and normalized tier. Keep each child's own executor identities before adding descendants.

## Adding or advancing a model

Do the [Model pricing](#model-pricing) steps first. Then check each entry below.

Refresh the provider snapshots in `extension/scripts/demo-catalog/` with the [catalog check](demo-assets.md#updating-the-demo). The tests that read these snapshots see a new model only after this refresh. No test fails when a snapshot is stale. After the refresh, `pricing.test.ts` fails when a listed model that is not hidden has no price.

- **Codex shorthand.** When a model replaces a shorthand target, update `codexModelShorthands` in `extension/src/launchpolicy.ts`. `launchpolicy.test.ts` fails when the Codex snapshot hides a target or does not list it. It also fails when a family shorthand such as `sol` is not on the highest listed version that has an Amazon Bedrock price. A newer version without that price does not move the shorthand. Update the expected targets in `cli/test/run.test.ts` too. No test asks for a new shorthand, such as one for a new family.
- **Claude `haiku` pin.** For a new Haiku model, update the ID in `standaloneModel` in `launchpolicy.ts`. `launchpolicy.test.ts` fails when the ID differs from the `haiku` entry of the Claude snapshot. Update the expected ID in `cli/test/run.test.ts` too.
- **Claude auto mode.** For a new Claude model or family, check `claudeAutoMode` in `launchpolicy.ts`. `launchpolicy.test.ts` fails when it disagrees with `supportsAutoMode` of a listed model.
- **Effort name.** Add a new name to `parseRun` in `cli/src/run.ts` and to the `--effort` help in `cli/src/commands.ts`. `cli/test/run.test.ts` fails when a snapshot offers a name that `arc run` refuses or its help omits. A model with existing names needs no change. [Session writes](cli-reference.md#session-writes) describes how `arc run codex` checks the efforts of one model.
- **Model family, ID shape, or Bedrock prefix.** Update `friendlyModel`, `gptModelName`, and `BEDROCK_MODEL_PREFIX` in `extension/src/domain/model-identity.ts`. Also check `BEDROCK_PREFIX` there, which matches only `anthropic.` IDs. The support matrix in `pricing.test.ts` fails when a Claude model or a supported Bedrock ID has no reading name. It tries `us.anthropic.` for Claude. For OpenAI it tries `openai.`, both bare and after `global.` or a two-letter prefix. No test covers another new prefix. `turnformat.test.ts` checks the reading names of some direct OpenAI IDs, but no test fails for a new direct ID that has no Bedrock support. [Turn cards](turn-cards.md#card-sources) and [Data sources](data-sources.md#source-catalog) describe the names.
- **Bedrock region label.** When Codex publishes a new region suffix that Arc must shorten, update `codexModelLabel` in `extension/src/codexwire.ts`. No test fails for a new suffix.

Fixed sample data, such as test fixtures and the `--model` examples in command help, needs no change. The demo's sample sessions are an exception: review them as [Updating the demo](demo-assets.md#updating-the-demo) describes.

## Environment overrides

Empty vendor homes count as unset.

| Variable | Moves | Default |
| --- | --- | --- |
| `ARC_HOME` | The Arc store home. Snapshots sit below it, and the cache sits beside them | `~/.arc` |
| `ARC_PROJECTS_ROOT` | Where Arc reads Claude Code transcripts | `~/.claude/projects` |
| `ARC_CODEX_ROOT` | Where Arc reads Codex rollouts | `~/.codex/sessions` |
| `ARC_IGNORE_ROOTS` | The paths a turn writes for itself, which no diff shows. Entries are separated like `PATH` entries. An empty value disables the rule | the temporary directory, Claude Code home, Codex home, and Arc home |
| `CLAUDE_CONFIG_DIR` | The Claude Code home. Arc reads transcripts from `projects` below it and ignores agent-owned files below it | `~/.claude` |
| `CODEX_HOME` | The Codex home. Arc reads rollouts from `sessions` below it and ignores agent-owned files below it | `~/.codex` |

`ARC_PROJECTS_ROOT`, `ARC_CODEX_ROOT`, and `ARC_IGNORE_ROOTS` override their related vendor homes. The extension reads these values from the editor process environment.

## Live panel development

Start the extension build watcher and the local Vite server from the repository root:

```bash
npm --prefix extension run dev
```

This workflow runs in the owner's own VS Code window. An agent uses the [isolated editor](isolated-editor.md#isolated-extension-host) instead.

Wait for the ready message, then open this checkout in VS Code. Press F5 and select `Run Arc Extension`. Open Arc in the new Extension Development Host. Document replacement restores the selected session, unsent prompt, and scroll position after initial layout. `extension/src/paneldevelopment.ts` owns updates and recovery. `extension/src/webview/bootstrap.ts` owns browser-lifetime cleanup.

The launch passes the checkout as a positional folder argument on Windows. Do not use `${workspaceFolder}` with `--folder-uri`, because VS Code keeps the Windows path instead of creating a file URI. If F5 reuses a development host without a folder, stop debugging and close that host before starting again.

The server binds strictly to `127.0.0.1:5173`. Stop a conflicting process before retrying. Fix syntax errors and save to recover. Check reconnects with a reopened panel and a restored tab.

Development command selection follows the [bundled tools contract](installation.md#bundled-tools). Reload the Extension Development Host after extension-host source saves. Watch-mode CLI commands run the rebuilt bundle on their next invocation. `extension/esbuild.mjs` owns both watchers.

Panel rebuilds run in sequence. Closing the build waits for an active rebuild and closes its replacement context before returning.

This workflow supports a local Windows Extension Development Host. Remote extension hosts and port-forwarded development servers are unsupported. The webview loads its loopback address on the local VS Code machine, while a remote command binds on the remote machine.

Restore the production panel after development:

```bash
npm --prefix extension run build
```

## Configuration watches

`extension/src/configwatch.ts` owns folder watches. `extension/src/extension.ts` connects them to defaults invalidation and watches agent user homes. Windows and macOS match directory-event names without case. Linux preserves case. Keep patterns non-recursive. VS Code treats `/` or `**` as recursive.

On macOS, VS Code silently skips non-recursive watches under `/Volumes/`. A second-volume working directory outside every workspace folder receives no configuration invalidation. The editor's configuration events invalidate defaults only when Arc's executable path settings change.
