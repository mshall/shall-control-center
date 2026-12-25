# L4 skipped-test classification — 2026-12-25

> **Status:** READ-ONLY REVIEW COMPLETE · **Task:** L4-SKIP-CLASSIFY (tree `tree-5b69afa374319480`; FOUNDER STEER §12) · **Scope:** `.worktrees/worker-747-skipped-l4` @ `swarm/l4-skip-classification` / `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae` · **As of:** 2026-12-25 (Asia/Dubai)

**Headline:** all **170** skipped tests in the latest local L4 log are classified (170/170, 0 unknown reason). **111** are opt-in-gated, **54** are non-darwin (macOS-only) platform gates, and **5** are missing local tool/cache/submodule gates. **0** are unconditional or intentionally disabled. **82** are security-relevant and **55** release-relevant (37 both). The largest risk is the **17 macOS-only app-bundle updater + updater-CLI integrity/rollback tests that never ran in the Linux L4 lane**.

**Machine-readable evidence (170 entries):** [reports/evidence/l4-skipped-test-classification-2026-12-25.json](../../reports/evidence/l4-skipped-test-classification-2026-12-25.json)

---

## 1. Evidence basis and scope

| Item | Value |
| --- | --- |
| L4 log | `$HOME/Library/Application Support/shall-control-center-dev/deploy-evidence/l4-1e87ea34209ec01ed5470bbb586fbc1c61597ed2.log` |
| Log SHA-256 | `93a4ab99c3649d0b328fd066ca01a16a708a4cf4008d32bdcd0f901849cb3fd4` (891,681 bytes; mtime 2026-12-25 16:35:56 +04:00) |
| L4 verdict / tested commit | `L4 PASSED (verified) … exit 0`; `1e87ea34209ec01ed5470bbb586fbc1c61597ed2`; `l4-clean-container` PASS |
| Node runner totals | **tests 6120 · pass 5950 · fail 0 · cancelled 0 · skipped 170 · todo 0** · duration_ms 454253.989208 |
| L4 environment | `node:24-bookworm` **linux/arm64**, Node v24.24.0, user `node` (uid 1000), `CI=1`, `docker run --network none`; `[l4] user=node uid=1000 node v24.24.0 HOME=/home/node workdir=/shall-control-center; concurrency=2 timeout=120000 budget=1800` |
| Browser available in L4 | `[l4] chromium: /home/node/.cache/ms-playwright/chromium-1260/chrome-linux-arm64/chrome` (Chrome for Testing 161.0.8219.4); `SHALL_CHROME_PATH`/`CHROME_PATH` exported; `playwright-core` 1.66.1 is a root dependency |
| Reviewed head vs L4 | HEAD is 4 commits after the L4 commit; diff is only `README.md`, `docs/implementation/CURRENT_CHECKPOINT.md`, `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` → **0 test files changed** |
| Worktree at review | `pwd` / `git rev-parse --show-toplevel` = `.worktrees/worker-747-skipped-l4`; branch `swarm/l4-skip-classification`; HEAD `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae`; clean before the two new report files |

Only the two new files were added: this report and the evidence JSON. No product, test, help, pins or R01 file was modified; no push/fetch/PR; no network, credential, Keychain or live-data access.

## 2. Method and static-declaration verification

- Parsed all `﹣ <name> (<n>ms) # <reason>` lines from the log (170 lines), keeping log order, name, duration and reason.
- Mapped every name to its declaring test file (`apps/**/*.test.js` + `packages/**/*.test.js`, 707 files). 168 names map to one file; one name occurs twice in the log and is declared identically in **both** `v64-multiwindow.test.js` and `v64-multiwindow2.test.js` (L4S-082 / L4S-083). Result: **119 distinct files** (167 entries in `apps/local-runtime/test`, 3 in `packages/*/test`).
- Read the declaration and skip gate in source for all 170 entries: **167 use a `test(..., { skip: … })` option** (inline expression or a const defined at module top), **3 use in-body `t.skip(...)`** (L4S-148, L4S-168, L4S-169). **0 use `skip: true`; 0 are quarantined / intentionally disabled / flaky-disabled; 0 timed out.**
- Three log reasons are bare `# SKIP` (L4S-079, L4S-105, L4S-120); their source still carries explicit platform/tool conditions: respectively `process.platform !== 'darwin' || !existsSync('/usr/bin/iconutil')`, same with `/usr/bin/sips`, and `process.platform !== 'darwin'`.
- Resolved each skip const through its definition chain to concrete `SHALL_*` env names, platform checks or tool existence checks; these are the `envDependency` / `platformDependency` / `toolDependency` fields in the JSON. `SHALL_PLAYWRIGHT_CORE_PATH` appears as an **optional** path override on 86 browser tests (not required if `playwright-core` resolves from the repo root); it is in `optionalEnv`, not `envDependency`.
- Classification definitions: **reasonCategory** = gate class. **securityRelevant** = the skipped assertions guard a security/safety/trust/data-integrity control. **releaseRelevant** = the test guards a shipping release artifact/path (install, update, packaging, migration, release provenance, deploy) or is an explicitly named release-acceptance/performance target. Both are judgment calls from test name + header + skip source, not a line-by-line assertion audit. **owner** = inferred subsystem workstream from the test file/task prefix; the repo has **no CODEOWNERS** at this head, so no owner is confirmed.
- Nothing was executed: read-only review, the worktree has no `node_modules`, and the delegation forbids broad side effects.

## 3. Headline counts

### 3.1 By skip-reason category (exact)

| Reason category | Count | % of 170 | Gate meaning |
| --- | ---: | ---: | --- |
| `optin_browser_e2e` — Opt-in — live Chromium/browser E2E | **94** | 55.3% | SHALL_* opt-in env unset; real Chromium/Playwright. Chromium already installed & SHALL_CHROME_PATH set in L4 — env opt-in is the sole gate. |
| `platform_non_darwin` — Platform — non-darwin (macOS-only gate) | **54** | 31.8% | Skip resolves from `process.platform !== 'darwin'` (or IS_DARWIN && HAS_TOOLS). Linux L4 cannot run; eligible on macOS with named toolchain. |
| `optin_runtime_integration` — Opt-in — runtime integration (HTTP/SQLite/loopback, non-browser) | **7** | 4.1% | SHALL_* opt-in env unset; non-browser real runtime/HTTP/SQLite/loopback integration on temp data. |
| `optin_benchmark_perf_stress` — Opt-in — benchmark / performance / stress / acceptance | **5** | 2.9% | SHALL_* opt-in env unset; benchmark, performance, stress or 10-prompt acceptance exercise. |
| `env_missing_tool_dependency` — Environment — missing local tool/cache/submodule | **5** | 2.9% | Not platform-only or opt-in: missing local swiftc / Godot / vendor/cezar submodule / Node win-x64 zip cache. |
| `optin_live_model` — Opt-in — live local model (Ollama) | **2** | 1.2% | SHALL_* opt-in env unset; requires locally installed Ollama qwen2.5:0.5b. |
| `optin_packaged_native` — Opt-in — packaged native app | **1** | 0.6% | SHALL_V64_APP_BUNDLE_E2E=1 unset; needs a packaged macOS .app copy. |
| `optin_network_windows_build` — Opt-in — network Windows package build | **1** | 0.6% | SHALL_WINDOWS_PACKAGE_E2E=1 unset; test text explicitly calls this a network/npm build (not offline). |
| `optin_playwright_probe` — Opt-in — explicit Playwright path probe | **1** | 0.6% | Needs explicit SHALL_V65_PLAYWRIGHT_CORE_PATH + SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH; in-body t.skip. |
| **Total** | **170** | **100%** | |

Macro view: **opt-in-gated 111** (94 browser + 7 runtime integration + 5 benchmark/perf/stress + 2 live model + 1 packaged native + 1 network Windows build + 1 Playwright probe), **non-darwin platform-gated 54**, **missing-tool/cache/submodule 5**. Inside the 54 platform entries, 2 also need an opt-in env on macOS: L4S-077 (`SHALL_V64_CHANNEL_ISOLATION=1`) and L4S-095 (`SHALL_V64_COLD_GUI=1`).

Platform-gate decomposition (54): 17 updater integrity (`codesign`+`plutil`) · 9 installer/launcher · 8 VANTHOR deploy · 7 host-facts probe · 5 keychain · 3 icon/brand (`sips`/`iconutil`) · 2 packaging · 1 channel isolation · 1 stable cold launch · 1 native Swift host. Missing-tool (5): swiftc ×2, Node win-x64 cache ×1, `vendor/cezar` submodule ×1, Godot 4.8 ×1.

### 3.2 Security and release flags (exact)

| Flag | Count | % of 170 |
| --- | ---: | ---: |
| securityRelevant = true | **82** | 48.2% |
| releaseRelevant = true | **55** | 32.4% |
| both true | **37** | 21.8% |
| neither | **70** | — |

### 3.3 By risk domain (these are the prioritisation categories)

| riskDomain | skipped | of which securityRelevant | of which releaseRelevant |
| --- | ---: | ---: | ---: |
| `ui-correctness` | 39 | 0 | 1 |
| `install-update` | 32 | 32 | 32 |
| `auth` | 16 | 16 | 0 |
| `release-ops` | 16 | 0 | 16 |
| `help-accessibility` | 11 | 0 | 0 |
| `performance` | 9 | 0 | 1 |
| `isolation` | 9 | 9 | 0 |
| `platform-environment` | 9 | 0 | 0 |
| `data-integrity` | 8 | 8 | 0 |
| `approval-consent` | 5 | 5 | 0 |
| `release-provenance` | 4 | 4 | 4 |
| `stop-control` | 4 | 4 | 0 |
| `tooling` | 3 | 0 | 0 |
| `remote-device-trust` | 2 | 2 | 0 |
| `migration` | 1 | 1 | 1 |
| `agent-session-recovery` | 1 | 1 | 0 |
| `scheduling` | 1 | 0 | 0 |
| **Total** | **170** | **82** | **55** |

Note: `scheduling` (L4S-155) is a named priority domain but is recorded as securityRelevant=false because the skipped test is the V7 schedules UI live E2E flow; the separate owner-only schedule authz test (W745) passed in the non-skipped suite.

### 3.4 By component / module workstream

| Component workstream (inferred) | skipped |
| --- | ---: |
| `app-bundle-update` | 20 |
| `account-security` | 16 |
| `help` | 14 |
| `host-facts` | 10 |
| `installer-launcher` | 9 |
| `workspace-tree` | 8 |
| `vanthor-deploy` | 8 |
| `ux-shell` | 5 |
| `keychain` | 5 |
| `packaging-windows` | 5 |
| `release-provenance` | 4 |
| `design-tokens-a11y` | 4 |
| `backup-restore` | 4 |
| `stop-control` | 4 |
| `brand-icons` | 4 |
| `steer` | 3 |
| `model-management` | 3 |
| `native-host` | 3 |
| `sharing-isolation` | 3 |
| `goals-queue-ui` | 3 |
| `rich-responses` | 3 |
| `mobile-remote` | 3 |
| `perf-stress` | 3 |
| `tooling` | 3 |
| `plugin-health` | 2 |
| `context-quality` | 2 |
| `project-health` | 2 |
| `power-recovery` | 2 |
| `product-proof` | 1 |
| `capture` | 1 |
| `channel-isolation` | 1 |
| `outbox` | 1 |
| `owner-migration` | 1 |
| `repair` | 1 |
| `restart-recovery` | 1 |
| `live-ui-shell` | 1 |
| `settings-ui` | 1 |
| `approvals` | 1 |
| `controls` | 1 |
| `mission-control` | 1 |
| `qualification` | 1 |
| `routing-ui` | 1 |
| `schedules` | 1 |

Top skipped files: `v64-app-bundle-updater.test.js` 10 · `v63-installer.test.js` 9 · `vanthor-about-deploy.test.js` 9 · `v64-updater-cli.test.js` 7 · `v10-r02-account-security-*.test.js` 12 across 3 files · `v7-a1-06-workspace-tree-dnd-rtl-validation.test.js` 4. Full per-entry mapping is in the JSON `items[].file` + `line`.

## 4. Top 10 prioritized risks

Ranking: security/data-integrity/release-consequence first, then gap size and whether the default suite leaves the same path unverified. IDs are the evidence JSON `id` values (all `L4S-nnn`).

| Rank | Risk group | IDs | Count | S | R |
| ---: | --- | --- | ---: | :---: | :---: |
| 1 | App-bundle update integrity: updater prototype + CLI | L4S-064, L4S-065, L4S-066, L4S-067, L4S-068, L4S-069, L4S-070, L4S-071, L4S-072, L4S-073, L4S-097, L4S-098, L4S-099, L4S-100, L4S-101, L4S-102, L4S-103 | 17 | ✅ | ✅ |
| 2 | Installer + launcher safety (V6.3) | L4S-053, L4S-054, L4S-055, L4S-056, L4S-057, L4S-058, L4S-059, L4S-060, L4S-061 | 9 | ✅ | ✅ |
| 3 | Keychain credential isolation & vault contract | L4S-062, L4S-080, L4S-113, L4S-114, L4S-117 | 5 | ✅ | — |
| 4 | Account security / revoke-delete-terminal UI E2E | L4S-027, L4S-028, L4S-029, L4S-030, L4S-031, L4S-032, L4S-033, L4S-034, L4S-035, L4S-036, L4S-037, L4S-038 | 12 | ✅ | — |
| 5 | Encrypted backup/restore drill, real restore receipts, sealed restored-runtime manifest | L4S-039, L4S-040, L4S-041 | 3 | ✅ | — |
| 6 | Stop control + emergency controls live E2E | L4S-045, L4S-046, L4S-047, L4S-078 | 4 | ✅ | — |
| 7 | Release provenance anti-forgery UI + packaged adapter | L4S-013, L4S-014, L4S-015, L4S-026 | 4 | ✅ | ✅ |
| 8 | Restart recovery E2E (agent-session recovery) | L4S-092 | 1 | ✅ | — |
| 9 | Remote-device trust & remote approval path E2E | L4S-139, L4S-140, L4S-153 | 3 | ✅ | — |
| 10 | Owner migration E2E + Schedules UI E2E | L4S-086, L4S-155 | 2 | ✅ | ✅ |

### 1. App-bundle update integrity: updater prototype + CLI — 17 skipped

- **Why it is high risk:** Tampered/unsigned/wrong-version/symlink escape, consent planDigest, explicit+automatic rollback, signature verify, CLI --confirm are all skipped in Linux L4 (gate IS_DARWIN && HAS_TOOLS: /usr/bin/codesign + /usr/bin/plutil).
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: preview refuses targets in app-bundle/framework/signed areas; D08 content-update temp-dir path; C09/C10/C11 evaluator refuses unsigned/cross-signed/stale evidence.
- **Resolution:** macOS darwin lane with codesign + plutil; node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-updater.test.js and v64-updater-cli.test.js. Adjacent opt-in: L4S-063, L4S-075, L4S-104.

### 2. Installer + launcher safety (V6.3) — 9 skipped

- **Why it is high risk:** Shell-injection value rejection without evaluation, legacy %q/ANSI-C quoting, foreign-identity reinstall refusal, backup retention, bounded health check and no-browser-on-error are all skipped on non-darwin.
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: V6.3 launcher/installer bundle-root safe-install contract; native AppKit host integration; channel isolation contract; launcher-host loopback auth/validation.
- **Resolution:** Run on macOS (darwin) with node --test --test-reporter=spec apps/local-runtime/test/v63-installer.test.js (no opt-in env).

### 3. Keychain credential isolation & vault contract — 5 skipped

- **Why it is high risk:** Distinct Keychain services/items per userKey+channel/Stable-vs-Development, full vault contract, store round-trip and plugin-connection credential bundle never ran (macOS Security framework + /usr/bin/security).
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: resolveKeychainChannel selection; createApp passes channel to vault factory; keychain security status mapping; channel launcher contract.
- **Resolution:** Run on macOS (darwin) with /usr/bin/security and swiftc (Xcode CLT); no opt-in env.

### 4. Account security / revoke-delete-terminal UI E2E — 12 skipped

- **Why it is high risk:** Live Chromium asserts grant→withdraw→re-grant consent, stale-409 refresh+explicit reconfirm, recent-auth-required guidance, revoke/delete terminal signed-out states, non-owner zero requests, focus return and AR RTL. Default run covers only static/VM/API pieces.
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: SW-592 UI card/no-auto-submit; SW-592 Settings click delegation; SW-604 VM AR/RTL; SW-613 static (no public path, server-derived terminal fields, revoked delete refused).
- **Resolution:** SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 (L4S-027..030), SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 (031..034), SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 (035..038) + node --test --test-reporter=spec <file>. Chromium present in L4 image.

### 5. Encrypted backup/restore drill, real restore receipts, sealed restored-runtime manifest — 3 skipped

- **Why it is high risk:** Wrong passphrase/archive tamper/epoch gate/staged restore, tamper and negative controls against real isolatedRestoreService receipts, and sealed manifest target binding all skipped (opt-in env unset).
- **Default-suite coverage that still passed (examples from the same L4 log):** Default suite has many passing backup/restore/migration/manifest tests; these 3 are the independent real-runtime drill/evidence tests.
- **Resolution:** SHALL_V10_R02_BACKUP_DRILL=1 / SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 / SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 + node --test --test-reporter=spec <file> (temp/loopback; no network per headers).

### 6. Stop control + emergency controls live E2E — 4 skipped

- **Why it is high risk:** Live Chromium/a11y flows for pause/emergency, unresolved-effect blocks resume, fresh digest-bound resume, owner-only and keyboard/RTL; emergency GUI with real scheduler gate.
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: stop control UI static and on-demand; pause/cancel/resume/emergency exact-body+step-up tests; fail-closed 403/503; non-owner sends no request; pure a11y checker.
- **Resolution:** SHALL_V10_STOP_CONTROL_HELP_E2E=1 / SHALL_V10_STOP_UI_A11Y=1 / SHALL_V10_STOP_CONTROL_UI_E2E=1 / SHALL_V64_EMERGENCY_E2E=1 + node --test --test-reporter=spec <file>.

### 7. Release provenance anti-forgery UI + packaged adapter — 4 skipped

- **Why it is high risk:** Owner-on-demand GET only/no pre-click request, source checkout Unknown honesty, 8 checks/7 remedies, forged nested report plus other forged classes rejected, 503 clears stale; packaged adapter tamper/source-checkout controls.
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: Release provenance UI static source contract; on-demand pinned-load tests; loading not optimistic; fails closed 401/403/404/500/non-owner; About link focus.
- **Resolution:** SHALL_V10_P010_RELEASE_UI_VALIDATION=1 / SHALL_V10_P010_RELEASE_UI_E2E=1 / SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1 / SHALL_V10_PACKAGED_RELEASE_ADAPTER=1 + node --test --test-reporter=spec <file>.

### 8. Restart recovery E2E (agent-session recovery) — 1 skipped

- **Why it is high risk:** Real child processes: graceful restart then SIGKILL lease recovery, sendNowNext order, paused-goal hold+resume, provider/auth persistence. Only cheap static seam assertions run by default.
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: V6.4/V6.5 restart recovery static seams; persisted awaitingUnload crash recovery; SIGKILL process-loss lease recovery; many lease tests.
- **Resolution:** SHALL_V64_RESTART_RECOVERY_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js (temp/loopback child processes).

### 9. Remote-device trust & remote approval path E2E — 3 skipped

- **Why it is high risk:** Mobile transport claim→desktop confirm→paired session→prompt receipt→offline queue→emergency stop→revoke; Remote Control UI with real routes; mobile command inbox Execute-once confirmation.
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: mobile command inbox owner-only list/execute/reject; active-submit_prompts/expiry and cross-device isolation; rate limit/replay/restart; remote boundary deny sinks.
- **Resolution:** SHALL_V7_MOBILE_E2E=1 / SHALL_V7_REMOTE_UI_E2E=1 / SHALL_V7_MOBILE_COMMANDS_E2E=1 + node --test --test-reporter=spec <file> (loopback, 390x844 phone context).

### 10. Owner migration E2E + Schedules UI E2E — 2 skipped

- **Why it is high risk:** Owner migration ticket→link→sign-in→rollback live flow, and V7 schedules real-route UI live E2E, both opt-in Chromium.
- **Default-suite coverage that still passed (examples from the same L4 log):** Passing non-skipped examples: owner migration API preview/owner-proof/confirm/idempotent link/collision fail-closed/explicit owner-only rollback; 139 schedule-related tests pass incl. W745 schedule owner-only authz.
- **Resolution:** SHALL_V64_MIGRATION_E2E=1 / SHALL_V7_SCHEDULES_UI_E2E=1 + node --test --test-reporter=spec <file>.

**Next in the queue (not top 10):** approvals UI live (`L4S-133`); updates apply + bundle UI (`L4S-104`, `L4S-075`); context backup UI (`L4S-134`); workspace-tree UI/DnD E2E (`L4S-125`–`L4S-132`, 8); live host-facts/readiness (`L4S-120`, `L4S-142`–`L4S-149`, 9); UX/responsive/a11y (`L4S-048`–`L4S-052`, `L4S-108`, `L4S-167`, etc.).

## 5. What the default suite does still cover

The skipped set is not the only coverage. The same L4 log contains non-skipped **passing** static/VM/API checks for the top risk areas (examples, quoted from log `✔` lines):

| Area | Passing default-run evidence (example) |
| --- | --- |
| Account security | `SW-592 UI: Account security card renders … no auto-submit`; `SW-604 VM Arabic/RTL … localized`; `SW-613 static: no account-security public path, terminal fields server-derived, revoked delete refused` |
| Stop control | `Stop control UI static …`; `Stop control pause/cancel/resume/emergency … exact request body + step-up confirmation`; `Stop control fails closed: 403 hides the whole owner card; 503 corrupt …`; `V10 Stop Control a11y — pure checker` |
| Release provenance | `Release provenance UI static …`; `Release provenance is on demand …`; `Release provenance fails closed on 401/403/404/500 …`; `Release provenance loading is not optimistic …` |
| Keychain | `resolveKeychainChannel …`; `createApp resolves the Keychain channel and passes it to the connection vault factory`; `Security status mapping … keychain_denied` |
| Installer/launcher | `V6.3 launcher and installer encode the bundle-root fix and safe install contract`; `launcher-host config validation and bearer authorization are strict`; `V6.4 channel isolation contract …` |
| Update/install | `preview refuses candidate targets inside app-bundle / framework / signed areas`; `D08 real engine temp dir … content install still runs check → preview → consent → apply`; `C09/C10/C11 evaluator refuses unsigned, cross-signed and stale evidence` |
| Restore/backup | Many non-skipped backup/restore/migration tests passed; `V6.4 owner migration: … fail closed`, `… owner-only rollback` |
| Restart recovery | `V6.4/V6.5 restart recovery seams (static)`; `restart recovers a persisted awaitingUnload …`; `process_loss_during_write: SIGKILL … reopens recovers the lease` |
| Mobile/remote | `V7 mobile command inbox: owner-only list, Execute once creates one real prompt + receipt`; `… cross-device ids are isolated`; `V7.1 remote boundary sinks: a deny rule blocks remote-control pairing steps and revocations` |
| Schedules/migration | `V7.1 P0-09 independent validation: all stop-control routes are owner-only`; `W745 … non-owner update/pause/resume/skip/delete are 403 schedules/owner-only`; `V6.4 owner migration: loopback-verified owner identity, owner proof, explicit confirm and idempotent link` |

So the gap is **live/real-OS/real-browser acceptance of already unit-tested behavior**, not total absence of coverage — except the **macOS-only updater/keychain/installer/deploy** paths, which have no equivalent real execution in the Linux L4 lane.

## 6. Environment dependency, offline runnability, enablement

### 6.1 What is already present vs missing

- **L4 image already has Chromium** (Chrome for Testing 161.0.8219.4 at `/home/node/.cache/ms-playwright/chromium-1260/chrome-linux-arm64/chrome`; `SHALL_CHROME_PATH`+`CHROME_PATH` set) and `playwright-core` 1.66.1. The 94 browser tests still skip because their **own `SHALL_*` env opt-in is unset** — `CHROME_PATH` is not a substitute. 86 of them accept optional `SHALL_PLAYWRIGHT_CORE_PATH` (only needed if module resolution fails).
- **L4 container is `--network none`.** The opt-in suites are written around a temp runtime, temp SQLite/dataDir, loopback IdP/HTTP and synthetic fixtures (headers sampled for account security, backup/restore, restart recovery, mobile transport explicitly say so). After opt-in, these are expected to run offline: 94 browser + 7 runtime-integration + 5 benchmark/perf/stress (with the caveats below). This is a design-level expectation — **none was executed here**.
- **Explicitly not offline / blocked by local tools:** `L4S-107` (Windows package build — network/npm required), `L4S-081`/`L4S-119` (need local Ollama qwen2.5:0.5b), `L4S-141` (needs local Ollama qwen2.5:0.5b + Godot 4.8), `L4S-170` (Godot 4.8 binary missing; `GODOT_BIN`), `L4S-106` (Node `v24.24.0` win-x64 zip not in `~/.cache/shall-windows-node/`), `L4S-168` (`vendor/cezar` submodule not initialized), `L4S-169` (needs explicit playwright-core + Chromium paths).
- **Review host:** macOS 27.0.1 arm64; `/usr/bin/swiftc`, `/usr/bin/xcrun`, `/usr/bin/iconutil`, `/usr/bin/sips`, `/usr/bin/security` all present; **no `node_modules` installed in this worktree** (so nothing could run without an install, which was out of scope). The 54 darwin gates would not skip by platform on macOS, but several need codesign/plutil, /usr/bin/security+swiftc, sips/iconutil, or swiftc. `git submodule` is empty and Godot is not present there either.

### 6.2 Enablement command pattern

```bash
# opt-in gate (run from repo root; temp/loopback only):
#   SHALL_X=1 node --test --test-reporter=spec <test-file>
#
# example: account security UI (envs differ; see table):
SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js
#
# macOS-only lane (no opt-in env for the 52 platform-only entries):
node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-updater.test.js \
  apps/local-runtime/test/v64-updater-cli.test.js apps/local-runtime/test/v63-installer.test.js
```

Per-entry `resolution` in the JSON already contains the exact env name(s) + `node --test --test-reporter=spec <file>` (and the platform/tool condition where not an opt-in). Three opt-ins also need a local prerequisite on top of the env: L4S-063 packaged .app copy; L4S-081/119 local Ollama; L4S-141 Ollama+Godot.

### 6.3 Recommended lanes (not executed in this review)

1. **macOS L4 lane** for the 54 non-darwin entries: at minimum `v63-installer.test.js`, `v64-app-bundle-updater.test.js`, `v64-updater-cli.test.js`, keychain tests, host-facts tests, `vanthor-about-deploy.test.js`. This is the only lane that closes the update/keychain/installer/deploy gap; Linux L4 cannot.
2. **Opt-in browser sweep** of the 94 Chromium entries in an isolated temp/loopback lane (the L4 image already has Chromium). Start with IDs in top-10 ranks 4, 6, 7, 9, 10; add `SHALL_PLAYWRIGHT_CORE_PATH` only if module resolution fails.
3. **Non-browser opt-in batch** (7 runtime + 5 benchmark/perf + 2 live model): run separately; restore/backup and runtime-journey tests are temp/loopback; live-model needs local Ollama; Windows build needs network and should stay separate.
4. **Tool-cache prerequisites** for the 5 env-missing entries: Xcode CLT (already on review host), populate win-x64 zip cache, init `vendor/cezar` submodule, install Godot 4.8. Do these as an explicit dependency step, not inside the read-only review.
5. Track the two files that are **both** platform and opt-in (L4S-077, L4S-095) in the macOS lane with their env set; otherwise the mac lane would still skip them.

## 7. Unknowns and limits

- **Unknown reason: 0.** Every one of the 170 log lines has a source-verified gate. Three bare `# SKIP` lines still resolve to platform/tool conditions (above).
- **Owner is unconfirmed** for all entries: the repo has no CODEOWNERS; `owner` in JSON is an inferred subsystem workstream from the test file/task prefix, not a named person or confirmed team.
- **securityRelevant / releaseRelevant are heuristic judgment** from test name + header + skip source, not an assertion-by-assertion audit (e.g. some UI/correctness suites may contain secondary authz assertions not counted).
- **No opt-in/offline run was performed.** Offline runnability is an expectation from test headers and names; L4 ran with `--network none` and all opt-ins unset. No claim is made that every opt-in test is network-free.
- **`L4S-082`/`L4S-083`** are the same test name in two files (`v64-multiwindow.test.js` and `v64-multiwindow2.test.js`); the two log lines were assigned one to each file. Both files declare the identical skipped `ShallHost.swift typechecks with swiftc` case; per-file attribution is symmetric.
- **The L4 log is not at HEAD** but 4 commits earlier; only README, CURRENT_CHECKPOINT and the R01 evidence manifest changed, **no test file changed**, so the skipped set/declarations are identical at reviewed head 4bb6d9cb.
- Some opt-in tests write evidence JSON into `reports/evidence/` by default (e.g. backup/restore headers); use the corresponding `*_EVIDENCE` env override and run from a clean checkout when enabling, to avoid touching tracked evidence. This review did not run them.

## Appendix A — all 170 skipped entries

Columns: **ID** = JSON id / log order; **gate** = required env (for opt-in) or platform/tool (for platform/env-missing); S/R = securityRelevant/releaseRelevant. Full names, file:line, skip-gate line text, reason text, optional env and exact resolution are in the JSON. Groups follow the 9 reason categories.

### A1. Opt-in — live Chromium/browser E2E — 94

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-001 | V10 H01/H05 static help export — real Chromium browser validation (opt-in) | `apps/local-runtime/test/v10-h01-help-static-browser.test.js:116` | SHALL_V10_HELP_STATIC_BROWSER=1 | — | — |
| L4S-002 | V10 Help Center a11y live — Chromium, temp runtime, loopback IdP owner, 5 openers/trap/snapshot/search/RTL/mobile/dark/motion/503/negative control | `apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js:567` | SHALL_V10_H04_HELPCENTER_A11Y=1 | — | — |
| L4S-003 | V10 H05 live — accessibility/keyboard/RTL/theming audit in real Chromium against a temp runtime | `apps/local-runtime/test/v10-h05-accessibility-audit.test.js:891` | SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 | — | — |
| L4S-007 | SW-627 live (opt-in) — real Chromium rerun of the unmodified harness at HEAD to a TEMP evidence path reproduces 1039/997/42 within the documented ±2 Git/Ollama-plugin fixture variance and never overwrites the tracked evidence | `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js:1690` | SHALL_H08_INVENTORY_VALIDATION_LIVE=1 | — | — |
| L4S-008 | V10 H08 live — rendered help-hook inventory with real Chromium, temp SQLite, temp dataDir and loopback-IdP owner sign-in | `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js:440` | SHALL_V10_HELP_UI_INVENTORY=1 | — | — |
| L4S-009 | V10 H04/H08 hooks live — real Chromium: per-control hooks, contextual ? no-action, retry/re-render, mobile 390 and w326 touch targets | `apps/local-runtime/test/v10-help-hooks-expansion.test.js:482` | SHALL_V10_HELP_HOOKS_LIVE=1 | — | — |
| L4S-010 | SW-351 H04/H08 live — remaining hooks render, disabled ? uses the .disabled entry, Escape re-finds poll-replaced openers, w343 a11y fixes hold, mobile/read-only | `apps/local-runtime/test/v10-help-hooks-remaining.test.js:499` | SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1 | — | — |
| L4S-011 | W699-SCOPE-LIVE — independent synthetic-loopback Chromium audit of contextual, scoped search, fail-closed, a11y, RTL/mobile/dark, XSS | `apps/local-runtime/test/v10-help-ui-scope-independent-live-audit.test.js:185` | SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE=1 | — | — |
| L4S-012 | V10 help UI live — real Chromium, temp runtime, loopback IdP, seeded fixture: open/F1/search/deep-link/back/contextual/RTL/mobile/fail-closed | `apps/local-runtime/test/v10-help-ui-wire.test.js:418` | SHALL_V10_HELP_UI_LIVE=1 | — | — |
| L4S-013 | V7.1 P0-10 independent Release Provenance UI validation — real Chromium + temp runtime + loopback IdP: zero release requests before owner click, one exact on-demand GET, real source-checkout Unknown/false 8 checks/7 remedies, no action controls, forged Verified rejected, 503 clears stale, non-owner no section/requests, focus/contrast/targets/dark/RTL/mobile a11y, no external network or page errors | `apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js:466` | SHALL_V10_P010_RELEASE_UI_VALIDATION=1 | S | R |
| L4S-014 | Release provenance live E2E — real temp runtime + loopback IdP + Chromium: owner source-checkout Unknown, on-demand GET only, non-owner 403/no UI, 503 fails closed, desktop/dark/RTL/mobile | `apps/local-runtime/test/v10-p010-release-provenance-ui.test.js:1058` | SHALL_V10_P010_RELEASE_UI_E2E=1 | S | R |
| L4S-015 | V7.1 P0-10 independent nested-forgery validation — real Chromium + temp runtime + loopback owner: one exact on-demand GET, real source Unknown/false 8 checks/7 remedies, W454-F1 forged nested report + other forged classes all → invalid alert / 0 badges / no stale, real recovers, pure packaged Verified accepted, non-owner zero requests, prior Release UI flow/a11y unchanged, no external network | `apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js:1255` | SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1 | S | R |
| L4S-016 | V10 P1-01 design-token conformance — real Chromium runtime light/dark surfaces, status, RTL, reduced motion, negative control | `apps/local-runtime/test/v10-p101-design-token-conformance.test.js:657` | SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1 | — | — |
| L4S-017 | SW-422 independent audit (live Chromium) — token bridge vars, palette, 9 statuses, spacing/radius, RTL, touch, motion, focus, contrast, negative control, w406 claims | `apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js:934` | SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT=1 | — | — |
| L4S-018 | V10 P1-06 canonical Plugin Health Center — real Chromium temp runtime + loopback IdP, expired/revoked/reauth/missing-expiry rows never Verified, canonical reason attrs, 5/40 dated live separation, mobile/RTL/contrast/target, no errors/external network, negative control | `apps/local-runtime/test/v10-p106-plugin-health-canonical-browser.test.js:525` | SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER=1 | — | — |
| L4S-019 | LIVE AUDIT — owner Context Quality UI: zero CQ calls before click (incl. poll), one exact GET, read-only report + real requirement honesty, real corrupt-state 503 clears stale, forged payloads rejected, observer gets 0 requests/no DOM, focus/contrast/targets/a11y, dark/RTL/mobile, no external network, negative controls | `apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js:358` | SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1 | — | — |
| L4S-020 | Context Quality live E2E — real temp runtime + loopback IdP + Chromium: owner on-demand GET renders report/provenance/routes/limitations, no auto-apply, 401/403/405 authz, 503 clears, dark/RTL/mobile | `apps/local-runtime/test/v10-p108-context-quality-ui.test.js:1465` | SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E=1 | — | — |
| L4S-021 | LIVE AUDIT — owner Project Health UI: 0 requests before selection/click (incl. one 15 s poll), selection alone 0, exactly one zero-input GET for the listed id, real report/provenance/unknowns/limitations with 0 action controls, fresh wrong-project/dishonest payloads refused, real 503 clears and recovers, non-owner blocked with 0 requests, focus/contrast/a11y, dark/RTL/mobile, no external/errors, negative controls | `apps/local-runtime/test/v10-p108-project-health-ui-validation.test.js:414` | SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION=1 | — | — |
| L4S-022 | Project Health live E2E — real temp runtime + loopback IdP + Chromium: owner selects a real listed project, GET renders report/provenance/unknowns, observer/foreign authz, real 503 clears, dark/RTL/mobile | `apps/local-runtime/test/v10-p108-project-health-ui.test.js:1944` | SHALL_V10_P108_PROJECT_HEALTH_UI_E2E=1 | — | — |
| L4S-023 | V10 SW-566 product proof — durable context journey (real createApp + temp SQLite + loopback IdP + real HTTP + live Context Quality UI + restart + rollback) | `apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js:384` | SHALL_V10_PRODUCT_PROOF_JOURNEY=1 | S | — |
| L4S-024 | W620 Power Recovery UI live E2E — real Chromium, temp createApp, owner sign-in, EN 1440/390 + Arabic RTL, one GET on open, no polling, no action controls | `apps/local-runtime/test/v10-pwr-readonly-ui.test.js:670` | SHALL_V10_PWR_UI_E2E=1 | — | — |
| L4S-025 | W629 Chromium E2E: My Devices panel read-only, only Refresh, one GET on open, no polling, EN/AR RTL 1440+390 no overflow, Intel MacBookPro16,1 untested | `apps/local-runtime/test/v10-pwr-readonly-wiring-validation.test.js:977` | SHALL_W629_PWR_UI_E2E=1 | — | — |
| L4S-027 | SW-592 UI live Chromium: status → grant → withdraw → re-grant, stale-state refresh + reconfirm, recent-auth guidance; request bodies carry only confirm/expectedRevision/commandId | `apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js:217` | SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 | S | — |
| L4S-028 | SW-604 UI live Chromium (W598-F1 fixed): terminal Revoke account and Delete account each require the confirmation dialog and land on the localized signed-out terminal screen with sign-in disabled and no dead Delete | `apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js:364` | SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 | S | — |
| L4S-029 | SW-604 live Chromium Arabic/RTL: Account security card+dialog and Steer button/dialog/notice are Arabic under dir=rtl, guidance keeps dir=auto, and revoke ends in the localized terminal signed-out state | `apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js:428` | SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 | S | — |
| L4S-030 | W590-F1 live Chromium: after a successful Steer confirm and queue rerender, focus lands on the new Steer button (not BODY); Escape and Cancel still return focus | `apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js:547` | SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 | S | — |
| L4S-031 | SW-598 Chromium owner Settings: owner GET only on open (no poll), explicit dialog (no auto-submit), only confirm/expectedRevision/commandId, stale refresh no auto-retry, server-only epochs, focus restore, reauth guidance | `apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js:1027` | SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 | S | — |
| L4S-032 | SW-598 Chromium non-owner Settings: the owner-only card renders a blocked owner-only note and sends zero account-security requests | `apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js:1247` | SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 | S | — |
| L4S-033 | SW-604 Chromium terminal (W598-F1 fixed): revoke shows the terminal signed-out landing with sign-in disabled, no dead Delete, no Owner-only error, and no further account-security polling | `apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js:1295` | SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 | S | — |
| L4S-034 | W590-F1 Chromium: after a successful Steer confirm and queue rerender focus lands on the new Steer button (not BODY, not the detached old button); Escape and Keep-without-steering return focus and send nothing | `apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js:1384` | SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 | S | — |
| L4S-035 | SW-613 Chromium EN: revoke terminal landing — disabled sign-in, no action buttons/dead Delete/Owner-only, no further account-security polling, reload keeps terminal at 1440 and 390 | `apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js:789` | SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 | S | — |
| L4S-036 | SW-613 Chromium EN: delete directly from non-terminal works through the dialog and shows a localized terminal signed-out landing at 1440 and 390; reload keeps terminal; no dead action | `apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js:941` | SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 | S | — |
| L4S-037 | SW-613 Chromium Arabic/RTL: localized account-security card/dialogs with keyboard focus, localized Steer button/dialog/dir=auto guidance/notice/focus, Arabic revoke terminal landing at 1440 and 390 with reload | `apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js:1022` | SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 | S | — |
| L4S-038 | SW-613 Chromium Arabic/RTL: direct delete from non-terminal shows the localized Arabic terminal signed-out landing at 1440 and 390; reload keeps it; sign-in disabled; no action buttons | `apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js:1249` | SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 | S | — |
| L4S-042 | V10 R05 Steer UI live Chromium: visible queued control, explicit confirm, real revision conflict + Reload, Escape focus return | `apps/local-runtime/test/v10-r05-steer-browser-e2e.test.js:88` | SHALL_V10_R05_STEER_E2E=1 | S | — |
| L4S-043 | V10 R05 steer validation w590 browser: visible only queued/waiting, disabled confirm, real 409 + Reload, Stop preserved, Escape focus | `apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js:848` | SHALL_V10_R05_W590_BROWSER=1 | S | — |
| L4S-045 | SW-388 H04/H08 live — real Chromium/loopback IdP/gated worker: Stop Control hooks, read-only Help, disabled/blocked help, modal refusal, mobile/RTL/keyboard | `apps/local-runtime/test/v10-stop-control-help-hooks.test.js:434` | SHALL_V10_STOP_CONTROL_HELP_E2E=1 | S | — |
| L4S-046 | V10 Stop Control live — real Chromium + temp runtime + loopback IdP + synthetic gated prompt: a11y/keyboard/dialog/errors/RTL/repaint audit (read-only) | `apps/local-runtime/test/v10-stop-control-ui-a11y.test.js:634` | SHALL_V10_STOP_UI_A11Y=1 | S | — |
| L4S-047 | V10 stop-control UI live E2E — real Chromium + temp runtime + loopback IdP + synthetic gated prompt: pause, emergency, unresolved effect blocks resume, fresh digest-bound resume, owner-only | `apps/local-runtime/test/v10-stop-control-ui-live-e2e.test.js:168` | SHALL_V10_STOP_CONTROL_UI_E2E=1 | S | — |
| L4S-048 | UX-LIVE-EVIDENCE — authenticated loopback Chromium: persisted tree search/selection/safe move, single-home Goal + inline Steer, stable rich table/list/RTL, responsive light/dark EN/AR | `apps/local-runtime/test/v10-ux-live-evidence.test.js:128` | SHALL_V10_UX_LIVE_EVIDENCE=1 | — | — |
| L4S-049 | UX-MOBILE-POLISH live: authenticated 390px synthetic shell — compact topbar, composer labels and RTL chip ordering | `apps/local-runtime/test/v10-ux-mobile-polish.test.js:174` | SHALL_V10_UX_MOBILE_POLISH=1 | — | — |
| L4S-050 | UX independent audit: opt-in Chromium re-measures focus, color-scheme, context panel and the residual under-44 touch targets | `apps/local-runtime/test/v10-ux-responsive-shell-independent-audit.test.js:497` | SHALL_V10_UX_INDEPENDENT_BROWSER=1 | — | — |
| L4S-051 | UX responsive shell: static-fixture Chromium checks (390/360/320, 640x400 zoom, light/dark, ar RTL, reduced motion, focus, touch, statuses) | `apps/local-runtime/test/v10-ux-responsive-shell.test.js:239` | SHALL_V10_UX_RESPONSIVE_BROWSER=1 | — | — |
| L4S-052 | V10 UX-RICH live Chromium: streamed list keeps its block id, Original choice and focus | `apps/local-runtime/test/v10-ux-rich-responses-browser.test.js:57` | SHALL_V10_UX_RICH_E2E=1 | — | — |
| L4S-074 | V6.4 A08 live E2E — real Chromium + temp auth runtime + loopback IdP two accounts: lock → reload → overlay → reauth; sessions revoke; sign out everywhere | `apps/local-runtime/test/v64-auth-ui-reload.test.js:750` | SHALL_V64_AUTH_UI_E2E=1 | S | — |
| L4S-075 | D08 live Chromium: real GET /api/v1/updates/status makes Settings open immediately app-bundle-blocked — banner + Check disabled, no Preview/Install control, 0 check/preview/apply POSTs | `apps/local-runtime/test/v64-bundle-ui.test.js:831` | SHALL_V64_BUNDLE_UI_E2E=1 | S | R |
| L4S-076 | V6.4 capture live E2E — real headless Chromium, temp runtime/SQLite through 0065, loopback IdP, consent/refusal/audit | `apps/local-runtime/test/v64-capture-live-e2e.test.js:220` | SHALL_V64_CAPTURE_E2E=1 | S | — |
| L4S-078 | V6.4 emergency controls live E2E — real headless Chromium, real routes, real scheduler gate | `apps/local-runtime/test/v64-emergency-e2e.test.js:172` | SHALL_V64_EMERGENCY_E2E=1 | S | — |
| L4S-084 | V6.4 recipient my-shares live E2E — real Chromium + temp auth-gated runtime + two-account Shared with me | `apps/local-runtime/test/v64-myshares-live-e2e.test.js:168` | SHALL_V64_MYSHARES_E2E=1 | S | — |
| L4S-085 | V6.4 O01 live E2E — real Chromium + temp auth runtime + loopback IdP owner: online send → offline enqueue → reconnect delivery → conflict/failed decisions | `apps/local-runtime/test/v64-outbox-live-e2e.test.js:120` | SHALL_V64_OUTBOX_E2E=1 | S | — |
| L4S-086 | V6.4 owner migration live E2E — real Chromium + temp auth-gated runtime + loopback IdP ticket → link → sign-in → rollback | `apps/local-runtime/test/v64-owner-migration-live-e2e.test.js:179` | SHALL_V64_MIGRATION_E2E=1 | S | R |
| L4S-089 | V6.4 D3 provider connections UI live E2E — two org owners, real Chromium, temp runtime + SQLite 0065 + loopback IdP/OAuth + injected vault | `apps/local-runtime/test/v64-provider-ui-live-e2e.test.js:396` | SHALL_V64_PROVIDER_UI_E2E=1 | S | — |
| L4S-090 | V6.4 repair live E2E — real headless Chromium preview → 409 conflict → confirmed apply → verified filesystem | `apps/local-runtime/test/v64-repair-live-e2e.test.js:140` | SHALL_V64_REPAIR_E2E=1 | S | — |
| L4S-093 | V6.4 shares live E2E — real Chromium + temp auth-gated runtime + two-account share/revoke | `apps/local-runtime/test/v64-shares-live-e2e.test.js:172` | SHALL_V64_SHARES_E2E=1 | S | — |
| L4S-094 | V6.5 A05 similar names LIVE: two Chromium contexts keep sidebar/search/backlog/draft data separate | `apps/local-runtime/test/v64-simname-isolation.test.js:1739` | SHALL_V64_SIMNAME_E2E=1 | S | — |
| L4S-096 | V6.4 A07 live E2E — real Chromium + temp runtime/DB/auth + loopback IdP two accounts + real scheduler blocking worker: switch account mid-stream | `apps/local-runtime/test/v64-switch-live-e2e.test.js:363` | SHALL_V64_SWITCH_E2E=1 | S | — |
| L4S-104 | V6.4 §8 updates apply + rollback E2E — real headless Chromium, temp runtime and managed install | `apps/local-runtime/test/v64-updates-apply-e2e.test.js:217` | SHALL_V64_UPDATES_E2E=1 | S | R |
| L4S-108 | V6.5 §8 accessibility matrix — headless Chromium, 7 viewports × light/dark × en/ar | `apps/local-runtime/test/v65-a11y-matrix.test.js:600` | SHALL_V65_A11Y_E2E=1 | — | — |
| L4S-109 | V6.5 connections live E2E — real Chromium + gated loopback auth IdP + gated loopback OAuth provider | `apps/local-runtime/test/v65-connections-live-e2e.test.js:271` | SHALL_V65_CONNECTIONS_E2E=1 | S | — |
| L4S-110 | V6.5 draft live E2E — real Chromium + loopback IdP + deterministic worker: draft retention + transcript boundaries | `apps/local-runtime/test/v65-draft-live-e2e.test.js:183` | SHALL_V65_DRAFT_LIVE_E2E=1 | — | — |
| L4S-111 | V6.5 Goals lifecycle browser E2E — real Chromium + isolated runtime + temp SQLite | `apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js:69` | SHALL_V65_GOALS_LIFECYCLE_E2E=1 | — | — |
| L4S-112 | V6.5 plugin icons live E2E — real headless Chromium on the full /v3 shell | `apps/local-runtime/test/v65-icon-live-e2e.test.js:67` | SHALL_V65_ICON_E2E=1 | — | — |
| L4S-115 | V6.5 live UI E2E — real headless Chromium against an isolated temp runtime | `apps/local-runtime/test/v65-live-ui-e2e.test.js:73` | SHALL_V65_LIVE_UI_E2E=1 | — | — |
| L4S-116 | V6.5 models marketplace live E2E — signed-in Chromium: auto-detect, toggle + selector, curated install progress, desktop + mobile | `apps/local-runtime/test/v65-models-live-e2e.test.js:116` | SHALL_V65_MODELS_MARKETPLACE_E2E=1 | — | — |
| L4S-118 | V6.5 inline queue browser E2E — real Chromium + isolated runtime + real scheduler + deterministic worker | `apps/local-runtime/test/v65-queue-browser-e2e.test.js:126` | SHALL_V65_QUEUE_E2E=1 | — | — |
| L4S-121 | V6.5 settings UX live E2E — real Chromium + temp runtime + loopback IdP signed in | `apps/local-runtime/test/v65-settings-live-e2e.test.js:125` | SHALL_V65_SETTINGS_UX_E2E=1 | — | — |
| L4S-122 | SW-594 live Chromium: independent /v3 validation of rich responses live wiring | `apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js:486` | SHALL_V7_A1_06_RICH_VALIDATION_E2E=1 | — | — |
| L4S-123 | SW-586 live Chromium: rich responses wired by default (stream/history/restart, toggle, copy/export, bidi, layout) | `apps/local-runtime/test/v7-a1-06-rich-live-wiring-browser.test.js:67` | SHALL_V7_A1_06_RICH_LIVE_E2E=1 | — | — |
| L4S-124 | SW-596 W594-F2 live Chromium — streaming patch preserves the exact scrolled-up scrollTop while a bottom reader is still followed | `apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js:186` | SHALL_V7_A1_06_SCROLL_E2E=1 | — | — |
| L4S-125 | SW-610 live Chromium: tree pointer DnD (reorder, hover-expand inside, pin reorder/unpin, invalid cycle/duplicate, 409 rollback, cross-scope preview + keep) | `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js:162` | SHALL_W610_WORKSPACE_TREE_DND_RTL=1 | — | — |
| L4S-126 | SW-610 live Chromium Arabic/RTL: tree chrome/smart views/status/menu/dialog are Arabic under dir=rtl at 1440 and 390 with no horizontal overflow, RTL drag works | `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js:391` | SHALL_W610_WORKSPACE_TREE_DND_RTL=1 | — | — |
| L4S-127 | SW-615 live Chromium: pointer DnD preview -> inside, project + repo reorder, cycle/duplicate/archived refusals, 409 optimistic rollback (focus+aria-live), cross-scope preview needs keep | `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js:524` | SHALL_W615_WORKSPACE_TREE_DND_RTL=1 | — | — |
| L4S-128 | SW-615 live Chromium: pin drag reorder + unpin persist across reload (localStorage + server pinned flag); keyboard Shift+F10 -> Move to -> dialog -> impact preview moves without pointer | `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js:831` | SHALL_W615_WORKSPACE_TREE_DND_RTL=1 | — | — |
| L4S-129 | SW-615 live Chromium Arabic/RTL: no reload switch, every tree chrome label Arabic (text + aria), menu/move/impact/text/appearance dialogs fit 1440 and 390, no overflow, mirrored drawer, RTL project + mirrored pin drag | `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js:959` | SHALL_W615_WORKSPACE_TREE_DND_RTL=1 | — | — |
| L4S-130 | SW-616 live Chromium fixes: W615-F1 equal-position before AND after drops respect the indicator; W615-F2 repo cannot reparent across projects (indicator invalid, 0 writes, canonical ownership + route stay consistent); W615-F3 no stale menu after Move dialog Escape | `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js:1243` | SHALL_W615_WORKSPACE_TREE_DND_RTL=1 | — | — |
| L4S-131 | V7-A1-06 validation: live Chromium — menus (ellipsis/right-click/keyboard/long-press), statuses, counts, send guard, restore, 390/360 | `apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js:839` | SHALL_W591_WORKSPACE_TREE_UI=1 | — | — |
| L4S-132 | V7-A1-06 live Chromium: workspace tree journey (expand, menu, keyboard, create, impact keep, archive, restore) + widths | `apps/local-runtime/test/v7-a1-06-workspace-tree-ui-live-e2e.test.js:50` | SHALL_V7_WORKSPACE_TREE_UI_E2E=1 | — | — |
| L4S-133 | V7 approvals UI live E2E — real Chromium + temp runtime + loopback IdP + real approval/Mission routes | `apps/local-runtime/test/v7-approvals-ui-live-e2e.test.js:101` | SHALL_V7_APPROVALS_UI_E2E=1 | S | — |
| L4S-134 | V7 Data & Memory live E2E — Chromium + temp runtime + loopback IdP + real w221 context/backup routes | `apps/local-runtime/test/v7-context-backup-ui-live-e2e.test.js:107` | SHALL_V7_CONTEXT_BACKUP_UI_E2E=1 | S | — |
| L4S-135 | V7 Controls live E2E — real Chromium + temp runtime + loopback IdP + real w215 routes | `apps/local-runtime/test/v7-controls-live-e2e.test.js:103` | SHALL_V7_CONTROLS_UI_E2E=1 | — | — |
| L4S-136 | opt-in live Chromium help audit (EN/AR search, deep links, RTL, keyboard, 360/390, contextual triggers) | `apps/local-runtime/test/v7-help-independent-review.test.js:396` | SHALL_W607_HELP_REVIEW_LIVE=1 | — | — |
| L4S-137 | SW-614 Chromium (opt-in) — Arabic terminal revoke: heading focus + role=alert announcement, Arabic help label, /auth/me terminal cookie retained, reload keeps terminal | `apps/local-runtime/test/v7-help-s614-live-embeds-terminal-lows.test.js:388` | SHALL_V7_HELP_S614_E2E=1 | — | — |
| L4S-138 | V7 Mission Control live E2E — real Chromium + temp runtime + loopback IdP + real w223 routes | `apps/local-runtime/test/v7-mission-ui-live-e2e.test.js:109` | SHALL_V7_MISSION_UI_E2E=1 | — | — |
| L4S-139 | V7 mobile command inbox live E2E — owner Settings Command inbox: select project → Execute once confirm → prompt + receipt; Reject with reason → rejected, no prompt | `apps/local-runtime/test/v7-mobile-commands-live-e2e.test.js:142` | SHALL_V7_MOBILE_COMMANDS_E2E=1 | S | — |
| L4S-140 | V7 mobile transport live E2E — 390×844 phone page: claim → desktop confirm → paired session → prompt receipt → offline queue → emergency stop → revoke | `apps/local-runtime/test/v7-mobile-transport-live-e2e.test.js:83` | SHALL_V7_MOBILE_E2E=1 | S | — |
| L4S-148 | SW-373 independent live UI: real V7 Controls renders real-host readiness, matches the API, and rechecks in Chromium | `apps/local-runtime/test/v7-p007-readiness-independent.test.js:1312` | SHALL_V7_P007_READINESS_INDEPENDENT_UI=1 | — | — |
| L4S-149 | V7 P0-07 Execution Readiness live E2E — real Chromium + temp loopback IdP runtime: default OFF not ready, createApp-enabled flags truthful, non-owner 403 | `apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js:135` | SHALL_V7_P007_READINESS_UI_E2E=1 | — | — |
| L4S-150 | V7 P0-12 Autonomy Qualification live E2E — real Chromium + temp loopback IdP runtime + injected v7Now clock: blocked default start, explicit start, tick/pause/observe, completed 30m < 1 day | `apps/local-runtime/test/v7-p012-qualification-ui-live-e2e.test.js:137` | SHALL_V7_P012_QUALIFICATION_UI_E2E=1 | — | — |
| L4S-151 | V7 P1-06 Plugin Health Center live E2E — real Chromium + temp loopback IdP runtime, real 40 catalog and local probes, fixture connection states via existing lifecycle, real Git status action, desktop/mobile screenshots | `apps/local-runtime/test/v7-p106-plugin-health-live-e2e.test.js:228` | SHALL_V7_P106_PLUGIN_HEALTH_E2E=1 | — | — |
| L4S-152 | V7 E3 performance targets — real headless Chromium, temp runtime, loopback-IdP signed-in owner | `apps/local-runtime/test/v7-perf-targets.test.js:194` | SHALL_V7_PERF_TARGETS_E2=1 | — | R |
| L4S-153 | V7 Remote Control UI live E2E — real Chromium + temp runtime + loopback IdP + real /api/v1/remote-control routes | `apps/local-runtime/test/v7-remote-ui-live-e2e.test.js:112` | SHALL_V7_REMOTE_UI_E2E=1 | S | — |
| L4S-154 | V7 Routing & Auto Team live E2E — real Chromium + temp runtime + loopback IdP + real w234 routes | `apps/local-runtime/test/v7-routing-ui-live-e2e.test.js:106` | SHALL_V7_ROUTING_UI_E2E=1 | — | — |
| L4S-155 | V7 Schedules UI live E2E — real Chromium + temp runtime + loopback IdP + real /api/v1/schedules routes | `apps/local-runtime/test/v7-schedules-ui-live-e2e.test.js:108` | SHALL_V7_SCHEDULES_UI_E2E=1 | — | — |
| L4S-167 | VANTHOR-VISUAL-A11Y live: real Chromium against a synthetic temp runtime + loopback IdP — rendered screenshots, computed styles/tokens, brand geometry, contrast, focus, labels, RTL, 390px, reduced motion, remote/PWA, app icon | `apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js:738` | SHALL_VANTHOR_VISUAL_A11Y=1 | — | R |

### A2. Platform — non-darwin (macOS-only gate) — 54

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-053 | installer stages, validates and installs a readable configured bundle under spaces/Unicode paths with minimal PATH | `apps/local-runtime/test/v63-installer.test.js:227` | darwin | S | R |
| L4S-054 | launcher starts the canonical profile-config command, checks loopback health and opens the effective port from JSON | `apps/local-runtime/test/v63-installer.test.js:265` | darwin | S | R |
| L4S-055 | launcher treats canonical CLI exit 3 alreadyRunning as reuse, reads actualPort and still checks health | `apps/local-runtime/test/v63-installer.test.js:295` | darwin | S | R |
| L4S-056 | launcher ignores a stray legacy ~/Applications/Contents runtime-config and never executes it | `apps/local-runtime/test/v63-installer.test.js:311` | darwin | S | R |
| L4S-057 | reinstall preserves the previous bundle as a backup and refuses unrelated or foreign identity targets | `apps/local-runtime/test/v63-installer.test.js:336` | darwin | S | R |
| L4S-058 | launcher fails loudly and logs runtime errors without opening a URL | `apps/local-runtime/test/v63-installer.test.js:384` | darwin | S | R |
| L4S-059 | launcher validates configuration and rejects shell-injection values without evaluation | `apps/local-runtime/test/v63-installer.test.js:405` | darwin | S | R |
| L4S-060 | launcher stays compatible with legacy shell %q single-quoted and ANSI-C config quoting | `apps/local-runtime/test/v63-installer.test.js:436` | darwin | S | R |
| L4S-061 | launcher health check is bounded and does not open a browser for an unhealthy runtime | `apps/local-runtime/test/v63-installer.test.js:472` | darwin | S | R |
| L4S-062 | V6.5 A06 D3: two accounts use distinct disposable-Keychain services by userKey + channel and cannot read each other | `apps/local-runtime/test/v64-account-providers.test.js:840` | darwin · security+swiftc | S | — |
| L4S-064 | plan is read-only, deterministic and consent requires confirm + the exact planDigest | `apps/local-runtime/test/v64-app-bundle-updater.test.js:361` | darwin · codesign+plutil | S | R |
| L4S-065 | apply replaces the full bundle, stamps Info.plist from the manifest, ad-hoc signs + verifies, keeps a byte-identical backup, owner data untouched | `apps/local-runtime/test/v64-app-bundle-updater.test.js:432` | darwin · codesign+plutil | S | R |
| L4S-066 | explicit rollback to the retained backup restores the previous bundle bytes and signature exactly | `apps/local-runtime/test/v64-app-bundle-updater.test.js:544` | darwin · codesign+plutil | S | R |
| L4S-067 | automatic rollback restores the signed old bundle after a post-swap hook failure, a codesign failure and a post-sign manifest mismatch | `apps/local-runtime/test/v64-app-bundle-updater.test.js:603` | darwin · codesign+plutil | S | R |
| L4S-068 | refuses tampered, incomplete, escaping or schema-bad candidate bundles without mutation | `apps/local-runtime/test/v64-app-bundle-updater.test.js:694` | darwin · codesign+plutil | S | R |
| L4S-069 | refuses unsigned, tampered, wrong-version, wrong-bundle or symlink-escaping source bundles | `apps/local-runtime/test/v64-app-bundle-updater.test.js:857` | darwin · codesign+plutil | S | R |
| L4S-070 | tampering or re-packing a candidate after plan is refused at apply without mutation | `apps/local-runtime/test/v64-app-bundle-updater.test.js:939` | darwin · codesign+plutil | S | R |
| L4S-071 | CLI plan/apply/rollback require --confirm, print JSON and the help states the ad-hoc limits | `apps/local-runtime/test/v64-app-bundle-updater.test.js:996` | darwin · codesign+plutil | S | R |
| L4S-072 | keepBackup:false removes the backup only after a verified update | `apps/local-runtime/test/v64-app-bundle-updater.test.js:1064` | darwin · codesign+plutil | S | R |
| L4S-073 | static boundary: only ad-hoc identity, no production signing claim, not wired to the shipped engine guard | `apps/local-runtime/test/v64-app-bundle-updater.test.js:1106` | darwin · codesign+plutil | S | R |
| L4S-077 | V6.4 Stable + Development staged apps run side by side in one temp HOME with isolated profiles/data/DB/ports/PID/logs/processes, synthetic data cannot cross channels, both quit cleanly and restart independently | `apps/local-runtime/test/v64-channel-isolation.test.js:360` | darwin · SHALL_V64_CHANNEL_ISOLATION=1 | S | — |
| L4S-079 | iconutil round-trips ICNS to the same ten white-tiled icons (macOS) | `apps/local-runtime/test/v64-icon-white.test.js:187` | darwin · iconutil | — | R |
| L4S-080 | macOS integration: Stable and Development vaults get distinct Keychain services/items and cannot read each other | `apps/local-runtime/test/v64-keychain-channel.test.js:406` | darwin · security+swiftc | S | — |
| L4S-087 | V6.4 Development app + DMG builds in temp, starts via bundled Node on an isolated port, and stops | `apps/local-runtime/test/v64-package.test.js:314` | darwin | S | R |
| L4S-088 | V6.4 Stable staging app keeps the personal bundle id, profile and port 3995 without starting anything | `apps/local-runtime/test/v64-package.test.js:732` | darwin | S | R |
| L4S-095 | V6.4 Stable app + DMG cold-launches via LaunchServices, serves /v3, and Apple-event quit stops the bundled runtime | `apps/local-runtime/test/v64-stable-package-cold.test.js:134` | darwin · SHALL_V64_COLD_GUI=1 | S | R |
| L4S-097 | help and usage: explicit manual commands, ad-hoc warning, JSON refusals, exit code 2 | `apps/local-runtime/test/v64-updater-cli.test.js:225` | darwin · codesign+plutil | S | R |
| L4S-098 | status is read-only: reports version, bundle id, ad-hoc signature, no backups; refuses missing/unsigned sources | `apps/local-runtime/test/v64-updater-cli.test.js:289` | darwin · codesign+plutil | S | R |
| L4S-099 | plan is read-only; apply refuses missing/wrong confirm-version or digest and tampered payload, then exact consent applies with backup | `apps/local-runtime/test/v64-updater-cli.test.js:329` | darwin · codesign+plutil | S | R |
| L4S-100 | rollback requires --confirm-version equal to the backup short version and restores the previous bytes + signature | `apps/local-runtime/test/v64-updater-cli.test.js:471` | darwin · codesign+plutil | S | R |
| L4S-101 | apply --discard-backup removes the backup after a verified update; status reports no backup and rollback is refused | `apps/local-runtime/test/v64-updater-cli.test.js:547` | darwin · codesign+plutil | S | R |
| L4S-102 | a changed-but-valid candidate after plan is refused with plan_digest_mismatch and zero mutation | `apps/local-runtime/test/v64-updater-cli.test.js:588` | darwin · codesign+plutil | S | R |
| L4S-103 | static boundary: only prototype + node builtins, no engine import, no production signing claim, no auto-run code | `apps/local-runtime/test/v64-updater-cli.test.js:614` | darwin · codesign+plutil | S | R |
| L4S-105 | build-brand-assets --check keeps the VANTHOR macOS app template icon and legacy 53B derivatives | `apps/local-runtime/test/v64-win-icon.test.js:138` | darwin · sips | — | R |
| L4S-113 | macOS integration: disposable keychain supports the full vault contract and isolates users/providers | `apps/local-runtime/test/v65-keychain-vault.test.js:394` | darwin · security+swiftc | S | — |
| L4S-114 | macOS integration: store backend round-trip, not-found mapping and fail-closed explicit paths | `apps/local-runtime/test/v65-keychain-vault.test.js:455` | darwin · security+swiftc | S | — |
| L4S-117 | V6.5 connections API: macOS integration stores the credential bundle in a disposable temp Keychain via the real vault factory | `apps/local-runtime/test/v65-plugin-connection-api.test.js:1300` | darwin · security+swiftc | S | — |
| L4S-120 | createApp flag on with no injected sample uses the real macOS host probe facts | `apps/local-runtime/test/v65-resource-wire.test.js:515` | darwin · host-probe-darwin | — | — |
| L4S-142 | SW-410 independent F1: real host facts cache refreshes at the exact 5 s TTL boundary and reports the real sample time + true age, never the read clock | `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js:305` | darwin · host-probe-darwin | — | — |
| L4S-143 | SW-410 independent F1: statfs failure after the TTL yields hostPressure Unknown / failSafe active (facts incomplete) and a later successful probe recovers | `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js:452` | darwin · host-probe-darwin | — | — |
| L4S-144 | SW-410 independent F1: a rejected probe sample is stale, never used as host evidence (observedAt is absent, not the evaluatedAt read clock) and later recovers | `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js:557` | darwin · host-probe-darwin | — | — |
| L4S-145 | SW-401 F1 live wiring: readiness and /v7/hardware refresh the real host facts after the 5 s TTL, report the true observedAt/age and fail closed when the probe fails | `apps/local-runtime/test/v7-p007-readiness-fixes.test.js:261` | darwin · host-probe-darwin | — | — |
| L4S-146 | SW-373 independent: default createApp on real OS host facts — no fabricated facts, classified availability, fail-closed readiness | `apps/local-runtime/test/v7-p007-readiness-independent.test.js:405` | darwin · host-probe-darwin | — | — |
| L4S-147 | SW-373 independent finding F1 (fixed SW-401): live host facts refresh after the 5 s TTL; observedAt is the real sample time, not the read clock; probe failure fails closed | `apps/local-runtime/test/v7-p007-readiness-independent.test.js:599` | darwin · host-probe-darwin | — | — |
| L4S-157 | VANTHOR ABOUT: built Swift host renders app name, version/build, full+short commit, channel and falls back safely | `apps/local-runtime/test/vanthor-about-deploy.test.js:511` | darwin · swift-native-host | — | R |
| L4S-158 | VANTHOR DEPLOY: script parses, helper compiles, and required safe-deploy options are present | `apps/local-runtime/test/vanthor-about-deploy.test.js:576` | darwin · vanthor-deploy-tooling | — | R |
| L4S-159 | VANTHOR DEPLOY: a dirty or untracked worktree is refused before build, stop or backup | `apps/local-runtime/test/vanthor-about-deploy.test.js:619` | darwin · vanthor-deploy-tooling | — | R |
| L4S-160 | VANTHOR DEPLOY: local L4 evidence must contain the verified marker and name HEAD; --skip-l4-check warns loudly | `apps/local-runtime/test/vanthor-about-deploy.test.js:648` | darwin · vanthor-deploy-tooling | — | R |
| L4S-161 | VANTHOR DEPLOY: --dry-run writes nothing, signals nobody, and a running app refuses without --restart | `apps/local-runtime/test/vanthor-about-deploy.test.js:688` | darwin · vanthor-deploy-tooling | — | R |
| L4S-162 | VANTHOR DEPLOY: an active running prompt run refuses before build; queued/waiting are only reported | `apps/local-runtime/test/vanthor-about-deploy.test.js:735` | darwin · vanthor-deploy-tooling | — | R |
| L4S-163 | VANTHOR DEPLOY: a live child model process or a foreign app on the port refuses the deployment | `apps/local-runtime/test/vanthor-about-deploy.test.js:773` | darwin · vanthor-deploy-tooling | — | R |
| L4S-164 | VANTHOR DEPLOY: verified deploy backs up, stops old via SIGTERM, swaps bundle, updates Dock, relaunches and checks health/title/commit | `apps/local-runtime/test/vanthor-about-deploy.test.js:821` | darwin · vanthor-deploy-tooling | — | R |
| L4S-165 | VANTHOR DEPLOY: failed health/title verification rolls back the old app, data and Dock, relaunches it, and keeps the failed build | `apps/local-runtime/test/vanthor-about-deploy.test.js:903` | darwin · vanthor-deploy-tooling | — | R |
| L4S-166 | generator --check reproduces every committed byte (local macOS sips/iconutil requirement) | `apps/local-runtime/test/vanthor-brand-assets.test.js:849` | darwin · sips+iconutil | — | R |

### A3. Opt-in — runtime integration (HTTP/SQLite/loopback, non-browser) — 7

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-026 | V10 R01 packaged release-provenance adapter validation — real temp Development app, packaged module, tamper + source-checkout controls | `apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js:251` | SHALL_V10_PACKAGED_RELEASE_ADAPTER=1 | S | R |
| L4S-039 | V10 R02 / V7 C4 runtime encrypted-backup restore drill — temp SQLite/dataDir, loopback IdP owner, real staged restore and legacy full-DB restore | `apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js:393` | SHALL_V10_R02_BACKUP_DRILL=1 | S | — |
| L4S-040 | SW-367/R02 restoreDrill against real isolatedRestoreService receipts — temp DB/dataDir, real backup/verify/restore, honest evidence mapping, tamper and negative controls | `apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js:520` | SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 | S | — |
| L4S-041 | SW-414/R02/R05 independent validation: sealed restored-runtime manifest binds the actual isolated target; tamper/reseal/pending/wrong-key/non-isolated/data-loss controls fail closed; real verdict stays blocked with exactly 2 account blockers | `apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js:351` | SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 | S | — |
| L4S-044 | V10 R05 synthetic runtime journey — loopback IdP owner/nonowner, queue pause/resume, proposal, help, receipts, facade OFF→ON and pure-module gap | `apps/local-runtime/test/v10-r05-synthetic-runtime-journey.test.js:308` | SHALL_V10_RUNTIME_JOURNEY=1 | S | — |
| L4S-091 | V6.4 §O02 — real host facts cap scheduler claims: flag-off baseline vs flag-on claims and live tightening | `apps/local-runtime/test/v64-resource-claims-e2e.test.js:304` | SHALL_V64_RESOURCE_CLAIMS_E2E=1 | — | — |
| L4S-092 | V6.4/V6.5 restart recovery E2E: real child processes, temp DB/dataDir — graceful restart then SIGKILL lease recovery, sendNowNext order, paused-goal hold + resume, provider/auth persistence | `apps/local-runtime/test/v64-restart-recovery.test.js:516` | SHALL_V64_RESTART_RECOVERY_E2E=1 | S | — |

### A4. Opt-in — benchmark / performance / stress / acceptance — 5

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-004 | V10 H07 independent help benchmark — real merged source, actual searchHelp, coverage + contextual-anchor cross-check | `apps/local-runtime/test/v10-h07-help-benchmark.test.js:110` | SHALL_V10_HELP_BENCHMARK=1 | — | — |
| L4S-005 | V10 H07/H08 runtime help HTTP benchmark — real loopback HTTP + loopback IdP owner session, temp SQLite/dataDir | `apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js:178` | SHALL_V10_HELP_API_BENCHMARK=1 | — | — |
| L4S-006 | V10 H07/H01 packaged Development app help search — real temp app, bundled Node, owner loopback HTTP, 262 queries | `apps/local-runtime/test/v10-h07-packaged-help-search.test.js:978` | SHALL_V10_PACKAGED_HELP_SEARCH=1 | — | — |
| L4S-141 | V7 E2 — ten-prompt overnight acceptance exercise (honest synthetic matrix) | `apps/local-runtime/test/v7-overnight-exercise.test.js:473` | SHALL_V7_OVERNIGHT_E2=1 | — | — |
| L4S-156 | V7 E3 — synthetic scale, scheduler, lease and pressure exercise (opt-in) | `apps/local-runtime/test/v7-stress-exercise.test.js:169` | SHALL_V7_STRESS_E2=1 | — | — |

### A5. Environment — missing local tool/cache/submodule — 5

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-082 | ShallHost.swift typechecks with swiftc for macOS 13+ (source contract compile) | `apps/local-runtime/test/v64-multiwindow.test.js:382` | swiftc | — | R |
| L4S-083 | ShallHost.swift typechecks with swiftc for macOS 13+ (source contract compile) | `apps/local-runtime/test/v64-multiwindow2.test.js:297` | swiftc | — | R |
| L4S-106 | cached Node win-x64 zip matches the pinned checksum and carries a PE32+ x64 node.exe | `apps/local-runtime/test/v64-windows-package.test.js:264` | ~/.cache/shall-windows-node/node-v24.24.0-win-x64.zip | — | R |
| L4S-168 | real pinned vendor/cezar (read-only): present, pinned, and still unavailable | `packages/shall-execute/test/cezarBridge.test.js:166` | vendor/cezar submodule | — | — |
| L4S-170 | Godot 4.8 headless runs legacy, external-query and world-override self-tests plus CLI query loading | `packages/shall-product/test/godotReference.test.js:142` | Godot 4.8 | — | — |

### A6. Opt-in — live local model (Ollama) — 2

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-081 | V6.4 §O02 — live idle qwen2.5:0.5b: Shall load → idle → evaluator requests → adapter unloads → /api/ps empty | `apps/local-runtime/test/v64-model-release-live-e2e.test.js:192` | SHALL_V64_MODEL_RELEASE_E2E=1 | — | — |
| L4S-119 | V6.5 real-model queue/Goals E2E — auth runtime → Goal round → real scheduler → default runPromptRun → local Ollama qwen2.5:0.5b | `apps/local-runtime/test/v65-real-model-queue-e2e.test.js:221` | SHALL_V65_REAL_MODEL_QUEUE_E2E=1 | — | — |

### A7. Opt-in — packaged native app — 1

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-063 | V6.4 D08 app-bundle update characterization — real packaged app copy is not safely updatable | `apps/local-runtime/test/v64-app-bundle-update-e2e.test.js:237` | SHALL_V64_APP_BUNDLE_E2E=1 | S | R |

### A8. Opt-in — network Windows package build — 1

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-107 | full Windows ZIP build on this machine verifies (opt-in SHALL_WINDOWS_PACKAGE_E2E=1) | `apps/local-runtime/test/v64-windows-package.test.js:523` | SHALL_WINDOWS_PACKAGE_E2E=1 | — | R |

### A9. Opt-in — explicit Playwright path probe — 1

| ID | Test | Source:line | Gate | S | R |
| --- | --- | --- | --- | :-: | :-: |
| L4S-169 | playwright live probe (optional): uses env-configured playwright-core + Chromium binary if present | `packages/shall-plugins/test/v65-local-adapters.test.js:480` | SHALL_V65_PLAYWRIGHT_CORE_PATH + SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH | — | — |

---

### Next action

Run the **macOS-only lane** first (17 updater integrity + 9 installer/launcher + 5 keychain entries) and then opt-in browser sweep for account security / stop control / release provenance / restore drill; details in §4 and §6.3. No code/test change is proposed by this read-only review.
