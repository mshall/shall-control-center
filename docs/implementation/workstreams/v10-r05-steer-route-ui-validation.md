# V10 R05 / SW-590 — independent validation of the SW-583 real Steer HTTP route + queue UI

> **Status:** INDEPENDENT_VALIDATION · FIXTURE_TESTED — **core Steer contract independently verified: new suite 5/5 pass (4 real-HTTP + 1 real-Chromium), subject w583 tests re-run green (3 HTTP + 17 UI + 1 Chromium), pre-fix snapshot fails 0/5.** **Two open findings at base `bab8b14c`:** **W590-F2 (Medium)** — the shipped help copy and the existing `v10-h03-help-reaudit.test.js` availability guard were NOT updated when the route/UI landed, so that targeted keychain-free test is **19/20 (1 fail)** at HEAD vs **20/20** pre-fix; **W590-F1 (Low)** — after a successful confirm, focus falls to `<body>` because the queue re-render detaches the button that `closeModal()` just focused. Evidence-level only — **not a release GO, not live qualification.**
> **Task:** `SW-590/R05/P0` · **Branch:** `swarm/v10-r05-steer-route-ui-validation` · **Base:** `bab8b14c4f2c13286a39b132fbb76c54e1c0929e` (`bab8b14c`) · **Worktree:** `.worktrees/worker-590-steer-audit`
> **Timeline:** tree `tree-5b69afa374319480` · **As of:** 2026-12-23 16:16 +04 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Subject (read-only):** SW-583 merge `bab8b14c` / slice commit `a2724880` — `apps/local-runtime/src/promptSteerRuntime.js`, `promptQueueRoutes.js`, `app.js`, `v3-client.js`, `v3-style.css`, `packages/shall-product/src/promptSteer.js`; w583 tests `v10-r05-steer-route-ui.test.js` + `v10-r05-steer-browser-e2e.test.js` + additions to `v65-queue-goals-ui.test.js`; contract from the SW-577 doc `docs/implementation/workstreams/v10-r05-queue-http-steer-fault-evidence.md` §2.1/§2.2.

## 1. Scope — three NEW files, zero source edits

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js` | **NEW** — own validation test: 4 real-HTTP cases (temp-file `createApp` + loopback synthetic IdP + real scheduler/Stop ledger) + 1 opt-in real-Chromium case (loopback, in-memory, legacy local mode). No w583 helpers imported. |
| `docs/implementation/workstreams/v10-r05-steer-route-ui-validation.md` | **NEW** — this audit record |
| `reports/evidence/v10-r05-steer-route-ui-validation-2026-12-23.json` | **NEW** — machine-readable checks, findings, test results, limits |

**Not edited:** every `src/` file, `app.js`, `v3-client.js`, `v3-style.css`, `promptQueueRoutes.js`, `promptSteerRuntime.js`, `packages/shall-product/src/promptSteer.js`, the help sources (`contextualHelp.js`, `docs/help/shall-help.v1.json`), all w583/w577 tests/docs/evidence. No merge, rebase, push or worktree change. **No full `npm test`; no Keychain/SecureStore/credentials test was run or imported.**

## 2. Independent verification (own test, not the w583 assertions)

The new test drives the real `createApp()` runtime through its public HTTP surface (loopback synthetic IdP owner + a real second account linked through `AccountMigrationService`), a deterministic gated worker and an injected fixed clock. It reads SQLite rows read-only to compare every column the contract says must not move.

| Check | Independent result |
|---|---|
| **W590-C1 owner-only gate** | **PASS** — signed-out POST → **401**; signed-in non-owner without access → **403/404 `authz/*`**; after the owner creates a real prompt **read+write share** for the second account, that account's `GET /api/v1/prompts/:id` is **200** (grant is live) yet its `POST …/steer` is **403 `steer/owner-only`**; spoofed `x-shall-owner: true` header with an owner session → **400 `principal/self-asserted-identity`**; body `actorUserId/ownerUserId/accountId/role/isInstanceOwner/actor: 'u_attacker'` is ignored — recorded `guidance.actor` and persisted metadata actor equal the server-derived owner id (`bootstrap.owner.id`), and `u_attacker` appears nowhere. All refused calls left version 1 / text unchanged. |
| **W590-C2 405** | **PASS** — with an owner session `GET`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, `HEAD` on `/api/v1/prompts/:id/steer` → **405** with `Allow: POST`; non-HEAD body `code: 'steer/method-not-allowed'`; no row change. Signed-out non-POST is **401** first (auth gate precedes 405). The POST handler stays 200 — the trailing `app.all` guard does not double-respond. |
| **W590-C3 revision conflict / no overwrite** | **PASS** — stale `expectedRevision: 1` after rev 2 → **409 `steer/revision-conflict`** `{currentRevision:2, expectedRevision:1, promptStatus:'queued'}`; prompt_text does NOT contain the stale guidance, version stays 2 and no revision row / no `v7steer:` receipt is written. Bad guidance/revision (whitespace, missing, 0, 20 001 chars) → **400 `steer/invalid-input`**, zero revision rows. |
| **W590-C4 idempotency** | **PASS** — first steer rev 1→2 appends `[Owner steer guidance] rev 2 … [/Owner steer guidance]`, inserts one pre-steer `prompt_revisions` row (version 1, original text, `changed_by` owner, fixed-clock `created_at`), bumps version, records `metadata_json.steer` (+ `steps_json` "Steer guidance"). Same `commandId` + same payload returns **200 `idempotent:true`**, same guidance id/prompt text, still version 2 and 1 revision. Same key + different guidance or expectedRevision → **409 `steer/command-conflict`**. `Idempotency-Key` header works identically (new rev 3, header replay idempotent, header diff → 409). Both guidance blocks appear in order. 4 concurrent different-command Steers on rev 1 → **1×200 + 3×409 `steer/revision-conflict` `currentRevision:2`**, 1 revision, 1 guidance. 4 concurrent same-command Steers → **4×200** (three `idempotent:true`), 1 guidance id, 1 revision. |
| **W590-C5 queued/waiting only; refusals unchanged** | **PASS** — `waiting` (created `queueOnly` while the lane is busy) steer → **200**, stays `waiting`, no lease, rev 2. Running → **409 `steer/claimed`** `promptStatus:'running'`; completed → **409 `steer/invalid-state`**; route-cancelled → **409 `steer/cancelled`** or `steer/invalid-state`; `cancel_requested=1` on a queued row → **409 `steer/cancelled`**; tombstoned queue row → **409 `steer/deleted`**; wrong project → **404**. Every refusal row is **byte-identical** before/after and adds zero `prompt_revisions`. |
| **W590-C6 Stop preserved; nothing else changed** | **PASS** — global `pause` barrier active → Steer returns **200 `dispatchBlocked:true`**, `blockedReasons[0].code 'stop/claim-revoked'` with the active `barrierId`. Allowed columns only: `prompt_text, version, metadata_json, steps_json, updated_at`; a freeze comparison of **every other `prompt_runs` column** (status, lease_owner, lease_expires_at, heartbeat_at, attempts, cancel_requested/cancel_reason, position, priority, scheduled_for, started_at, completed_at, …) is deep-equal. The `workforce_settings['v7.stopControl.state.v1']` row and `stop_control_gates` projection are **byte-identical** after the Steer probe. Stop status is still `paused`, same active barrier, `stopped:false`; no scheduler claim in 100 ms; `POST /api/v1/prompts` and `POST …/send-now` → **409 `stop/claim-revoked`**, row still version 2. |
| **W590-C7 restart + next real claim** | **PASS** — process-level restart on the same SQLite file + dataDir: pause barrier list restored (`[barrierId]`), prompt version 2 with the guidance block, the 1 pre-steer revision survives; the restored barrier still blocks the scheduler; a fresh digest-bound `preview-resume`/`resume` unlocks it; the **next real scheduler claim** receives `promptText` containing the original text, `[Owner steer guidance] rev 2` and the guidance sentence; the run completes; a later Steer of the completed prompt → 409 `steer/invalid-state`. |
| **W590-C8 real Chromium UI** | **PASS** — loopback server from real `createApp()` (`:memory:`, temp dataDir, real scheduler, legacy local mode), real `/v3` page, headless Chromium. Exactly **2** `[data-queue-steer]` buttons = queued + waiting; running has none. `Steer…` visible label; accessible name `Steer pending prompt <title>: add guidance for its next run`; tooltip says it does not send/stop/resume/clear Stop. Dialog: `role=dialog`, `aria-modal=true`, `aria-labelledby=v3-modal-title`, h2 “Steer this pending prompt?”, `<label for=queue-steer-guidance>` “Guidance for its next run”, `aria-describedby=queue-steer-help`, focus starts in the textarea, **Confirm steer disabled** initially and with whitespace-only text, enabled after real text, **zero POSTs** while opening/typing. With a real Stop pause active: confirm → 200 `dispatchBlocked:true` notice “dispatch is still blocked by Stop”; DB version 2, status queued, lease null, cancel_requested 0; Stop still paused same barrier; `create` / `send-now` via HTTP → 409 `stop/claim-revoked`. A real out-of-band `PATCH …/queue` (rev 2→3) during an open dialog makes Confirm return a real **409**; typed guidance preserved in the textarea; “Nothing was overwritten”; `Reload queue` appears; after reload, guidance kept, notice names rev 3; second Confirm → 200 rev 4; Stop still paused. **Escape** closes the dialog and returns focus to the re-rendered Steer button; “Keep without steering” returns focus too and sends nothing. Only the one intentional 409 appears in browser/console logs; no page error / failed request. |
| **W590-C9 existing help guard (finding)** | **FAIL at HEAD (W590-F2)** — `node --test apps/local-runtime/test/v10-h03-help-reaudit.test.js` → tests 20, **pass 19, fail 1**; the only failure is “availability spot checks: Steer stays unavailable…” at `apps/local-runtime/test/v10-h03-help-reaudit.test.js:728`: `assert.equal(/\bsteer\b/i.test(APP_SRC), false, 'runtime source now contains Steer; update the help article')`. Same test at pre-fix snapshot `a90322cd` → **20/20 pass**. `contextualHelp.test.js` 20/20, `helpCenter.test.js` 19/19, `v10-help-ui-wire.test.js` 5 pass + 1 skipped still pass (they do not scan runtime source). |
| **W590-C10 pre-fix sensitivity** | **PASS (fails as expected)** — `git archive a90322cd` (first parent of merge `bab8b14c`, i.e. before SW-583) extracted to `/tmp/w590-steer-prefix` (read-only snapshot + symlinked root `node_modules`); new test file copied in: default run **5 tests, 0 pass, 4 fail, 1 skipped** (all four HTTP cases stop at 404 because `/steer` is not registered); browser-enabled run **0/5** (Chromium times out waiting for Steer controls — pre-fix `v3-client.js`/`promptQueueRoutes.js` contain zero Steer references); `v10-h03-help-reaudit.test.js` at the same pre-fix snapshot **20/20 pass** (proves W590-F2 is caused by the SW-583 slice). |
| **W590-C11 source/help scan (finding)** | **FAIL at HEAD (W590-F2)** — `packages/shall-product/src/contextualHelp.js:1552,1554,1555,1558,1568,1801–1818,2202–2204` and `docs/help/shall-help.v1.json` still say Steer is unavailable / “there is no Steer button, route, command or hidden keyword”; flag `steer` status `unavailable` (`docs/help/shall-help.v1.json:5417–5423`), inventory action `queue.steer` availability `unavailable` with note “No Steer control, route, command or label found … at 706e94a” (`:6043–6050`), plus `:1117`, `:2396`. The w577 contract §2.2 explicitly said “the UI action/help copy is not shipped here and the help availability text must be updated in the same change that exposes the route.” |

### Test counts observed (targeted, keychain-free)

| Command | tests | pass | fail | skipped |
|---|---:|---:|---:|---:|
| **new** `node --test …/v10-r05-steer-route-ui-validation.test.js` (default; browser opt-in skipped) | 5 | 4 | 0 | 1 |
| **new** same with `SHALL_V10_R05_W590_BROWSER=1` + `/tmp/w47-pw/node_modules/playwright-core` | 5 | **5** | 0 | 0 |
| subject w583 `node --test …/v10-r05-steer-route-ui.test.js` | 3 | 3 | 0 | 0 |
| subject w583 UI VM/static `node --test …/v65-queue-goals-ui.test.js` | 17 | 17 | 0 | 0 |
| subject w583 Chromium `SHALL_V10_R05_STEER_E2E=1 … v10-r05-steer-browser-e2e.test.js` | 1 | 1 | 0 | 0 |
| `node --test …/v7-p002-queue-goals-extraction.test.js` (22 prompt route manifest) | 6 | 6 | 0 | 0 |
| `node --test …/v10-r05-queue-http-steer-fault-evidence.test.js` (w577 subject) | 6 | 6 | 0 | 0 |
| `node --test …/v7-p002-queue-goals-characterization.test.js` | 5 | 5 | 0 | 0 |
| **`node --test …/v10-h03-help-reaudit.test.js`** | **20** | **19** | **1** | 0 |
| `node --test packages/shall-product/test/contextualHelp.test.js` | 20 | 20 | 0 | 0 |
| `node --test packages/shall-product/test/helpCenter.test.js` | 19 | 19 | 0 | 0 |
| `node --test …/v10-help-ui-wire.test.js` | 6 | 5 | 0 | 1 |

`node --check apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js` → OK. `wc -l apps/local-runtime/src/app.js` → 16276 (unchanged). No source file was edited by this validation. Secret scan result is recorded in the evidence JSON after staging the three new files.

## 3. Findings (open; no source/help file was edited by this audit)

| ID | Severity | Status | Finding | Evidence / effect |
|---|---|---|---|---|
| **W590-F2** | **Medium** (documentation accuracy + red keychain-free test at HEAD) | **OPEN** | **The shipped Steer route/UI did not update the Steer availability help copy or the existing help re-audit guard.** The SW-577 handoff §2.2 required the help text to be updated in the same change that exposes the route. SW-583 shipped the route + a visible `Steer…` button, but `contextualHelp.js` / `docs/help/shall-help.v1.json` still state “Steer is unavailable — there is no Steer button, route, command or hidden keyword”, the `steer` capability flag and `queue.steer` inventory action are `unavailable`, and the note still cites the old `706e94a` source scan. Existing `v10-h03-help-reaudit.test.js:728` (`APP_SRC` must not contain `\bsteer\b`) now fails. | `node --test apps/local-runtime/test/v10-h03-help-reaudit.test.js` → **19 pass / 1 fail** at `bab8b14c`; the same command at pre-fix `a90322cd` → **20/20**. Stale sources: `packages/shall-product/src/contextualHelp.js:1552–1568, 1801–1818, 2202–2204`; `docs/help/shall-help.v1.json:1117, 2396, 5417–5423, 6043–6050`. Note the new Steer is **pending-prompt guidance for the next run**, not mid-run injection; the article needs accurate rewording (not just flipping availability) — the `steer an active run` label is also misleading. **Impact:** user-visible help contradicts the shipped UI, and a previously green targeted suite is red at integration HEAD. Follow-up slice (help registry + generated help JSON + the re-audit test text + possibly `v10-help-ui-wire` exclusion comments) is needed; this validation did not edit them. |
| **W590-F1** | **Low** (a11y focus continuation) | **OPEN** | **Focus drops to `<body>` after a successful Steer confirm.** `confirmQueueSteer()` calls `closeModal()` (`apps/local-runtime/src/v3-client.js:4288–4289`) which restores focus to the old Steer opener (`:27900–27906`), then awaits `reloadQueueAfterAction()` (`:4293`) → `loadQueueTray()` (`:3856`) → `renderQueueUi()` replaces `#v3-queue-ui` HTML (`:3844`), detaching the just-focused button. | Real Chromium run (§ W590-C8): right after the “Steer guidance recorded at revision 2” notice, `document.activeElement` was `{tag:'BODY', id:'', steer:null}` while the same row still had a `[data-queue-steer="<id>"]` button in the DOM (1 present). Escape and “Keep without steering” paths **do** return focus to the Steer button (asserted). **Impact:** keyboard/screen-reader users lose their position after success (next Tab restarts at the top); no data/state correctness impact. Recorded as a diagnostic in the new suite, not a failing assertion; fix would be to restore focus to the rerendered Steer/notice after `reloadQueueAfterAction()`. |

**Observation (not counted as a finding):** no w583 handoff doc or evidence JSON exists at `bab8b14c` — the brief says “w577/w583 docs/tests”, but the SW-583 slice carries only its commit message + tests (`a2724880`: 10 files, no `docs/` or `reports/`); the contract was therefore read from the SW-577 doc §2.1/§2.2 and the w583 tests. Also, `v10-r05-partial-backup-stop-evidence.test.js` / its historical evidence still say “Steer is not shipped… no Steer button, route…” — true at that slice's base, not refreshed here.

## 4. Limits (honest)

- **Evidence-level / synthetic only.** Temp-file + `:memory:` SQLite, temp dataDir, loopback synthetic IdP (`startLoopbackTestIdentityProvider`), deterministic gated worker body and injected fixed clock. No model/provider/network call, no OS process kill, no production data. Not a release GO or live qualification.
- **No full `npm test`.** Targeted keychain-free files only; no Keychain/SecureStore/credentials test or module was run or imported. The new browser case is opt-in (`SHALL_V10_R05_W590_BROWSER=1`); the default new-suite run reports **1 skipped**.
- **Browser scope.** Headless Chromium from `/tmp/w47-pw/node_modules/playwright-core` against a localhost `@hono/node-server`; UI run is in **legacy local mode** (no auth gate/session) on an in-memory DB. The authenticated owner/non-owner/401/403/405 path is proven at HTTP level with the real loopback IdP, not clicked through the browser. Not tested in Chromium: RTL/Arabic, mobile/narrow layout, actual screen-reader announcement, colour contrast, or keyboard Tab trap wrapping (existing modal trap code untouched).
- **W590-F2 is a confirmed regression, not fixed.** This validation is read-only; the help source, help JSON and re-audit test were not edited. `v10-h03-help-reaudit.test.js` is the only one of the targeted files observed red.
- **W590-F1 is observed, not asserted red.** The browser run logs the `BODY` focus value via `t.diagnostic`; the suite is 5/5 pass and does not fail on the focus observation.
- **w583 evidence gaps.** No w583 doc/evidence JSON; historical w561/w577 docs containing “Steer is not shipped” remain as of their own base. Pre-fix sensitivity used a `/tmp` `git archive` snapshot of `a90322cd` (read-only copy; no repo worktree/branch created).
- **Not tested.** No real mid-run steering exists by design (only queued/waiting); not exercised: guidance-history 100-entry cap, `guidanceHistory()` HTTP (no route), DB lock contention with external processes, multi-runtime concurrency, auth-token/API-token mode combinations, CSRF token behavior beyond the central origin/Sec-Fetch fence, large-text/Unicode guidance rendering.

## 5. Reproduction (from `.worktrees/worker-590-steer-audit`)

```bash
# new independent validation (4 HTTP; browser opt-in skipped)
node --test apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js

# new independent validation incl. real Chromium
SHALL_V10_R05_W590_BROWSER=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js

# subject tests re-run read-only
node --test apps/local-runtime/test/v10-r05-steer-route-ui.test.js                    # 3/3
node --test apps/local-runtime/test/v65-queue-goals-ui.test.js                        # 17/17
node --test apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js           # 6/6
node --test apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js     # 5/5
node --test apps/local-runtime/test/v10-r05-queue-http-steer-fault-evidence.test.js   # 6/6
SHALL_V10_R05_STEER_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test apps/local-runtime/test/v10-r05-steer-browser-e2e.test.js                # 1/1

# finding W590-F2 (expected red at HEAD, 19/20; 20/20 at pre-fix a90322cd)
node --test apps/local-runtime/test/v10-h03-help-reaudit.test.js

# adjacent help suites (green)
node --test packages/shall-product/test/contextualHelp.test.js   # 20/20
node --test packages/shall-product/test/helpCenter.test.js       # 19/19

node --check apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js
node scripts/secret-scan.mjs
```
