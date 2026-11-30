# Installation and packaging

## Source setup

The VSIX prepares private commands automatically. Source setup leaves PATH configuration unchanged:

```bash
node extension/dist/setup.cjs --commands
node extension/dist/setup.cjs --snapshots
```

All source routes preserve personal skills and global hooks by default. `--hooks` selects global hook installation. `--no-hooks` skips Claude plugin checks, setup and legacy cleanup. It conflicts with `--hooks` and `--marketplace-url` in either argument order. Installed local builds use frozen plugin bytes. Rebuild and reinstall to select changed files. `install.sh` owns source selectors. `--marketplace-url` selects global hook installation from a hosted HTTPS catalog independently of the extension revision. Skill selection uses the matching built CLI. [Skill installation](arc-sessions.md#install-the-parts-you-need) owns its selectors and destinations.

Install a local commit from an Arc Git checkout while preserving hooks and skills:

```bash
bash install.sh --commit REV --no-hooks --no-skills code
```

When the installer reports component outcomes, it uses readable text by default. `--json` renders those outcomes as the final structured output line. Help and early argument or prerequisite refusals omit that result. Hook-only preflight failures preserve admitted editor and skill work. Exit 0 means selected work succeeded or preserved an exact stable external skill. Exit 2 means global argument or prerequisite refusal before installation. Exit 1 means incomplete requested work. Press Ctrl+C at the editor menu to cancel installation. Delivered HUP, INT, and TERM preserve statuses 129, 130, and 143. The shell records cancellation and awaits its unreaped skill child before deleting temporary source. No platform/runtime forwarding branch has native graceful-delivery acceptance, so handlers wait without forwarding. Automated disposable-home checks do not establish authenticated native skill discovery.

## Snapshot installation

The source installer runs bundled snapshot setup after editor installation when you pass `--hooks`. **Arc: Set up Claude hooks** and `setup.cjs --snapshots` also install global hooks for sessions started outside Arc. [Bundled tools](#bundled-tools) describes storage, ownership checks, and runtime requirements. Setup preserves disabled plugins. It never registers a checkout or temporary source copy as a marketplace. [Hook requirements](native-skills.md#snapshot-hook-requirements) covers hooks loaded automatically for Arc sessions.

Hosted catalogs require Claude Code 2.1.224 or later. Claude owns archive downloads and its installed plugin cache. `install.sh` checks marketplace ownership before it builds. `scripts/install-claude-hooks.sh` owns hosted registration and checks ownership again before it changes plugins. The first check does not replace the second. `plugins/arc-hooks/hooks/hooks.json` defines hook commands through `${CLAUDE_PLUGIN_ROOT}`.

Plugin failure preserves legacy hooks and leaves a successful editor installation usable, with a nonzero installer result. After plugin success, local installation removes direct Arc entries naming that checkout's legacy hook paths. Installation from temporary source does not infer legacy paths. `scripts/register-hooks.js` owns migration. It leaves unrelated, uncertain, malformed, or symlinked settings unchanged. The installer does not install a Codex plugin.

On Windows, a Codex CLI session on the shared background server keeps its loaded hook definitions after the hook file changes. Reopening the CLI on that session does not reload them. Exit the affected CLI and resume with `codex resume --no-daemon <session-id>`, or restart the background server after other sessions stop.

## Isolated installer tests

Use `scripts/test-installer.mjs` to test source installation without writing to daily editor, agent, or Arc directories. Pass the installed editor directory explicitly. The driver creates a fresh sandbox under the physical temporary directory and prints its absolute path.

```bash
node scripts/test-installer.mjs install --source local --checkout /absolute/arc --editor /absolute/editor-install
node scripts/test-installer.mjs install --source remote --repo glin/arc --ref PUBLISHED_SHA --editor /absolute/editor-install
node scripts/test-installer.mjs sequence --first local --checkout /absolute/arc --repo glin/arc --ref PUBLISHED_SHA --editor /absolute/editor-install
node scripts/test-installer.mjs sequence --first remote --checkout /absolute/arc --repo glin/arc --ref PUBLISHED_SHA --editor /absolute/editor-install
```

Install and sequence rehearsals explicitly request global hooks. Pass `--no-hooks` to rehearse skipped setup and personal-state preservation. A sequence installs its first source, the other source, then the first again in one sandbox. Separate install commands create separate sandboxes. Remote refs must exist on GitHub. Substituted downloads establish simulated source switching only. Review `installer-run.json` and private `evidence` logs for source, network, archive, build, and plugin failures. Bootstrap digest and downloaded revision remain separate.

Installed checks stage tracked working source without Git metadata, dependencies, or private agent folders. Repeat `--include RELATIVE_FILE` for untracked source. Builds retain source identity separately from the extension version. Installed checks require one Arc identity and matching bundled and managed-plugin digests.

`scripts/test-installer.mjs` owns sandbox layout, preflight checks, and evidence fields. Executable discovery keeps the caller's search path.

Test an independently hosted catalog in its own sandbox:

```bash
node scripts/test-installer.mjs install --source local --checkout /absolute/arc --marketplace-url HTTPS_CATALOG --editor /absolute/editor-install
```

A successful bundled-plugin test does not establish hosted catalog availability.

For live checkout hooks, prepare a fresh Claude home and run the printed scoped launcher:

```bash
node scripts/test-installer.mjs checkout-plugin --checkout /absolute/arc
```

The printed launcher enters the private workspace and loads live checkout hooks through `--plugin-dir`. Later sessions load later edits. The checkout stays outside cleanup ownership. Home and agent state stay inside the sandbox. Windows resolves executables through Git Bash before restoring that environment. The driver refuses installed `arc-hooks@arc` in its home. No editor installation is required. Never combine installed and `--plugin-dir` hooks in one session.

Check registration and selected bytes, then remove a stopped run:

```bash
node scripts/test-installer.mjs check-plugin --run-root /absolute/owned-run
node scripts/test-installer.mjs cleanup --run-root /absolute/owned-run
```

Cleanup refuses unknown manifests, running or unsettled children, changed root identity, and unfamiliar or external links. Checkout launches require process creation identities and terminal receipts even for executables or plugins outside the sandbox. Interrupted launchers or surviving observed descendants remain unsettled. Cleanup unlinks admitted aliases before targets. Keep failed runs until their evidence is reviewed.

Filesystem isolation does not isolate Keychain, credential-manager, keyring, or editor secret storage. Perform authenticated acceptance in a disposable operating-system account or virtual machine with separate credentials. An alternative credential boundary requires explicit approval and an inventory of external state and cleanup. Do not sign in from a disposable home until that boundary is settled. The driver makes no model calls and reports registration evidence only.

Native acceptance requires real Claude on Windows, macOS, and Linux. Run both sequences with two payloads whose plugin versions remain `0.1.0`. Check reported paths and selected file digests after every step. In a fresh scratch repository, exercise PreToolUse with an existing file and Stop after an edit. Check original baseline bytes, the manifest, and the trigger for installed local, installed downloaded, and checkout-plugin sessions. Registration alone does not establish snapshot capture.

## Hook setup reports a checkout marketplace

If hook setup reports an existing checkout marketplace, Arc leaves that registration unchanged. The message names the checkout, expected managed source, and Claude home. To update only the extension, omit `--hooks`. This leaves the existing hooks unchanged and does not check their compatibility. To replace the checkout registration, follow the recovery steps below. Matching managed payloads are the supported source-switching path.

Rehearse the same-path upgrade in disposable state before changing a daily installation:

```bash
node scripts/test-installer.mjs legacy-upgrade --baseline 048538a873d1c5edfa096aa5d759f6135e12c128 --checkout /absolute/arc --editor /absolute/editor-install
node scripts/test-installer.mjs legacy-upgrade --baseline 048538a873d1c5edfa096aa5d759f6135e12c128 --checkout /absolute/arc --editor /absolute/editor-install --via-link
```

The rehearsal registers baseline hooks through Claude and overlays candidate files at the same path. It checks legacy refusal, `--no-hooks`, enabled and disabled restoration, migration, and exact-path cleanup. It simulates interruption after declaration removal. Physical-path hooks must disappear. Unrelated and alias-string hooks must survive. `--via-link` uses a Windows junction or Unix directory symlink within its sandbox. Rehearse natively on each target platform.

For a daily migration, first obtain explicit authorization for that machine. Stop every affected Claude session. List the current marketplaces and plugins:

```bash
claude plugin marketplace list --json
claude plugin list --json
```

Record the original source, plugin version, user scope, enabled state, selected path, and selected file digests. Stop if any `arc` plugin has project, local, managed, duplicate, policy-controlled, or unfamiliar ownership. Back up the complete selected Claude configuration, affected marketplace cache, plugin registration, and plugin data into a private location. Preserve Arc snapshots and direct legacy hook settings. Rehearse byte-for-byte restoration with that platform's disposable fixture before removing anything.

After ownership, backup, and restoration checks succeed, remove only the known user plugin and declaration:

```bash
claude plugin uninstall arc-hooks@arc --scope user --keep-data --json
claude plugin marketplace remove arc --scope user --json
bash install.sh --local --hooks
```

If the plugin was disabled, preserve that choice. Complete managed installation under explicit migration authority, then disable `arc-hooks@arc` at user scope before restarting sessions. Check selected bytes, scope, and enabled state after installation. A failed migration requires restoring the private backup of the original owned configuration before daily sessions restart. Preserve the backup until a fresh Claude session passes functional acceptance. Subsequent local and downloaded builds reuse the same managed root.

## Bundled tools

Build CLI, source setup, extension, and tools from one source state. `extension/scripts/bundled-tools.mjs` packages canonical payloads and hashes. Session-skill copies must agree, include every reference, and exclude unrelated plugin components. Tool files and canonical skill inputs enter build identity. Content identity distinguishes repeated version strings. Digests establish consistency, not publisher authentication.

`extension/src/bundledtools.ts` owns immutable releases and command selection. It refuses redirected software roots and requires current-user ownership on Unix. Unfamiliar files remain untouched. Standalone commands use `tools/active.json` and an absolute external Node runtime, independently of caller `ARC_HOME`. Private editor preparation leaves that shared selection unchanged. Complete development builds use immutable private releases. Watch builds lack validated identity and use development commands with manual native skill discovery.

Editor windows delete unused releases. Each window stamps its release in `tools/used/<contentId>` when it prepares commands and every 10 minutes after that. Command setup and snapshot setup also stamp the release they publish. After the first pass, a collection pass continues only when the list from the last completed pass is missing or unreadable, a release exists that the list omits, a release awaits its second pass, or a temporary folder remains. A pass keeps every selected release at any age: the `tools/active.json` selection, both targets of an interrupted command setup, and each Claude registration's release and rollback target. It also keeps the two most recently stamped releases and every release stamped in the last 7 days. A release without a stamp uses its folder time. A window deletes another release only after two of its own passes, at least 15 minutes apart, saw the same stamp. The first pass stamps every existing release and deletes nothing. A release with unfamiliar files or a mismatched identity stays. On Windows, an open file inside a release defers its deletion to a later pass. A terminal or detached run whose release was deleted loses `arc` until a new terminal or run starts. A standalone command whose selected release disappeared rereads `tools/active.json` once. Plugin copies under `tools/claude` stay.

Retry interrupted command setup explicitly. It refuses unfamiliar launcher bytes and restores the prior selection after settled failure when storage permits. Configuration writes refuse redirected ancestors. Incomplete native selection requires user scope, the owned marketplace, the requested path, and matching bytes. Snapshot setup refuses project executables shadowing external Node on PATH.

Each canonical Claude home selects its own immutable plugin under `tools/claude/<configuration-id>/marketplace`. Setup checks native path and bytes before completion. Settled failed updates restore the prior owned catalog and retain incomplete-operation evidence. Plugin setup leaves standalone CLI selection unchanged. Retained files do not establish behavior in running Claude sessions.

`toolownership.ts` acquires the software lock before the Claude home lock. Plugin setup holds both through native mutations and completion. Wrapped errors retain both locks when descendant settlement remains uncertain. CLI-only setup acquires only software ownership. Release collection takes the software lock only when it is free, and setup waits while a collection pass holds it. Collection and the processes that wait for it remove a collection lock whose process no longer exists. A marker file named for that lock's owner admits one removal at a time, so a window that follows another removal keeps the newer lock. No timeout transfers a lock. These locks coordinate Arc writers and do not exclude unrelated filesystem editors.

Hook setup freezes project, configuration home, and environment for each consented operation. Global hook setup runs only through an explicit request. Explicit setup checks owned scope, path, and bytes before enabled-state exits. Remote hosts refuse Claude hook setup. Trusted admission fixes the host software root and workspace identity. `extension/src/claudeplugin.ts` owns offers and consent. `extension/src/toolpath.ts` owns terminal preparation and recovery.

Preparation must settle before another attempt acquires ownership. Private preparation reads matching published releases without software write ownership. Publication waits without blocking activation. Contention ends after thirty seconds without taking over retained locks. New terminals receive PATH and editor runtime without `ARC_WINDOW`. Child selection supplies the current window separately. Defaults reads wait for preparation without blocking activation. Completed preparation invalidates cached defaults in `extension.ts`. An obsolete or disposed defaults request stops before Arc creates a child. Admission or preparation failures require resolution and window reload.

For a Windows launcher path of 260 characters or more, `toolpath.ts` asks the packaged bridge for an existing short path. It checks that the directory still has the same physical identity and canonical path. The short path must identify that same directory before Arc adds it to terminal PATH or the child's environment. Ownership, release metadata, and locks retain canonical paths. If the bridge finds no usable short path, Arc refuses to prepare the command. This keeps PowerShell from prepending a long launcher path to the command arguments.

## Build identity and packaging

`extension/esbuild.mjs` owns build inputs and output. `extension/scripts/package.mjs` preserves executable POSIX launcher permissions in VSIX archives built on Windows.

Package the same panel script used by browser fixtures, with inline script and stylesheet. Installed exports read the viewer assets under `dist` without source or esbuild. Their inputs and digests participate in build identity. [Live panel development](development.md#live-panel-development) owns the separate Vite path.

`scripts/source-identity.mjs` supplies one snapshot to the host, CLI, tools, and `extension/dist/build-identity.json`. A physical source root needs its own Git metadata. Enclosing repositories supply no identity.

For archives, set `ARC_SOURCE_COMMIT` to forty hexadecimal characters. Dirty state remains unknown unless `ARC_SOURCE_DIRTY` supplies `true` or `false` for known staged source. Checkouts reject conflicting overrides. Invalid overrides fail the build. Local installation clears inherited overrides. Downloads use the resolved revision and clear inherited dirty state. Without Git or archive identity, commit and dirty state remain null.

Watch startup removes the identity file. Startup accepts identity only when the bundle digest matches. Missing or mismatched identity remains unavailable. [Startup measurement](performance.md#startup-measurement) owns frozen inputs, seeded state, and launch identity.

## Release

Set versions through `scripts/release-version.js`. `extension/package.json` owns the version. `scripts/release-version.test.js` checks agreement with the CLI, lockfiles, and Claude plugin manifest.

1. Before the first release, keep `CHANGELOG.md` at `## 0.1.0 (Unreleased)` with `Initial release.`. After the first release, add user-visible changes under `## Unreleased`.
2. Run the release command below. Use a greater version unless its current heading marks that version `(Unreleased)`. The changelog must have an unreleased section.
3. Run the two commands the script prints. They commit `chore(release): X.Y.Z` and tag `vX.Y.Z`.
4. Push the commit, then push the tag.

```bash
npm run release -- X.Y.Z
```

Generate hosted plugin candidate artifacts locally:

```bash
node scripts/package-claude-plugin.js release
```

Candidate generation does not publish assets or establish real Claude cache acceptance. `scripts/package-claude-plugin.js` owns archive and catalog contents.

Only a tag push publishes a release. `.github/workflows/vsix-candidate.yml` owns artifacts and publication. The tag must match the `extension/package.json` version. Release notes come from that version's changelog section.

## Installer implementation

Use [Isolated installer tests](#isolated-installer-tests) for source staging, receipts, sandbox cleanup, and native acceptance.

`install.sh` owns source selection and installation order. Downloaded and committed source, their dependencies, and the VSIX occupy an owned temporary directory. `--commit REV` exports the selected local Git revision and excludes uncommitted files. It reads the Git checkout that holds `install.sh`, or the current folder when `install.sh` sits outside a checkout. It accepts `--local` and refuses `--remote`, `--repo`, and `--ref`. Every source route installs dependencies. Snapshot setup runs from the caller's folder so project configuration and plugin scope apply.

Current-editor detection requires product metadata, not `TERM_PROGRAM=vscode` alone. `VSCODE_GIT_ASKPASS_MAIN` identifies bundled metadata. On Windows, content-addressed askpass copies also require readable `VSCODE_GIT_ASKPASS_NODE` in the same installation. Flat resources and immediate ten-hexadecimal version folders must agree on product identity. Missing, conflicting, or unsupported metadata leaves detection unavailable. The supplied executable is read, never run. The selected CLI belongs to that installation, including macOS products with a `code` launcher.

Use [Skill installation](arc-sessions.md#install-the-parts-you-need) for destinations, conflicts, and recovery. `cli/src/skills.ts` owns copying, replacement, removal, and cancellation. The installer invokes its matching compiled CLI and waits for it before removing downloaded source. Uncertain operations retain locks for manual recovery.
