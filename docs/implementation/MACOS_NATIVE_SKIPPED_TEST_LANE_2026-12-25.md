# macOS native skipped-test lane — 2026-12-25

> **Status:** EXECUTED — local macOS arm64 native lane complete (report-only) · **Task:** MACOS-SKIP-LANE (D-04 available native work + §12 skipped tests; tree `tree-5b69afa374319480`) · **Worktree:** `.worktrees/worker-753-macos-skips` @ `swarm/macos-skipped-lane` / `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae` · **As of:** 2026-12-25 (Asia/Dubai)

**Headline:** 56 of the 170 L4-skipped entries were executed on the real macOS host: **52 pass / 4 fail**. **47 of the 54 non-darwin skipped tests now pass on macOS**, plus both `swiftc`-gated entries and three opt-in runtime integrations. The 5 Keychain-gated tests were **excluded by the Keychain STOP** and are not claimed as covered. The highest-value result is **W753-F1: a real product defect** — `createApp` startup crashes with `ReferenceError: armRunNextWatcher is not defined` when a persisted `sendNowNext` marker is re-armed, so the real restart-recovery E2E fails at generation 3. The other three failures are two stale test expectations and one branch-identity harness gate (no product failure observed in those three).

**Machine-readable evidence (all 170 mapped):** [reports/evidence/macos-native-skipped-test-lane-2026-12-25.json](../../reports/evidence/macos-native-skipped-test-lane-2026-12-25.json)

---

## 1. Basis, environment, isolation

| Item | Value |
| --- | --- |
| Classification source | `.worktrees/worker-747-skipped-l4` @ `swarm/l4-skip-classification` (`3bf00df1`): `reports/evidence/l4-skipped-test-classification-2026-12-25.json`, SHA-256 `c5a57156cde7f892ca044f149d05c3b5308ebc5e255292949d78ef4e27484701`, 170 items |
| Worktree check | `git rev-parse --show-toplevel` = `/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-753-macos-skips`; branch `swarm/macos-skipped-lane`; HEAD `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae`; clean before adding the two new files |
| Host / runtime | macOS 27.0.1 arm64 (Darwin), Node `v24.15.0`, Apple Swift `6.4.2` (`swiftlang-6.4.2.1.9`, arm64-apple-macosx27.0.0) |
| Tools present | `/usr/bin/codesign`, `/usr/bin/plutil`, `/usr/bin/iconutil`, `/usr/bin/sips`, `/usr/bin/swiftc`, `/usr/bin/hdiutil`, `xcrun`, `npm` |
| Dependencies | `npm ci --offline` failed with `ENOTCACHED` for `simple-icons-12.0.0`, so the ignored `node_modules` (72 MB) was copied from `.worktrees/worker-745-schedule-authz`, whose `package-lock.json` SHA-256 is identical to this worktree (`a1dea3f42f9d14d4da3c0c84e15b3e1364a1eefe02374be50fc96bbf9cbcc697`). `@shall/local-runtime` imports OK. No tracked dependency or lockfile changed. |
| Runner | `node --test --test-reporter=spec`; `--test-name-pattern` for single tests in shared files; full file for the updater/installer/restore/runtime integration files |
| Evidence isolation | Every test-evidence path env (`*_EVIDENCE`) was redirected to `/tmp/w753-macos-evidence` or a worktree `tmp/` dir that was removed afterwards. The tracked default `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was **not** overwritten. 23 runner logs live in `/tmp/w753-macos-evidence/` only. |
| Safety boundaries | No network (loopback 127.0.0.1 only); no Keychain, vault CLI or `/usr/bin/security` access; no real user data; no Kiorly; no push/PR/merge/fetch/gh; no install into `/Applications`; no Gatekeeper changes; no full UI automation. Host checks were limited to read-only fixed probes (`pmset -g batt`, `sysctl -n`, `osascript -l JavaScript` NSProcessInfo). Packaging built temp apps only and used `SHALL_V64_NPM_OFFLINE=1`; deploy tests used fixture apps with `SHALL_DEPLOY_OPEN_BIN` / `SHALL_DEPLOY_LSREGISTER_BIN` / `SHALL_DEPLOY_KILLALL_BIN` stubs and a temp Dock plist. |
| Scope discipline | Only two new files: this report and the evidence JSON. No product, test, pin or R01 file edited. |

## 2. Result at a glance

| Metric | Count |
| --- | ---: |
| L4 skipped entries in w747 classification | 170 |
| distinct skipped entries executed | **56** (32.9%) |
| — pass | **52** |
| — fail | **4** |
| excluded, with reason (not executed) | 111 |
| not run — tool/dependency missing | 3 |
| non-darwin (`platform_non_darwin`) entries resolved | **47 pass** of 54; 5 excluded by Keychain STOP; 2 excluded as GUI automation |
| security-relevant entries (w747 flag) | 82 total → **30 pass, 4 fail**, 48 excluded |
| release-relevant entries (w747 flag) | 55 total → **42 pass, 1 fail**, 11 excluded, 1 not run |

Count basis: the executed statuses are assigned to distinct w747 `id`s, so per-run `node --test` totals are not simply additive. For example the installer file reports 11/11 pass (9 previously-skipped targets + 2 always-on static tests), the restart-recovery file reports 2 tests (1 always-on static pass + 1 target E2E fail), and the host-facts independent pattern matched 8 tests (2 targets passed, 5 extra already-on passes, 1 other opt-in browser test skipped — not counted here).

## 3. What ran (23 runs)

All IDs below are w747 `L4S-nnn` entries. The JSON `runGroups` carries the exact command, env, file, runner counts, duration and notes for each row.

| Run group | L4S IDs | Target result | Run counts / duration |
| --- | --- | --- | --- |
| `v64-app-bundle-updater.test.js` | 064–073 (10) | **10/10 pass** | 10 pass, 0 skipped, 2.68 s |
| `v64-updater-cli.test.js` | 097–103 (7) | **7/7 pass** | 7 pass, 0 skipped, 2.42 s |
| `v63-installer.test.js` | 053–061 (9) | **9/9 pass** | file 11/11 pass (2 always-on static), 5.96 s |
| `v10-r02-backup-restore-runtime.test.js` (opt-in) | 039 | **pass** | 1/1, 1.54 s |
| `v10-r02-restore-drill-real-receipts.test.js` (opt-in) | 040 | **fail — stale fixture** | 0/1, 1.35 s |
| `v10-r02-runtime-manifest-validation.test.js` (opt-in) | 041 | **pass** | 1/1, 1.90 s |
| `v10-r01-packaged-release-adapter-validation.test.js` (opt-in) | 026 | **fail — branch-identity gate (46/48 gates pass)** | 0/1, 17.38 s |
| `v10-r05-synthetic-runtime-journey.test.js` (opt-in) | 044 | **fail — stale expectation** | 0/1, 1.47 s |
| `v64-resource-claims-e2e.test.js` (opt-in) | 091 | **pass** | 1/1, 3.57 s |
| `v64-restart-recovery.test.js` (opt-in) | 092 | **fail — real product bug** | file 1 pass / 1 fail, 10.14 s |
| `v64-multiwindow.test.js` `swiftc` pattern | 082 | **pass** | 1/1, 1.60 s |
| `v64-multiwindow2.test.js` `swiftc` pattern | 083 | **pass** | 1/1, 1.02 s |
| `v64-icon-white.test.js` `iconutil` pattern | 079 | **pass** | 1/1, 0.35 s |
| `v64-win-icon.test.js` `build-brand-assets --check` pattern | 105 | **pass** | 1/1, 1.11 s |
| `vanthor-brand-assets.test.js` `generator --check` pattern | 166 | **pass** | 1/1, 3.18 s |
| `v65-resource-wire.test.js` real host-probe pattern | 120 | **pass** | 1/1, 0.67 s |
| `v7-p007-readiness-fixes-independent.test.js` `SW-410 independent F1` pattern | 142, 143, 144 | **3/3 pass** | 3 pass, 1.77 s |
| `v7-p007-readiness-fixes.test.js` `SW-401 F1 live wiring` pattern | 145 | **pass** | 1/1, 0.71 s |
| `v7-p007-readiness-independent.test.js` `SW-373 independent` pattern | 146, 147 | **2/2 target pass** | pattern matched 8: 7 pass, 1 other opt-in skipped, 9.38 s |
| `vanthor-about-deploy.test.js` built Swift host ABOUT pattern | 157 | **pass** | 1/1, 15.39 s |
| `vanthor-about-deploy.test.js` `VANTHOR DEPLOY` pattern | 158–165 (8) | **8/8 pass** | 8 pass, 41.87 s |
| `v64-package.test.js` Development app+DMG pattern (offline) | 087 | **pass** | 1/1, 66.06 s |
| `v64-package.test.js` Stable staging app pattern (offline) | 088 | **pass** | 1/1, 21.48 s |

Total measured runner duration ≈ **213 s** (~3.6 min) across the 23 runs.

Notes on the passes:

- Updater prototype + CLI (17) exercised real `/usr/bin/codesign` ad-hoc signing and `/usr/bin/plutil` on fresh `mkdtemp` copies of the repo template — never the installed app. Covered read-only plan, exact `planDigest` consent, full-bundle swap, byte-identical backup, explicit + automatic rollback, tamper/unsigned/wrong-version/symlink-escape refusal, CLI `--confirm-version` / `--discard-backup`, post-plan drift refusal, and static boundaries.
- Installer/launcher (9) used temp HOME, fixture repo paths with spaces/Unicode, a fake loopback runtime and fake `SHALL_OPEN_BIN`; covered safe install/reinstall/backup, foreign-target refusal, shell-injection refusal, stray legacy config ignored, bounded health check, alreadyRunning reuse.
- Packaging (087, 088) built real temp Development / Stable staging `.app`s with `SHALL_V64_NPM_OFFLINE=1` (offline `npm ci --omit=dev --ignore-scripts` in the staged runtime), bundled Node runtime on free loopback port with temp HOME, and stopped it. No DMG install; nothing installed into `/Applications`.
- VANTHOR deploy (8) is fixture-only: fake repo/app/state + stubbed open/lsregister/killall + temp Dock plist. Verified refusal gates, dry-run, verified deploy, rollback.
- Host-facts (7) and resource-claims (091) used the real read-only macOS probe and temp DB/dataDir; they verify TTL/observedAt honesty, fail-closed behaviour, and real-host concurrency cap.

## 4. Failures — classification and exact evidence

### 4.1 W753-F1 — **real product bug** · L4S-092 · `v64-restart-recovery.test.js` E2E (high)

**Observed:** `SHALL_V64_RESTART_RECOVERY_E2E=1 SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/w753-macos-evidence/v64-restart-recovery.json node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js` → file `tests 2 · pass 1 · fail 1` (static seam test passes, E2E fails). The E2E boots gen1 and gen2 fine; **gen 3 exits code 1 before ready**:

```
ReferenceError: armRunNextWatcher is not defined
    at createApp (file:///.../apps/local-runtime/src/app.js:16276:7)
    at .../apps/local-runtime/test/v64-restart-recovery.test.js:623:13
```

**Cause (verified in source):** `apps/local-runtime/src/app.js:16276` calls bare `armRunNextWatcher(pending.id, pending.project_id)` in the `autoStartScheduler` startup re-arm loop (`SELECT ... FROM prompt_runs WHERE status IN ('queued','waiting') AND json_extract(...,'$.sendNowNext') IS NOT NULL`). That identifier exists only at `apps/local-runtime/src/promptQueueUseCases.js:513` (returned as `promptQueue.armRunNextWatcher`) after commit **e6b4336e** (V7.1 P0-01 refactor, 2026-12-23); `promptQueueOperations.js:33` destructures it from `queue`, but `app.js` never destructures or references `promptQueue.armRunNextWatcher`. `grep -rn armRunNextWatcher` finds no definition in `app.js`. gen3 is the first generation that boots with a persisted `sendNowNext` queued marker, hence the crash appears only on restart/crash recovery with that marker.

**Impact:** default `createApp` (`autoStartScheduler` true) throws at startup whenever the DB contains a queued/waiting prompt_run whose `metadata_json.sendNowNext` marker was persisted before restart — the exact crash-recovery path this test guards. Suggested fix (not applied; report-only scope): use `promptQueue.armRunNextWatcher(...)` or destructure it from `promptQueue` in the app.js composition root. **Status: OPEN — not fixed here.**

### 4.2 W753-F2 — stale test fixture drift · L4S-040 · `v10-r02-restore-drill-real-receipts.test.js:1142` (medium)

**Observed:** `AssertionError [ERR_ASSERTION]: shall_account_security_state added by migration 0069` at `apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js:1142` (test reached section 9 of 9; all earlier backup/verify/restore/tamper/negative assertions passed).

**Cause:** the test sets `EXPECTED_SCHEMA_VERSION = MIGRATION_FILES.length` = **70**, while the head migration label is `0071` (migration `0068` does not exist; `0070_v8_marketplace_assets.sql` and `0071_v8_marketplace_favorites_collections.sql` were added after the test was written). `migrateUpTo(db, EXPECTED_SCHEMA_VERSION - 1)` = `slice(0, 69)` now includes `0069` and `0070`; the restore then applies only `0071`. `tablesAddedByMigration` therefore holds the `0071` favorites/collections tables, not the `0069` account-security tables. This is **platform-independent test assumption drift**, not a product failure and not an environment/tool issue. **Not fixed (test edits out of scope).**

### 4.3 W753-F3 — stale wiring expectation · L4S-044 · `v10-r05-synthetic-runtime-journey.test.js:998` (medium)

**Observed:** `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 2 !== 0` at line 998 — `assert.equal(adapterImporters.length, 0)`.

**Cause:** the journey (written before V7 qualification wiring) asserts no runtime module imports `lifecycleEvidenceAdapter`. The product now has 2 importers: `apps/local-runtime/src/v7QualificationWiring.js` (direct `import ... from './lifecycleEvidenceAdapter.js'`, line 86) and `apps/local-runtime/src/v3-client.js` (references it around line 18727/18848). The earlier "pure modules not imported directly in app/server/client" assertions passed. **Platform-independent stale expectation**, not a product failure. **Not fixed (test edits out of scope).**

### 4.4 W753-F4 — harness branch-identity gate only · L4S-026 · `v10-r01-packaged-release-adapter-validation.test.js` (low)

**Observed:** the test's own gate summary reports **48 evaluations, 46 pass, 2 fail**:
1. `repository | worktree is the assigned branch (base d064e956 is an ancestor) with no tracked modifications` — detail: `worktreeVerified:false`, `branchAtStart:'swarm/macos-skipped-lane'`, `baseIsAncestor:true`, `trackedDirtyAtStart:false`.
2. `package | Development identity: ... clean source` — the manifest's `source.branch` is the real `swarm/macos-skipped-lane`, which fails `manifest.source?.branch === BRANCH` where the test hardcodes `BRANCH = 'swarm/v10-r01-packaged-release-adapter-validation'` (test line 74). Every identity field is otherwise correct (channel development, appName `Vanthor Dev`, bundleId `com.shall.controlcenter.dev`, build 301, stagingOnly true, clean, commit = head).

**Assessment:** not a product failure and not a missing tool. All 46 product-facing gates passed: real temp Development app built offline in 15.2 s, `launchServices`-free health 200 from the packaged bundled-Node runtime, packaged adapter/evaluator equal to repo bytes, clean/tamper/missing-facts/repo-checkout/read-only/network/cleanup gates all pass. Rerun on the author's branch or relax the branch gate to resolve. **Not changed here.**

## 5. Coverage by w747 risk domain

| riskDomain | skipped | pass | fail | excluded | not_run |
| --- | ---: | ---: | ---: | ---: | ---: |
| `install-update` | 32 | 28 | 0 | 4 | 0 |
| `ui-correctness` | 39 | 0 | 0 | 39 | 0 |
| `release-ops` | 16 | 14 | 0 | 1 | 1 |
| `auth` | 16 | 0 | 0 | 16 | 0 |
| `help-accessibility` | 11 | 0 | 0 | 11 | 0 |
| `performance` | 9 | 1 | 0 | 8 | 0 |
| `isolation` | 9 | 0 | 0 | 9 | 0 |
| `platform-environment` | 9 | 7 | 0 | 2 | 0 |
| `data-integrity` | 8 | 2 | 2 | 4 | 0 |
| `approval-consent` | 5 | 0 | 0 | 5 | 0 |
| `stop-control` | 4 | 0 | 0 | 4 | 0 |
| `release-provenance` | 4 | 0 | 1 | 3 | 0 |
| `tooling` | 3 | 0 | 0 | 1 | 2 |
| `remote-device-trust` | 2 | 0 | 0 | 2 | 0 |
| `migration` | 1 | 0 | 0 | 1 | 0 |
| `agent-session-recovery` | 1 | 0 | 1 | 0 | 0 |
| `scheduling` | 1 | 0 | 0 | 1 | 0 |
| **Total** | **170** | **52** | **4** | **111** | **3** |

## 6. Excluded / not run (no coverage claimed)

| Category | Count | Notes |
| --- | ---: | --- |
| Keychain STOP | **5** | `L4S-062`, `L4S-080`, `L4S-113`, `L4S-114`, `L4S-117` — tests explicitly target a disposable/real macOS Keychain, vault contract or `security` CLI. **Not executed**; explicitly excluded by the Keychain STOP and not covered. |
| Opt-in live Chromium browser UI E2E | **94** | Includes the 12 account-security UI tests `L4S-027..038`, 4 release-provenance UI tests (`L4S-013..015`; the non-UI adapter `L4S-026` was attempted), backup UI, approvals UI, etc. Full UI automation is out of lane scope. |
| Opt-in benchmark / performance / stress / acceptance | **5** | Not in the prioritized safety lane. |
| Opt-in GUI app automation | **2** | `L4S-077` channel-isolation staged apps (also needs `SHALL_V64_CHANNEL_ISOLATION=1`) and `L4S-095` cold GUI LaunchServices launch/Apple-event quit (`SHALL_V64_COLD_GUI=1`). |
| Opt-in live local model (Ollama) | **2** | Requires local Ollama qwen2.5:0.5b. |
| Opt-in packaged native app E2E (GUI) | **1** | `SHALL_V64_APP_BUNDLE_E2E=1`. |
| Opt-in network Windows package build | **1** | Test text states it needs network/npm; no network allowed. |
| Opt-in Playwright executable path probe | **1** | Browser automation path probe. |
| Not run — tool/dependency missing | **3** | `L4S-106` (win-x64 Node zip cache absent), `L4S-168` (`vendor/cezar` submodule uninitialized), `L4S-170` (Godot 4.8 absent). |

## 7. Reproduce (key commands; full env in the JSON `runGroups`)

```bash
# 17 updater integrity tests (redirect tracked evidence write to /tmp)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w753-macos-evidence/v64-app-bundle-updater-evidence.json \
  node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-updater.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-updater-cli.test.js
node --test --test-reporter=spec apps/local-runtime/test/v63-installer.test.js

# opt-in runtime integrations (backup/restore, manifest, resource claims)
SHALL_V10_R02_BACKUP_DRILL=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js
SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js
SHALL_V64_RESOURCE_CLAIMS_E2E=1 SHALL_V64_RESOURCE_CLAIMS_E2E_EVIDENCE=tmp/evidence.json \
  node --test --test-reporter=spec apps/local-runtime/test/v64-resource-claims-e2e.test.js

# the product bug repro
SHALL_V64_RESTART_RECOVERY_E2E=1 SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/w753-macos-evidence/v64-restart-recovery.json \
  node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js

# offline temp packaging + real Swift host ABOUT + fixture deploy guards
SHALL_V64_NPM_OFFLINE=1 node --test --test-reporter=spec apps/local-runtime/test/v64-package.test.js
node --test --test-reporter=spec --test-name-pattern="VANTHOR (ABOUT: built Swift host|DEPLOY)" \
  apps/local-runtime/test/vanthor-about-deploy.test.js
```

## 8. Files, provenance, next safe lane

**Added (only):**
- `docs/implementation/MACOS_NATIVE_SKIPPED_TEST_LANE_2026-12-25.md` (this report)
- `reports/evidence/macos-native-skipped-test-lane-2026-12-25.json` — 170 items with `laneStatus`, run group, failure classification, risk-domain rollups and 23 `runGroups` with exact commands/env/counts/durations.

**Next safe lane (priority order):**
1. **Fix W753-F1** in `apps/local-runtime/src/app.js:16276` (use `promptQueue.armRunNextWatcher` or destructure it), then rerun L4S-092 (`SHALL_V64_RESTART_RECOVERY_E2E=1 …`). This is the only failing previously-skipped test that guards a real product behavior; it blocks the agent-session/restart recovery proof.
2. **Repair stale test expectations** L4S-040 (derive migration head from version labels, not list length; or update the `0069` table assertion) and L4S-044 (qualification modules are now wired via `v7QualificationWiring.js`); rerun both opt-in files.
3. **Rerun L4S-026** on its authored branch `swarm/v10-r01-packaged-release-adapter-validation` (or replace hardcoded `BRANCH` with the actual branch) — 46/48 gates already passed.
4. Keychain-gated 5 remain **blocked by the Keychain STOP**; do not run without explicit clearance and a disposable keychain only. Browser E2E (94), benchmarks, live model and GUI app automation remain excluded for a separate UI lane.
