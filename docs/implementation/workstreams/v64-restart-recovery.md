# V6.4 Recovery / V6.5 queue recovery — COMBINED real-restart recovery E2E

**Status:** VERIFIED_TEST — opt-in E2E with real OS child processes, temp dataDir/SQLite file, temp HOME/env/port; **no product edits, no migration, no new dependency**.
**Branch:** `swarm/v64-restart-recovery` · **Base:** `064b8f5` · **Worktree:** `.worktrees/worker-177-restart-recovery` · **As of:** 2026-12-22 13:16 GST, Node v24.15.0
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-restart-recovery` · **Owner:** worker `w177-restart-recovery`
**Evidence:** `reports/evidence/v64-restart-recovery-2026-12-22.json`

## 1. Scope files (only these three are new)

| File | What |
| --- | --- |
| `apps/local-runtime/test/v64-restart-recovery.test.js` | NEW — 1 always-on static seam test + 1 opt-in combined E2E (`SHALL_V64_RESTART_RECOVERY_E2E=1`) |
| `reports/evidence/v64-restart-recovery-2026-12-22.json` | NEW — machine-readable result of the passing opt-in run |
| `docs/implementation/workstreams/v64-restart-recovery.md` | this handoff |

No product/source/migration/UI/doc index was touched. Nothing merged or pushed.
`node_modules` was copied from the repository root locally only (git-ignored, untracked) to run tests.

## 2. Executive summary

- **Combined V6.4 + V6.5 recovery is now proven across REAL process boundaries.** The opt-in test boots the production `src/server.js` once with env-only seams, then boots **three generation children** (real `node` processes, each importing the real `createApp` + `@hono/node-server` on a loopback port, with a temp `dataDir`/SQLite file, temp `HOME`, temp `TMPDIR`, and an isolated `SHALL_DATA_DIR`/`PORT` environment) against **the same temp profile**.
- **Graceful restart** (SIGTERM → exit 0 → new child on the same dataDir): migrations are idempotent; prompt/goal/session/core-table ids and counts are unchanged; a live first-party session stays valid; a durably locked session stays locked (data routes 423, `/me` 401 `session/locked`); hydrated provider metadata keeps the stable `conn_…` id + default but reports **`Reconnect required`** (`credential_missing`) because the fresh process' injected vault is empty; a loopback-PKCE reconnect reuses the same id and returns `Connected`.
- **Abrupt crash** (SIGKILL of the temp child while a real prompt holds an unexpired lease): after the lease expires with no heartbeat, the new child's startup `recoverExpired()` requeues it; the recovered prompt is claimed again (`attempts 2`) and completes. Claim order after restart is **B (`sendNowNext`, low priority) → A (recovered high) → C (high) → D2 (active-goal prompt)**.
- **Paused Goal freeze survives the crash**: the paused Goal's attached prompt stays `waiting` with `goalHold`, is never given to the model worker, and is reported with `goal_paused`; explicit `POST /api/v1/goals/:id/resume` releases **1** prompt, which is claimed and completed exactly once (`attempts 1`); `rounds_used` persists.
- **Other durable state verified across the crash**: cancelled + tombstoned prompt rows never resurrect (tombstoned hidden by default); the `active_project` settings row and the `v65q:<commandId>` queue-command ledger row persist, and replaying the same `commandId` after the crash returns `202 {idempotent:true}` without a duplicate row; the two `shall_account_sessions` rows (one live, one `locked`; ids + `revoked_reason`) are unchanged before/after; connection metadata is still 0600 and still reports `Reconnect required` in the third process.
- **No duplicate/lost rows**: identical prompt ids (7), goal ids (2), session ids (2) and counts for all 11 core tables before the kill vs after recovery; `PRAGMA integrity_check` = `ok`; migrations stay at 65 entries (`0065_v64_ownership_columns` head).
- **Orphan cleanup is asserted after the test**: 3 generation children exited, the temp root is gone, no matching temp dir is left, and no child PID is alive.
- **No product defects found.** The only authoring failures were two fixture bugs inside this new test (loopback provider gave a new subject per authorize → pin `nextSubject`; `metadata.commandId` is set by prompt creation, not by send-now → seed a prompt-create commandId and assert it survives the atomic `json_remove`). Both fixed in the test only.

## 3. How the test works

### 3.1 Default (always-on) static test

`node --test apps/local-runtime/test/v64-restart-recovery.test.js` runs one cheap test that proves the seams the E2E relies on exist in this tree: `brand.js` honours `env.SHALL_DATA_DIR`; `server.js` calls `createApp()`, reads `PORT`/`SHALL_HOST`, stops the scheduler and handles SIGTERM; `createApp` auto-starts the scheduler; `scheduler.start()` calls `recoverExpired()`; the claim SQL does `json_remove(metadata_json,'$.sendNowNext')`; the connection-store filename is `plugin-connections.json`; migrations 0062 (`shall_account_sessions`) and 0063 exist; the opt-in flag is the only guard (`RUN === (env === '1')`). The E2E test is skipped unless `SHALL_V64_RESTART_RECOVERY_E2E=1`.

### 3.2 Opt-in E2E — process layout

- **Production entry smoke**: spawn real `apps/local-runtime/src/server.js` with `cwd=apps/local-runtime`, temp `SHALL_DATA_DIR`, temp `HOME`, `PORT=0`, `SHALL_HOST=127.0.0.1`, `SHALL_COCKPIT_AUTOSTART=0`, `SHALL_PROACTIVE_SCAN_MS=0`, auth/connection test env unset. It prints `http://localhost:<port>/`, answers `GET /api/v1/health` (dataProfile.dataDir == temp data dir) and `GET /api/v1/workspaces` 200, then exits 0 on SIGTERM. The smoke DB is empty, so no prompt reaches the real model worker.
- **Generations 1–3**: `spawn(process.execPath, ['--input-type=module','-e', <script>], {cwd: apps/local-runtime, env: childEnvironment(temp HOME/TMPDIR/SHALL_DATA_DIR/…), stdio: pipe })`. The script imports `./src/app.js`, `@hono/node-server`, `AccountMigrationService` and the secure-store contract; `createApp({dbPath: <dataDir>/shall-control-center.db, dataDir, autoStartScheduler: true, authTestIdp, pluginConnectionTestProvider, pluginConnectionVaultFactory, scheduler:{concurrency:1, perProjectConcurrency:1, pollMs:15, leaseMs:2000, heartbeatMs:200, monitorMs:20, worker}})`; links the legacy owner to the loopback-Google identity (once; skipped later); serves HTTP on a parent-reserved loopback port; prints `V64_RESTART_READY <port> <pid>`; SIGTERM stops the scheduler, closes the server and `db.close()`, then exits 0.
- `apps/local-runtime/src/server.js` cannot inject the test seams (`authTestIdp`, loopback provider, injected vault, fake worker) via env, so the three generation children reproduce its serve/serve-callback/shutdown wiring with the real `createApp`. The production file itself is covered by the env-only smoke + static test above.
- The **only substitutions** are: deterministic fake model worker (appends `claim`/`complete` JSONL entries with pid/runId/attempts; holds `A-HOLD:` only on `attempts === 1` to simulate a crash), injected in-memory credential vault per child, gated loopback IdP (`startLoopbackTestIdentityProvider`) and gated loopback PKCE OAuth provider (HTTP server in the test process). No vendor network, no real Keychain, no owner profile.

### 3.3 Seed (generation 1) → clean restart (generation 2) → crash (SIGKILL) → recovery (generation 3)

1. **gen 1** (auth-gated via loopback IdP): sign in twice → 2 first-party sessions; lock session B; create workspace project; create 2 Goals and activate both; connect the loopback PKCE provider (S256 challenge length 43, verifier reached token endpoint, 1 token exchange); assert list status `Connected`, default, `identityVerified`, persistence `json-file` + `json-file-hash-index` + `injected-vault`; metadata file mode 0600, exact scope userKey/workspaceId/provider, defaults, `connection_connected` audit, hash-only attempts (64-hex stateHash + bindingHash); scan **all** data-dir files for raw access/refresh tokens, session cookie tokens, OAuth state, binding value → none; `workforce_settings.active_project` row exists.
2. **Graceful SIGTERM** → snapshot → **gen 2** on the same dataDir: health dataDir same; live session `/auth/me` 200 same principal; `/auth/sessions` 1 active; locked session `/auth/status` 200 `{locked:true, reauthRequired:true}`, `/auth/me` 401 `session/locked`, data route 423; goals still active; project listed; migrations/ids/core counts equal; connection → same id, `Reconnect required`, `needsReconnect`, `credentialPresent:false`, `errorCode:'credential_missing'`, `isDefault:true`, store `loaded:true degraded:false`, metadata audit gained `credential_missing`; then reconnect via loopback PKCE reuses the **same id** and is `Connected` again.
3. **gen 2 queue seed**: create `A-HOLD:` high → scheduler claims it (running, lease owner, attempts 1) and the fake worker holds; create `B-next:` low (+ prompt-create commandId), `C-high:` high, `D1-paused:` high with goal 1, `D2-active:` medium with goal 2, `E-cancel:` and `F-tombstone:`. While A holds the single lane all others stay queued. `POST /prompts/B/send-now {onBusy:'next',commandId}` → 202 `run_next_pending`, `metadata.sendNowNext` with commandId + waitingFor [A], existing metadata.commandId preserved, `v65q:<commandId>` ledger row exists. Pause goal 1 → `heldPromptCount:1`, D1 `waiting`, `blockedReasons` has `goal_paused`+goalId, `goalHold` persisted. Cancel E; DELETE tombstone F with expectedRevision 1. Assert claims before kill = only `A-HOLD`.
4. **SIGKILL**: exit signal SIGKILL/code null. A row remains `running` with the same `lease_owner` / `lease_expires_at`; wait until that expiry passes; the row is still running with the same lease (no heartbeats from a dead child) and no new claims/completions appear in the claims file.
5. **gen 3** on the same dataDir: startup recovery: B completed 1 attempt (marker cleared; prompt metadata preserved), A completed attempts 2 (lease cleared), C 1, D2 1 (active goal); D1 still `waiting`, attempts 0, no claim ever (blockedReasons goal_paused, goalHold survives); E/F stay cancelled (`cancel_requested=1`, attempts 0), F tombstoned/hidden by default; goal 1 still paused, goal 2 active. Claim order from gen3's pid: `['B-next','A-HOLD','C-high','D2-active']`.
6. Resume goal 1 → 200 releasedPromptCount 1, state active → D1 completed attempts 1, lease clear, goalHold removed; claim log appends `D1-paused` exactly once; goal rounds_used = 1 / 1.
7. Crash-restart persistence again: `/auth/me` same user+account; sessions 1 active; locked session still locked (423 data); session rows deep-equal pre-crash; connection still same id → `Reconnect required` (`credential_missing`, default retained, store loaded/healthy); replay same send-now commandId → 202 + `idempotent:true` and ledger count stays 1; snapshot ids/counts equal pre-kill (7 prompts, 2 goals, 2 sessions, 11 core tables), all ids distinct, integrity ok; `workforce_settings` still has `active_project` + ledger key.
8. graceful gen3 exit 0; final snapshot migrations/counts unchanged; evidence JSON written **after** cleanup asserts; secrets scan on evidence JSON.

## 4. Verification evidence (2026-12-22, Asia/Dubai, Node v24.15.0)

| Command (cwd = this worktree) | Result |
| --- | --- |
| `node --check apps/local-runtime/test/v64-restart-recovery.test.js` | syntax ok |
| `node --test apps/local-runtime/test/v64-restart-recovery.test.js` (default env) | **2 tests: 1 pass, 1 skipped (opt-in E2E), 0 fail** |
| `SHALL_V64_RESTART_RECOVERY_E2E=1 SHALL_V64_RESTART_RECOVERY_EVIDENCE=reports/evidence/v64-restart-recovery-2026-12-22.json node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js` | **2 tests: 2 pass, 0 fail, 0 skipped** (E2E body ≈ 3.7 s; whole run ≈ 11.7 s) |
| same opt-in command, repeated after the two fixture fixes | **6 successful runs total**, each `2 pass, 0 fail, 0 skipped` (2 earlier authoring runs failed on the fixture bugs in §5) |
| `node --test apps/local-runtime/test/v65-queue-recovery.test.js apps/local-runtime/test/v65-provider-persist.test.js apps/local-runtime/test/v64-auth-sessions.test.js packages/shall-execute/test/recovery-concurrency.test.js` | **23 tests: 23 pass, 0 fail, 0 skipped** |
| `node --test apps/local-runtime/test/*.test.js` (full local suite, default env) | **2 clean runs: 998 tests, 973 pass, 25 skipped (pre-existing opt-in suites), 0 fail**, duration ≈ 58.8 s / 81.1 s. One intermediate run hit the pre-existing timing flake described in §5 (see there); immediate standalone + full reruns passed. |
| `node --test apps/local-runtime/test/v65-plugin-update-api.test.js` under CPU load + 24 parallel isolated reruns | 8/8 pass each run — flake not reproduced in isolation |

Evidence JSON fields (see file): `status: VERIFIED_TEST`, `generations: 3`, `serverJsSmoke {booted:true, portFromEnvPortZero:true, healthStatus:200, workspacesStatus:200, dataDirHonored:true, gracefulExitCode:0}`, `migrationsCount:65`, `tableCount:174`, `claims.gen2BeforeKill:["A-HOLD"]`, `claims.gen3AfterRestart:["B-next","A-HOLD","C-high","D2-active"]`, `claims.gen3AfterResume:[…,"D1-paused"]`, `attempts {aRecovered:2,bNext:1,cNormal:1,d2ActiveGoal:1,d1AfterResume:1,cancelled:0,tombstoned:0}`, `goal {pausedHeldAcrossRestart:true,resumeReleased:1,stateAfterResume:"active",roundsUsed:{pausedGoal:1,activeGoal:1}}`, `provider {stableConnectionIdPreserved:true,statusAfterRestart:"Reconnect required",errorCode:"credential_missing",metadataFileMode:"0600",reconnectAfterRestartReusedSameId:true,reachesConnectedAfterReconnect:true}`, `auth {liveSessionSurvives:true,lockedSessionStaysLocked:true,sessionRows:2,sessionRowsUnchanged:true}`, `rows {prompts:7,goalIds:2,sessionRows:2,coreCountsUnchanged:true,duplicates:false,sqliteIntegrity:"ok"}`, `settings {activeProjectPersisted:true,queueCommandLedgerReplayedIdempotently:true}`, `orphanCleanup {tempRootRemoved:true,childProcessesExited:3,leftoverMatchingTempDirs:0}`.

## 5. Defects

**No product defect found** — no product/source change was made, nothing to fix in `app.js`/scheduler/connection-store/auth.

**Low severity, pre-existing, test-only timing flake (unrelated to this workstream) — observed once during a full local-suite run:**
`apps/local-runtime/test/v65-plugin-update-api.test.js:256`
`assert.equal(freshGitCalls, 1, 'a hit inside the short TTL is served from cache')` failed with `actual 2, expected 1`.
Context: that block builds a runtime with `pluginHealthCacheTtlMs: 5` and then makes two consecutive `GET /api/v1/plugins/adapters/status` requests, expecting the second to be a cache hit. Under parallel full-suite load the two requests took >5 ms, so the TTL had (correctly) expired and the second request re-probed → `freshGitCalls = 2`. Product behaviour is correct; the test's 5 ms real-time cache assumption is fragile.
Repro/evidence: happened in one parallel `node --test apps/local-runtime/test/*.test.js` run with our new file present (default env; our E2E is skipped and the static test is ~5 ms). The same file passed 8/8 standalone, 8/8 with 12 CPU-hog processes, 24/24 parallel isolated reruns, and an immediate full-suite rerun passed (998/973 pass, 25 skip, 0 fail). Suggested owner action (not applied — out of scope): raise the TTL/mock the clock instead of relying on a 5 ms wall-clock window.

Two test-fixture issues in **this new test** were found and fixed while authoring (not product defects):
1. loopback OAuth provider's `nextSubject` default changed per authorize → pin to `fixture-v64restart-subject` so the reconnect actually targets the same account/stable id;
2. `metadata.commandId` comes from prompt **create**, not send-now → B is created with a commandId and the test asserts it survives the atomic `sendNowNext` removal; the send-now commandId is asserted inside `sendNowNext.commandId` and in the `v65q:` ledger row.

## 6. Limits / not claimed

- **Fake worker only** (deterministic JSONL claim/completion recorder, holds only the first attempt of `A-HOLD:`). This proves restart persistence/recovery/ordering/goal gating, not real execution or model correctness. Real model/tool side effects are not exercised.
- **Injected in-memory vault is per-child**; losing it across restart is exactly what triggers hydrated metadata → `Reconnect required`. No real Keychain item is read/written. The real Keychain vault backend is not claimed.
- **Loopback test IdP + loopback OAuth provider** are the gated test seams (`SHALL_AUTH_TEST_IDP/DATA`, `SHALL_PLUGIN_CONNECTION_TEST_PROVIDER/DATA`, `SHALL_TEST_ONLY_IDP` in the test process only). No live Google sign-in, no vendor network, no browser UI.
- `authIsolatedData` is satisfied by passing a temp `dataDir` that differs from the env `SHALL_DATA_DIR` (both temp). Only auth test-mode is exercised; production Google client config is not.
- **At-least-once for the interrupted work item**: the SIGKILL'd running prompt is requeued and runs again (`attempts 2`). Exactly-once external side effects require worker idempotency and are NOT claimed.
- Pending OAuth/PKCE and re-auth attempt state is in-memory by design (documented limit): only sessions, locks, connection metadata, queue/goal rows and the queue-command settings KV are asserted across restarts. A pending attempt tombstone is not exercised here (covered by `v65-provider-persist.test.js`).
- `server.js` cannot accept the test seams via env; its exact code is covered by an env-only smoke (boot → health/workspaces → SIGTERM 0). The generic generation children import `createApp` + `serve` with the same serve/shutdown shape, not `server.js` itself.
- Scheduler settings are compressed for test speed (`leaseMs:2000`, `heartbeatMs:200`, `pollMs:15`, concurrency 1); production defaults / resource-aware scheduler are not part of this test. One project + one workspace.
- No browser UI/Electron/native shell, no network, no real user data touched. `reports/evidence/...json` is generated only when the opt-in env is set; by default the E2E is skipped and the static seams test passes.

## 7. Re-run

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-177-restart-recovery
node --test apps/local-runtime/test/v64-restart-recovery.test.js                         # 1 pass, 1 skipped
SHALL_V64_RESTART_RECOVERY_E2E=1 \
SHALL_V64_RESTART_RECOVERY_EVIDENCE=reports/evidence/v64-restart-recovery-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js     # 2 pass
node --test apps/local-runtime/test/*.test.js                                              # 998 · 973 pass · 25 skip · 0 fail
```
