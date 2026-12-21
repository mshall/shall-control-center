# V6.3 macOS launcher path fix + safe installer — handoff

**Worker:** w34-installer · **Branch:** `swarm/v63-installer` · **Worktree:** `.worktrees/worker-34-installer`
**Base:** `0046b9b` · **Code commit:** `a1d95f290a4c834f71e47a4f3d6ebcbb39da5d89` · **Date:** 2026-12-21
**Scope files:** `packaging/macos/Shall Control Center.app/Contents/MacOS/Shall`, `scripts/install-macos-app.sh`, `packaging/macos/README.md`, `apps/local-runtime/test/v63-installer.test.js`, this handoff.
**Status:** BUILT + FIXTURE_TESTED on the swarm branch. **Not merged/pushed.** Requires w32's `scripts/shall.mjs start --profile-config <path>` contract at integration. No edits to `scripts/shall.mjs`, native Swift files, `app.js`/client, or other docs.

## 1. Confirmed defect fixed

The bundle layout is `<root>.app/Contents/MacOS/Shall`. The old launcher computed `APP_ROOT` from `SCRIPT_DIR/../../..`, which resolved to the *Applications directory* (e.g. `~/Applications`), then looked for `~/Applications/Contents/Resources/runtime-config`. That path is outside the bundle and could mask the bug with an unrelated user-writable config.

The launcher now resolves the executable with symlink resolution + `cd -P`, computes `APP_ROOT` as exactly two parents (`$SCRIPT_DIR/../..`, the `.app` root), and reads only:

`"$APP_ROOT/Contents/Resources/runtime-config"`

It refuses a non-`.app` root, a directory outside `Contents/MacOS`, an unexpected `CFBundleIdentifier`/`CFBundleExecutable`, symlinked/escaping `Resources`, and a symlinked config. It never falls back to `~/Applications/Contents/...`.

## 2. Launcher behavior

Files: `packaging/macos/Shall Control Center.app/Contents/MacOS/Shall`.

- **No shell sourcing/eval:** the bundle config is parsed as data with a Bash 3.2-compatible decoder. It accepts the new single-quoted installer values, legacy `%q` backslash/single-quote output, ANSI-C `$'...'` output (including C-locale octal UTF-8), and rejects command substitution/expansion attempts. Only `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT` are consumed; unknown lines are ignored safely.
- **Explicit validation:** Node must be an absolute executable file; `SHALL_ROOT` must be a directory containing `scripts/shall.mjs`; port must be an integer `1..65535` (defaults to `3995` only if the key is absent). Config paths must be regular, readable files inside the bundle. Control characters in values are rejected.
- **Canonical lifecycle call:** runs
  `"$CONFIG_NODE" scripts/shall.mjs start --profile-config "$CONFIG" --timeout 30000 --json`
  from `SHALL_ROOT`. Nonzero exit is recorded as an error (no `|| true` suppression). With w32's `--json` result it reads the **effective** port (so a requested-port collision is handled), then performs a bounded loopback check of `http://127.0.0.1:<port>/api/v1/health` (10 attempts, 1s curl timeouts, 250ms delay) before opening `http://127.0.0.1:<port>/v3` via `/usr/bin/open` (or an absolute `SHALL_OPEN_BIN`).
- **Logs/errors:** user-scoped log at `~/Library/Application Support/Shall Control Center/Logs/launcher.log`; bundle `Contents/Resources/Logs/launcher.log` fallback when `HOME` is unavailable/unwritable. No fixed `/tmp` log. Start failures, stdout/stderr from `shall.mjs`, health failures, config/validation errors and open failures are timestamped and logged; errors also go to stderr and an `osascript` alert. `SHALL_LAUNCHER_DIALOG=0` suppresses dialogs for automation/tests.
- **Minimal PATH:** the launcher pins `PATH` to system paths and uses absolute system tools + the configured absolute Node path, so it runs without Node on `PATH`.

Lead-confirmed contract (2026-12-21): w32 implements `start --profile-config <path>` (also `SHALL_PROFILE_CONFIG`); this launcher passes the trusted bundle config path directly, with **no help-probe or `--port` fallback**. The installer and launcher use the same shell-compatible `KEY=VALUE` config; a snapshot of w32's parser accepted the new quoted format.

## 3. Installer hardening

File: `scripts/install-macos-app.sh`.

- **Resolution/options:** resolves its own path and repo root with symlink handling and `cd -P`; supports `--target <dir>` and `--target=<dir>`, `--help`; refuses an empty target; requires `HOME` when no target is given. It validates macOS, the repo's `scripts/shall.mjs`, the app template, an absolute executable Node, and `SHALL_PORT` (`1..65535`) before creating anything.
- **Refuse unrelated targets:** an existing `Shall Control Center.app` must be our bundle identity (`CFBundleIdentifier com.shall.controlcenter.personal`, `CFBundleExecutable Shall`) and must not be a symlink; otherwise it is refused and left untouched. It also refuses to install over the app template.
- **Stage → validate → replace:** creates a hidden staging directory inside the target directory via `mktemp -d`, copies the template, writes the config with canonical shell single-quoted `SHALL_ROOT`/`SHALL_NODE_BIN`/`SHALL_PORT`, forces mode `0644`, and validates the complete stage: `plutil -lint Info.plist`, `bash -n` launcher, executable bit, readable config, and bundle identity — all before touching an existing bundle.
- **Backup/rollback:** an existing valid wrapper is renamed to `.Shall Control Center.app.backup-<timestamp>-<pid>` in the same directory, then the validated stage is renamed into place. If the final rename or post-install identity/readability/executable validation fails, the previous bundle is restored; a cleanup trap removes only the staging directory with a path guard. The backup is kept after success for manual rollback and is reported in installer output.
- **Paths/modes:** handles spaces, apostrophes and Unicode in repo, Node and target paths; config is written via `umask 022` + explicit `chmod 644`; rejects newline-containing paths. Commands are pinned to system paths after Node discovery. No `rm -rf "$APP"` and no deletion of an existing bundle before validation.
- **Install command:** `SHALL_PORT=4123 bash scripts/install-macos-app.sh --target "<temp dir>"`; default is `~/Applications/Shall Control Center.app`.

## 4. README

`packaging/macos/README.md` now describes this as the **interim browser wrapper**, not the V6.3 native Swift/WKWebView host; the native host is a separate implementation not built/installed by this script. It documents the canonical `--profile-config` start, user log location, staging/validation/backup behavior, config mode/quoting, and honest limits (no native windows, deep links, launch-at-login, notarization or public distribution; stale "default icon" claim removed).

## 5. Verification (all on this worktree/branch)

- `node --test apps/local-runtime/test/v63-installer.test.js` → **9/9 pass**.
  Covers: static root/safety invariants; temp-HOME/default-target install with spaces/apostrophe/Unicode and minimal PATH; config quoting + mode 0644; canonical argv `start --profile-config <config> --timeout 30000 --json` and cwd; effective port from JSON (differs from configured port); loopback health hit; stray `~/Applications/Contents` config never sourced/executed; reinstall backup contents + unrelated/foreign-identity refusal; loud logged runtime failure with no browser open; port/config injection rejection (no shell eval); legacy `%q` (C-locale ANSI-C) config; bounded health failure with no browser open. Tests use only temp HOME/targets, never real `~/Applications`.
- `npm test --workspace=@shall/local-runtime` → **236/236 pass** (includes the new file and all existing runtime tests).
- `npm test` (root, all workspaces) → **850 tests, 849 pass, 0 fail, 1 pre-existing skip** (uninitialized read-only `vendor/cezar` submodule test); 26 workspaces ran.
- `bash -n` on both shell files and `plutil -lint` on the template `Info.plist` pass (also enforced in tests).
- Manual smoke (outside repo): fake-repo bundle with spaces + apostrophe + Unicode installed and launched under minimal PATH; fake `shall.mjs` recorded the canonical args and the launcher opened the JSON-reported port after a real local health response.

## 6. Integration notes / remaining work

1. Lead must merge this branch **with w32's `--profile-config` CLI change** (launcher has no `--port` fallback by Lead's confirmed contract). w33 native host remains separate; this installer does not touch it.
2. After merge, run `node --test apps/local-runtime/test/v63-installer.test.js` plus a real-CLI smoke using a temp `SHALL_DATA_DIR` and a non-conflicting port to confirm w32 parses the installer-written config and returns `{ok:true,port}`. The fake-repo tests intentionally use a fake `shall.mjs` so they run before w32 lands.
3. No real user `~/Applications` install, login item, signing/notarization or native-host validation was performed. No merge/push/main edits were done.
4. Rollback after an installed upgrade: stop the runtime, move the current app aside and restore the reported `.Shall Control Center.app.backup-...` directory; at repo level revert `a1d95f2` (and this handoff commit).
