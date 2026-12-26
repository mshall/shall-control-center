# Local deployment of the Development app (Vanthor Dev)

**Status:** implemented, fixture-tested; local only.
**Task:** `VANTHOR-ABOUT-DEPLOY` · **Tooling:** [deploy-macos-dev.sh](../../scripts/deploy-macos-dev.sh),
[deploy-macos-dev-helpers.mjs](../../scripts/local/deploy-macos-dev-helpers.mjs)
**As of:** 2026-12-25 (Asia/Dubai)

## Rule

**A validated user-facing improvement is not delivered until the actual installed
Development app has been replaced through this guarded flow and its health, title
and commit have been verified.** Source-checkout tests alone do not update the app
the founder sees in the Dock.

This is the permanent local deployment rule for **Vanthor Dev** (development
channel). It is deliberately narrow, fail-closed and local-only.

| Item | Development channel (this guide) | Stable channel (not touched) |
| --- | --- | --- |
| Installed app (stable technical filename) | `~/Applications/Shall Control Center Dev.app` | `~/Applications/Shall Control Center.app` |
| Visible name / Dock label | `Vanthor Dev` | `Vanthor` |
| Bundle identifier | `com.shall.controlcenter.dev` | `com.shall.controlcenter.personal` |
| Runtime profile / data | `~/Library/Application Support/shall-control-center-dev` | `~/Library/Application Support/shall-control-center` |
| Loopback port | `3996` | `3995` |

The technical filename, bundle id, profile directory, data and loopback port are
preserved byte-for-byte across a deployment. Only the app bundle at the stable
path is replaced.

## Standard command

Run from the checkout whose `HEAD` you want installed. The worktree must be
clean, committed and on `HEAD`.

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter   # or your clean integration worktree
git status --short                                          # must print nothing

# 1) Owner/lead: run the permitted local L4 for this HEAD and capture its real output.
#    (This script never runs L4 and never fabricates evidence.)
#    Keep the log OUTSIDE the repository so the tree stays clean, e.g.
#    "$HOME/Library/Application Support/shall-control-center-dev/deploy-evidence/l4-<sha>.log"
#    The log must contain the verified marker for this HEAD:
#      [L4] PASSED (verified) sha=<full-40-char-commit>

# 2) Optional, read-only plan (writes nothing, builds nothing, signals nobody):
scripts/deploy-macos-dev.sh --dry-run \
  --l4-log "$HOME/Library/Application Support/shall-control-center-dev/deploy-evidence/l4-<sha>.log" \
  --sha "$(git rev-parse HEAD)" --restart

# 3) Deploy
scripts/deploy-macos-dev.sh \
  --l4-log "$HOME/Library/Application Support/shall-control-center-dev/deploy-evidence/l4-<sha>.log" \
  --sha "$(git rev-parse HEAD)" --restart
```

`--l4-log` is the path to the real L4 run log. `--sha` is optional; when given it
must resolve to the current `HEAD`. The marker must name the same commit (for
example `sha=<40-hex>` on the marker line, or the full SHA elsewhere in the log).
A log from a different commit is refused.

`--restart` is required whenever `Vanthor Dev` is running: it authorises a
graceful `SIGTERM` of the verified old host/runtime followed by a relaunch of the
new app. When the app is not running no `--restart` is needed; the new app is
still launched with `open` and verified.

If the app is running and `--restart` is missing, the script refuses before it
builds or backs up anything.

## Fail-closed preconditions

All of these are checked **before** anything is built, stopped or replaced:

- **Clean committed tree** — `git status --porcelain --untracked-files=normal`
  must be empty. There is intentionally **no `--allow-dirty`**. Commit or stash
  first. Put evidence logs outside the repository.
- **HEAD only** — the package is built from `HEAD`; an explicit `--sha` must
  resolve to that exact commit.
- **Local L4 evidence** — the log must contain `[L4] PASSED (verified)` and the
  deployed commit SHA. `--skip-l4-check` bypasses only this check and prints a
  clear warning (`WARNING: --skip-l4-check: local L4 verified evidence is NOT
  checked for this deployment`). Ordinary deployments should not use it.
- **No active work** — the Development database
  (`<state>/data/shall-control-center.db`) is opened **read-only** through
  `node:sqlite`. Any `prompt_runs` row with `status = 'running'` refuses the
  deployment. Queued/waiting rows are reported but do not block (they are not
  active). A missing database means fresh state and the check is skipped with a
  note; an unreadable database refuses the deployment.
- **No child model processes** — descendants of the verified host/runtime whose
  command names a local model runner (`ollama`, llama.cpp server/cli,
  `mlx_lm`, `vllm`, LM Studio, litellm) refuse the deployment.
- **Port ownership** — loopback `127.0.0.1:3996/api/v1/health` must be either
  answerless or answering as `Vanthor Dev`. A foreign app on the port (for
  example `Vanthor` on 3995 by mistake) refuses without stopping anything.
- **Verified old bundle** — an existing target must be a plain directory (not a
  symlink) with bundle id `com.shall.controlcenter.dev` and a `Shall`/`ShallHost`
  executable. Anything else refuses; the script never deletes an unrelated app.
- **Running app guard** — a live `Vanthor Dev` requires `--restart`.

There is no `--force-restart` and the script never sends `SIGKILL`/`kill -9`.
If the old host/runtime does not exit within `--stop-timeout` (default 20 s) the
script reports the surviving PIDs, attempts to reopen the old app, and stops:
the app bundle is not replaced.

## What a deployment does

1. **Build** the staging package through the normal packager, never a DMG:

   ```bash
   scripts/package-macos-dmg.sh --channel development --output <staging> \
     --port 3996 --build 301 --no-dmg
   ```

   `<staging>` is a fresh `mktemp -d` directory under the target root (same
   filesystem as the installed app). Progress output can be long; the final
   machine checks are summarised below.

2. **Verify staging metadata against HEAD** — `package-manifest.json` must say
   channel `development`, appName `Vanthor Dev`, bundle id
   `com.shall.controlcenter.dev`, profile `shall-control-center-dev`, port
   `3996`, build `301`, `stagingOnly: true`, `source.trackedDirty: false` and
   `source.commit === HEAD`. `Contents/Resources/package-info.json` must agree
   (including `sourceCommit === HEAD`, `sourceTrackedDirty === false`, version,
   build, channel, port, product, bundle id) and its SHA-256 must match the
   manifest. `Contents/Info.plist` must agree on bundle id, display/name,
   version, build and executable `Shall`, and the staged bundle must pass
   `plutil -lint` and `codesign --verify --deep --strict` (ad-hoc; no signing
   identity is changed).

3. **Back up before stopping or replacing**:
   - old app → `~/Applications/.Shall Control Center Dev.app.backup-<timestamp>-<pid>`
     (same directory and filesystem, so it is a rename not a copy);
   - data → `~/Library/Application Support/shall-control-center-dev/deploy-backups/<timestamp>[-n]/`:
     - `shall-control-center.db` — consistent SQLite snapshot (`sqlite3 .backup`);
     - `runtime-config`, `cli-profile-config` — copies of the profile files;
     - `com.apple.dock.plist` — exported Dock preferences;
     - `deploy-receipt.json` — written only after a successful verified deployment
       (commit, branch, version, build, target, app backup, backup dir, L4 log,
       `l4Skipped`).
   - After the old runtime stops gracefully, the DB snapshot is refreshed to the
     exact pre-launch state. The pre-stop snapshot remains if the refresh fails.

4. **Stop the verified old host/runtime gracefully** (when `--restart`) — only
   PIDs whose command line contains the exact installed app's
   `Contents/MacOS/ShallHost` or `Contents/Resources/runtime/` path are
   signalled, with `SIGTERM` only. The script waits until those PIDs exit and the
   `Vanthor Dev` health endpoint stops answering.

5. **Replace by same-directory rename** — old app → backup, staged
   `Shall Control Center Dev.app` → `~/Applications/Shall Control Center Dev.app`.
   The technical path, bundle id, profile directory and data are unchanged.

6. **Verify the installed bundle** — the installed `package-info.json` still
   names `HEAD`, the channel/version/build/port agree, `plutil -lint` passes and
   `codesign --verify --deep --strict` passes.

7. **Update LaunchServices** —
   `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f <app>`.

8. **Update the Dock tile's `file-label` to `Vanthor Dev`** — the exported Dock
   plist is backed up first; only tiles whose `_CFURLString` resolves to the
   Development app path are changed (via `plutil -replace` on an exported copy),
   preserving other keys and data blobs. The copy is imported with
   `defaults import <dock plist>` and Dock is reloaded with `killall Dock`.
   If there is no matching tile, the label needs no change. If the Dock plist is
   missing/unreadable, the label step is skipped with a warning without rolling
   back a good app.

9. **Relaunch with `open -n <app>` and wait for verification** — loopback
   `GET /api/v1/health` must answer `status:'ok'`, `app:'Vanthor Dev'` and the
   `version` from the installed `package-info.json`; the installed
   `package-info.json` is re-checked for `sourceCommit === HEAD` on every poll;
   `GET /` must return an HTML `<title>` containing `Vanthor` (the Development
   shell renders `Vanthor Dev — Workspace`). The health endpoint does not carry
   a commit field, so commit identity comes from the installed bundle metadata
   (`Contents/Resources/package-info.json`), which is also what the native About
   panel reads.

10. **Success receipt + retained backups** — `deploy-receipt.json` is written in
    the backup directory; old app, DB, configs and Dock backup are kept for
    inspection/manual recovery.

## Rollback

Any failure **after** the swap (staged→installed metadata check, signature
verification, LaunchServices registration, or launch/health/title/commit
verification — including a timeout) triggers automatic rollback:

1. the failed new host/runtime is signalled with `SIGTERM` and waited for;
2. the failed new bundle is moved to
   `~/Applications/.Shall Control Center Dev.app.failed-<timestamp>-<pid>`
   (kept for inspection, not left at the live path);
3. the old app backup is renamed back to
   `~/Applications/Shall Control Center Dev.app`;
4. if the new app had been launched, the runtime database and profile configs
   are restored from the pre-launch backup and the `-wal`/`-shm` side files are
   removed;
5. the Dock plist is restored from its backup and Dock reloaded (when the label
   had actually changed);
6. the restored app is re-registered with `lsregister` and, if it was running
   before deployment, relaunched with `open`;
7. the script exits non-zero and prints `ROLLED BACK`.

Backups remain under `<state>/deploy-backups/<timestamp>[-n]/`. The failed new
bundle remains next to the installed app prefixed with `.` and `.failed-`; remove
it manually only after inspection. If the process is killed before the script's
`EXIT` trap can run (for example `kill -9` on the script), inspect the target
directory and latest backup directory explicitly before doing anything else;
prefer re-running the script's verified flow over ad-hoc copying.

## Native About panel

Menu **Vanthor Dev → About Vanthor Dev** is handled by `AppDelegate.showAboutPanel`
instead of the stock AppKit action. It reads **only** the installed bundle's
`Contents/Resources/package-info.json` (read-only JSON, at most 256 KiB,
string/number fields only, commit restricted to 7–64 hex characters):

- application name from `appName` (fallback: `CFBundleDisplayName` /
  `CFBundleName`);
- **Version 0.1.0 (301)** from `version` and `build` (fallback:
  `CFBundleShortVersionString` / `CFBundleVersion`);
- credits: `Commit <full-sha>`, `<short-sha> · Build <build> · <channel>`,
  `Product <product>` (when different from the app name) and
  `Branch <sourceBranch>` when present;
- the approved app icon path is unchanged (`Contents/Resources/Shall.icns`).

The About path uses no network and starts no process. If `package-info.json` is
missing, unreadable, larger than 256 KiB or not a JSON object, the stock
`NSApp.orderFrontStandardAboutPanel(nil)` is shown without crashing.

Read-only diagnostic over the same presentation logic:

```bash
"$HOME/Applications/Shall Control Center Dev.app/Contents/MacOS/ShallHost" --about-info
# or with a fixture path:
"$HOME/Applications/Shall Control Center Dev.app/Contents/MacOS/ShallHost" --about-info /tmp/package-info.json
```

It prints `about: package-info` with `appName`, `versionLine`, `fullCommit`,
`shortCommit`, `build`, `channel`, `branch` and `creditLine=` lines, or
`about: standard fallback`. It opens no window and starts no runtime.

## Useful flags

| Flag | Meaning |
| --- | --- |
| `--l4-log <file>` | local L4 evidence log containing `[L4] PASSED (verified)` and the SHA |
| `--sha <sha>` | optional expected commit; must resolve to `HEAD` (7–40 hex) |
| `--skip-l4-check` | bypass the L4 evidence check **with a loud warning** |
| `--restart` | authorise graceful `SIGTERM` stop + relaunch of a running `Vanthor Dev` |
| `--dry-run` | validate + print the plan; writes/builds/stops/launches nothing |
| `--target-root <dir>` | Applications directory (default `~/Applications`) |
| `--state-root <dir>` | Development state directory (default described above) |
| `--port <n>` | loopback port (default `3996`) |
| `--build <n>` | `CFBundleVersion` (default `301`) |
| `--version <x.y.z>` | optional explicit version; must match runtime sources |
| `--node <path>` | optional Node binary to bundle (default `node` on PATH) |
| `--dock-plist <path>` | Dock preferences path for the tile label rewrite |
| `--health-timeout <s>` | seconds to wait for health/title (default 60) |
| `--stop-timeout <s>` | seconds to wait for graceful exit (default 20) |
| `--keep-stage` | keep the temporary staging/work directories for inspection |
| `-h`, `--help` | usage |

Exit status is `0` only after installation + health/title/commit verification
(or for a successful `--dry-run` plan); any refusal, failed build or rolled-back
deployment exits non-zero with the reason on stderr.

## Help review store in the deployed app (w852)

The deployed bundle carries the pending review template at
`Contents/Resources/runtime/docs/help/review/help-review-state.v1.json`. On first use the
running app copies it byte-for-byte to the per-user runtime data dir, outside the bundle:

`~/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json`

The per-user store lives under the preserved `--state-root`, so it survives a deploy/restart
and is never overwritten by a newer bundled template. `SHALL_HELP_REVIEW_STORE` or
`createApp({ helpReviewStorePath })` still wins explicitly. The signed app bundle is never
written for review state; the app does not auto-approve (template = 0 decisions, 18 critical
pending) and the repo/coverage gate is unchanged. In-app decisions are user-local evidence;
copy that file into `docs/help/review/` manually if it should become part of the repo record.
The Help API reports the selected store honestly as `store.mode` = `packaged-user-data`,
`store.writable:true` and the absolute `store.path` after first use.

## Tests and isolated overrides

The supported verification for this flow is the local test file:

```bash
node --test --test-concurrency=1 --test-timeout=300000 \
  apps/local-runtime/test/vanthor-about-deploy.test.js
```

It builds the real Swift host and runs its `--about-info` diagnostic on valid,
missing, malformed and wrong-type fixtures. It also runs the deploy script in
throwaway git repositories with fake old/new bundles, a fake packager, fake
`open`/`lsregister`/`killall` shims, loopback health/title stub servers and a
temporary SQLite database. Covered: dirty refusal, missing/mismatched L4
evidence, `--sha` mismatch, `--skip-l4-check` warning, `--dry-run` no-op, running
app refusal without `--restart`, active `prompt_runs.status='running'` refusal,
queued/waiting report-only, child model process refusal, foreign port-owner
refusal, successful install/backup/Dock/launch/health/title/commit verification,
and rollback of app/data/Dock/relaunch after a bad title.

**Never test against the owner's live app, live state or real Dock.** The tests
isolate everything with `--target-root`, `--state-root`, `--port`,
`--dock-plist` and the test-only command overrides
`SHALL_DEPLOY_OPEN_BIN`, `SHALL_DEPLOY_LSREGISTER_BIN` and
`SHALL_DEPLOY_KILLALL_BIN`. Normal deployments must not set these overrides.

## Explicit non-goals

- No `git push`, PR, merge, fetch, `gh`, Kiorly, network deployment or remote
  write. The only HTTP calls are `http://127.0.0.1:<port>/api/v1/health` and
  `http://127.0.0.1:<port>/` on the selected port.
- No credentials, Keychain, OAuth, secret printing or environment dumps.
- No signing identity / notarization change; the packager's ad-hoc signature is
  verified, never re-signed by this script.
- No change to the Stable channel, the technical app filename, bundle id,
  profile directory, user data or loopback port.
- No automatic L4 execution and no fabricated evidence; `--skip-l4-check` is
  loud and leaves `l4Skipped: true` in the receipt.
- No destructive force-stop; no `--allow-dirty`; no `--force-restart`.
- No edits to pins, R01 evidence or ledgers.
- Backups are retained; retention/cleanup is manual and out of scope.
