# Testing

## Verification

### Checks and lanes

Root installation registers `.githooks/pre-commit` only at the Git repository root. The hook skips partly staged files and symbolic links. Check those files separately. Required tools come from this checkout or the main worktree. Missing tools stop the commit. So does an Oxfmt, Oxlint, or `tsrs` whose version differs from the root `package.json` of this checkout. A staged JavaScript or TypeScript file that lint reads under `cli/` or `extension/` also needs the [dependencies of that package](development.md#worktree-dependencies) in this checkout. A `*.config.ts` file outside `src` does not. A staged script file that lint reads needs the root dependencies in this checkout. The sources under `extension/src` and `cli/src` and the TypeScript files of `cli/test` do not.

Run formatting and lint checks from the repository root:

```bash
npm run format:check
npm run lint
```

Apply Oxlint fixes with:

```bash
npm run lint:fix
```

Keep Stylelint property and value checks enabled. `.stylelintrc.cjs` owns selector, clipping, and build-placeholder exceptions. Host VS Code custom properties require no local definitions.

Use `.oxfmtrc.mjs` and `.oxlintrc.jsonc` for scan scope. Both tools disable nested configurations. Type-aware lint covers every package project. Arc's own lint rules live in `scripts/lint/arc-plugin.mjs`. Add a rule there and turn it on in `.oxlintrc.jsonc`. Oxlint JavaScript plugins are in alpha and cannot read types. The lint lane, `npm run lint:js`, and the commit hook start Oxlint through `scripts/oxlint.mjs`. Store run evidence under the owning plan's `runs/` directory, or `.claude/plans/runs/` without a plan.

Follow [Fast iteration](development.md#fast-iteration) to choose where to run checks. The following command runs the full suite locally.

```bash
npm run test:all
```

`package.json` names the commands. `scripts/test-default.mjs`, `scripts/test-unit.mjs`, and `scripts/test-integration.mjs` own lane composition and order. Follow [Handoff checks](#handoff-checks) before handoff or landing.

`scripts/test-suite.mjs` writes category states, exit statuses, failed test identities, original logs, and execution identities to a report directory. `ARC_TEST_REPORT_DIR` selects that directory. Otherwise, each invocation creates a directory under `~/.arc/test-results/`. Reports bind the source commit, tracked contents, checkout, command, platform, dependency installations, and relevant configuration. If tracked files change during the run, the report cannot authorize landing. A blocked or canceled category leaves the run incomplete. The Vitest reporter retains assertion, module, nested suite, and unhandled errors. Exception acceptance requires this complete diagnostic format.

For topic delivery, follow the landing preflight. When a gate requires local acceptance, use the following command. Put its report directory outside the checkout.

```bash
node scripts/verify-landing.mjs --base <full-integration-base-SHA> --report-dir <external-directory> --policy <external-policy.json>
```

The command collects once and retains `suite.json` separately from `acceptance.json`. Collection requires an empty directory. The collection receipt retains the original report digest. Existing reports require that digest and the expected category commands before acceptance. Reports from dirty tracked files cannot authorize landing. Changed candidate content, integration base, reports, logs, dependencies, or configuration invalidate acceptance. The caller must supply the current integration base. The shared landing preflight checks that base against the target before delivery.

A passing complete suite requires no policy file. Remaining failures require an external policy with `authority` set to `owner-authorized-unrelated-failures`. The policy binds exact `candidate`, `base`, and `reportHash` values. It names passed `affectedChecks` and a `dispositions` entry for every failure ID. Each disposition names `failure`, `classification`, `explanation`, `reviewedBy`, and hashed `evidence` with an absolute `path` and `sha256`. An affected check names a category ID or a `{category, file, name}` test identity. Every assertion matching a named test must pass in that category's retained Vitest results.

`base-existing` evidence is a comparison report from the clean integration base with matching dependencies, configuration, and failure details. `unrelated-infrastructure` evidence names the candidate, base, report hash, failure ID, concrete `cause`, affected-check `independence`, and hashed `artifacts`. Reviewers must check these dispositions before delivery. A different filename or exit code alone establishes no independence. Static comparisons require matching normalized diagnostics. Unknown, omitted, related, uncertain, or cancelled failures refuse acceptance. Every selected category requires a terminal result. For a blocked category or a command without concrete diagnostics, include evidence of an infrastructure failure. Every affected check must pass.

A permitted unrelated failure leaves the suite status nonzero while the acceptance command returns zero. Use this acceptance command as the unchanged shared `run-gate.py` verification command. For rebased delivery, pass the enclosing `run-gate.py` invocation through `carry-review.sh --verify`. This writes the candidate receipt that landing preflight requires.

Every Vitest lane runs `extension/test/strict-assert.ts`, which makes `equal` and `deepEqual` of `node:assert` strict.

For extension-only checks, run:

```bash
npm --prefix extension run test:node
node extension/test.mjs full
```

Named-file commands retain tagged and untagged cases unless the caller supplies a tag filter.

Root tests that start real processes carry the Vitest tag `subprocess`. The root tag supplies a 120 second test budget. Tagged hooks retain their own budget. A whole file uses `// @module-tag subprocess`. Other files tag individual tests or suites with `{ tags: ['subprocess'] }`. The `tsrs` helper process of the [source parser](development.md#dependencies) does not make a test a `subprocess` test. `scripts/test-subprocess.mjs` owns runner isolation and concurrency.

Update `scripts/test-admission.json` when adding expensive cases or expanding a matrix. It names failure boundaries, case budgets, and repetition identities. `scripts/test-lanes.test.js` checks admission and lane coverage. Keep corruption, installation, extraction, process identity, platform, accessibility, and browser interaction coverage. Put input variations in direct tests when they reach the same failure.

Independent CI checks continue when their setup permits execution. Browser setup failures block browser categories. Jobs retain failed status, publish summaries, and upload available reports. Packaging requires successful checks.

The tests workflow splits `npm run test:integration` over two `node` jobs through `ARC_TEST_SHARD`, and the first job also runs the unit and smoke lanes. A job fails when one of its split lanes runs no test. Without the variable, the command runs every lane whole.

### Browser selection

Every Vitest configuration sets at most four workers. The test runners also lower a larger `--maxWorkers` argument or `VITEST_MAX_WORKERS` value to four, and print that they did. A smaller value lowers a lane. A direct Vitest run applies `VITEST_MAX_WORKERS` over its configuration without that cap. A machine-wide lock serializes browser lanes. Sixteen shared slots bound browser launches, including direct Vitest, IDE, and screenshot runs. Compare queue wait separately from execution time.

Check browser readiness and run the browser lane:

```bash
npm exec -- vitest run scripts/extension-test-runner.test.js
npm --prefix extension run test:browser
```

The launcher tries bundled Chromium, Edge, then Chrome. Each launch attempt times out after ten seconds, within the panel-mockup scale test's sixty-second deadline. On Windows, unmitigated Edge and Chrome launches record failed sign-ins. A lane reaches a ten-failure lockout threshold. Bundled Chromium omits that browser layer. Fallback launches disable the responsible feature. Preserve the combined `--disable-features` list in `extension/test/browserchannels.mjs`. Chromium keeps only the last switch, so replacing Playwright's list drops its settings. That file links the browser defect reports.

`extension/test/browserchannels.mjs` and `extension/test/browserlock.mjs` own slot and lane-wait notices. If no supported browser launches, browser mode and full mode fail. Node mode remains available for iteration without a browser. Direct Vitest runs bypass this check and skip individual tests when no browser launches.

### VSIX candidate

Build and check a candidate VSIX from the repository root:

```bash
npm --prefix extension run build
npm --prefix extension run package
node extension/scripts/check-vsix.mjs
```

`extension/scripts/check-vsix.mjs` owns package checks. For manual installation, use **Extensions: Install from VSIX** with `extension/arc.vsix`. The `VSIX candidate` workflow retains a versioned VSIX and SHA-256 checksum as temporary artifacts. Manual runs never publish, including runs on tags. [Release](installation.md#release) owns tag publication.

The standalone tagged-release downloader needs no Node or source checkout:

```bash
bash scripts/install-release.sh 0.1.0 code
```

Tag `v<version>` must contain `glin.arc-<version>.vsix` and `glin.arc-<version>.vsix.sha256`. Publish this installation path only when those assets exist.

### Test timing

The default, unit, integration, subprocess, and extension launchers print `Test timings: <path>` when each observed command ends. Isolated editor runs and panel startup measurements also report their timing file. Existing test commands retain their stage order and exit behavior.

`ARC_TEST_OBSERVATIONS_DIR` selects the artifact directory. Otherwise, artifacts use `arc-test-observations` under `ARC_TEST_MACHINE_TEMP` or the platform temporary directory. Nested commands inherit the selected artifact directory. Each request writes one JSONL file with its PID and run identity. Browser launches and temporary-directory setup write nested files without separate completion notices.

Use `runId` and `parentRunId` to relate timing files. `extension/test/observations.mjs` owns the event schema and captured environment identities. Missing identities remain null. Browser registry metadata does not identify a fallback executable. Use the launch event's selected channel and available version.

Queue, observed build, child lifetime, and cleanup intervals use monotonic clocks. Vitest execution includes collection, internal builds, and teardown. Delegated stage walls include nested waiting and startup. `wholeCommandWallMs` covers one request. Never sum or subtract overlapping durations to infer pure execution. Unobserved boundaries remain unavailable.

Holder notices include their observation timestamp and duration since that holder was first observed. Earlier notices remain historical when the holder changes. Holder payload timestamps do not establish total holder duration. Lane lock notices report the number of runs ahead in the queue as the queue position. Browser slot queue order and position remain unavailable. Release events report lock or slot removal, without confirming descendant termination. Cleanup errors retain their observed result.

Lane locks use `os.tmpdir()`. Browser slots use `ARC_TEST_MACHINE_TEMP` or `os.tmpdir()`. Vitest redirects `TEMP`, `TMP`, and `TMPDIR` for each run and preserves the machine temporary directory. A nested lane lock inside a run directory excludes only callers using that directory. Timing files retain absent and empty environment values on Windows, macOS, and Linux.

Each file permits 1024 events and one MiB, including reserved terminal space. Oversized events and recording failures produce an explicit incomplete or unavailable report. Commands longer than 4096 bytes omit their text and mark recording incomplete. Recording failure preserves the test result. A writer that exits before settlement records an incomplete result when its exit handler runs. A killed writer supplies no terminal proof. Missing stages, failed cleanup, and unobserved descendants remain limits on interpretation.

## Build and host constraints

- Return from extension registration before walking or comparing the snapshot store. Run cleanup later.

- Keep build imports loadable under plain Node. Packaging tests spawn `node esbuild.mjs` directly. Load `panelbundle.ts` through scoped `tsx/cjs/api`. A global TypeScript loader risks an ESM cycle on Node 22.
- `extension/test.mjs` selects browser files. `extension/test/browser.ts` owns contexts and browser reuse. Browser recovery does not retry a failed page operation. The fixture clock advances normally, so cache bands still expire. Use browser-local calendar dates when checking day groups.
- Browser lanes share `arc-browser-tests.lock` in the system temporary directory. The runner takes the lock before looking for a browser. Do not bypass it to compare execution times. Stale-lock takeover has a rare three-way race. Publishing the lock with a hard link prevents other processes from reading a partial lock file. The exclusive-create fallback can expose a partial file. Waiting lanes take the lock in arrival order. `extension/test/browserlock.mjs` owns the arrival queue, heartbeat, monotonic stale-age checks, retirement, restoration, and the wait deadline.
- Include `extension/test/temp-run.ts` as global setup in every Vitest configuration. `temproot.test.ts` checks this requirement. The setup also points `ARC_HOME` at a new `arc-home` directory inside the run directory, so no test reads the developer's own Arc store. A test that needs Arc data sets its own `ARC_HOME`. The run directory sits under the real path of the machine temporary directory, because macOS reaches that directory through a link and the workspace cache store refuses a linked folder or file. Run-local temporary files are removed at teardown. Machine coordination uses `ARC_TEST_MACHINE_TEMP`. Interrupted runs remain under `arc-test-runs` until a later run finds their owner exited.

## Timeline checks

Run the read-only Claude timeline sweep when a state needs checking:

```bash
npm --prefix extension run check:timeline -- --since 7d
```

The project defaults to the folder where the caller ran npm. Pass `--project <folder>` to select another project. Pass `--now <ISO-time>` to replay timestamped records at that time. Historical file write times remain unavailable. Violations exit with status 1. Invalid arguments or command failures exit with status 2.

## Handoff checks

In a shared checkout, another session's unformatted edits can fail a whole-repository format check. Format and check only your files. When running the full suite locally, run its remaining steps individually.

```bash
npx oxfmt --config .oxfmtrc.mjs extension/src/panelhost.ts extension/src/panel.webview.test.ts
npx oxfmt --config .oxfmtrc.mjs --check extension/src/panelhost.ts extension/src/panel.webview.test.ts
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run test:browser
```

Run the full suite on the final candidate after any rebase or merge. A full CI pass requires every tests workflow job to succeed on that exact commit. Failed or incomplete CI leaves the full-suite check without a pass. The landing preflight uses its own receipt, which the tests workflow never produces.

Record the checkout path, command, and exit status for local runs. After landing, run `npm run format:check` and `npm run lint` in the main checkout.

## Platform tests

A test that Windows, macOS, or Linux never runs carries the `platform` tag. The lint rule `arc/platform-tag` requires it where a `process.platform` or `os.platform()` condition skips the test through `skipIf`, `runIf`, the `skip` option, code around the registration, or a first statement that returns. It does not see every form of platform condition, such as a list of shells that other code computes for each system. The weekly run of the platform-full workflow covers those.

`npm run test:platform` builds the CLI and runs the tagged tests of the three packages. The run fails when a package runs none of them. The `platform` job of the [GitHub tests workflow](../.github/workflows/tests.yml) runs it on Windows and macOS. A tag push skips the job.

The [platform-full workflow](../.github/workflows/platform-full.yml) runs the unit and integration lanes on Windows and macOS each week and on demand. It finds a failure in a test that carries no tag. No other run waits for it.

## Test command implementation

The runner starts independent categories even if an earlier category fails. It runs the CLI smoke tests only after the CLI build succeeds. Cancellation stops further launches and terminates the active child tree. Nested Vitest owners escalate after one second and retain their resources until child closure. On macOS and Linux, the collector escalates its own process group after five seconds. Windows terminates the owned tree with taskkill. The runner exits nonzero if a test fails or the run is incomplete.

`scripts/test-suite.mjs` owns category selection and report collection. `scripts/test-lanes.mjs` runs serial children. `scripts/verify-landing.mjs` checks report identity and failure dispositions. `scripts/test-reporter.mjs` retains Vitest assertion, suite, run, closure, and process-timeout errors. `scripts/test-subprocess.mjs` owns subprocess admission arguments.

The reporter writes final diagnostics when its process exits. It observes Vitest's cached close promise and retains closure errors from Vitest's logger. A timeout or unsettled closure prevents complete diagnostics from authorizing landing. Unix child cancellation retires the owned process group at leader exit. Collection settles after output pipes close.

## Portable review

Use [the cohort guide](../evals/agent-review/cohorts/README.md) for portable review qualification and preparation. `evals/agent-review/run.mjs` captures current instructions into external workspaces. Windows live runs check native read access and write denial before paid launch. Local workspaces do not certify semantic leakage or host access isolation. Continuations require matching retained claims and terminal receipts. Fatal stops need matching completion evidence before another launch. Historical corpus tools use separate cached Git objects and frozen instructions.
