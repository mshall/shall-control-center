# V10 PWR — SW-629 independent validation of the wired read-only readiness slice (PWR-01/03/05/09/R02)

> **Status:** **PASS_WITH_FINDINGS (one Low, non-blocking, trusted-input shape observation) · INDEPENDENTLY VALIDATED · KEYCHAIN-FREE TARGETED · HEADLESS CHROMIUM TESTED.**
> **Task:** `SW-629/PWR-01/03/05/09/R02` (independent validation only, NO source edits) · **Branch:** `swarm/v10-pwr-readonly-wiring-independent-validation` · **Base:** `5f847405f935da5ceda744b5403a84e0fc701917` · **Worktree:** `.worktrees/worker-629-pwr-wired-audit`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-629/PWR-01/03/05/09/R02` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64
> **Subject under test (read-only):** `apps/local-runtime/src/v7PowerRecoveryWiring.js`, the additive power-recovery panel/loader in `apps/local-runtime/src/v3-client.js`, the additive route registration/option in `apps/local-runtime/src/app.js`, and `packages/shall-product/src/powerRecovery.js` (F1–F7 fixed state), on the base above.
> **No source, existing test, doc, evidence or lockfile was edited. No full `npm test`; no Keychain/SecureStore/credentials test; no live hardware/network/power probe or action.**
> **ADDENDUM (SW-630):** the single Low finding W629-O1 (trusted `evidence` shape) is **FIXED** on base `6490a2f9`; see §9 below and `v10-pwr-evidence-shape-fix.md`. This audit record remains the historical state at base `5f847405`.

---

## 1. Scope — exactly three NEW files

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-pwr-readonly-wiring-validation.test.js` | **NEW** — 14 audit-owned `node:test` cases (7 F1–F7 pure spot-checks, 1 Low observation characterisation, 5 real-HTTP/static checks, 1 opt-in Chromium E2E). Default run: 13 pass + 1 skip; with `SHALL_W629_PWR_UI_E2E=1`: 14 pass. |
| `docs/implementation/workstreams/v10-pwr-readonly-wiring-validation.md` | **NEW** — this record. |
| `reports/evidence/v10-pwr-readonly-wiring-validation-2026-12-23.json` | **NEW** — machine-readable verdict, checks, findings, sensitivity, verification and limits. |

**Not edited:** all production code, existing tests/docs/evidence, lockfiles, migrations, dependencies. No merge/rebase/push. The audit only reads the base/current tree and its own new files.

The audit used **new fixtures** (clock `2026-12-23T22:11:00.000Z`, account `https://id.w629-audit.example.test` / `acct-w629-audit-6d2f`, distinct agent/tool/device/evidence/effect ids) and its own assertions; it did not import or reuse w606/w620/w623/w626 helpers or constants.

---

## 2. Result by assigned requirement

| # | Assigned check | Independent result | Main evidence (this audit's test) |
|---|---|---|---|
| V1 | Absent-default readiness | **PASS** — owner GET 200; `readOnly:true`, `actionsAvailable:false`, `syntheticOnly:true`, `probesPerformed:false`; **12/12 checks untested, 9/9 capabilities untested, 70/70 matrix rows untested** (`recoveryMs:null`, `dataLoss:null`, summary supported 0/untested 70); 5/5 models untested; **Intel `MacBookPro16,1` present, architecture x86_64, status untested, untested 14, `inheritsAppleSiliconStartupBehavior:false`**; relay untested, `usableForWake:false`; power state `unreachable` / `no_fresh_evidence` / `unknown`; power `{acConnected:null,batteryPercent:null,present:null}`; provenance `absent_default`; `limits.realPowerActions:0`, `realNetworkActions:0`. | `W629 HTTP default...` |
| V2 | Trusted server-injected input + clock | **PASS** — a synchronous zero-arg `powerRecoveryInput` factory + server `v7Now` reaches `verdict:'ready'` only for the injected Intel facts + own model-bound x86_64 hardware evidence + fresh relay heartbeat at the server clock; 12/12 checks and 9/9 capabilities supported; powerState `sleep`/`host_reported_sleep`; power `{acConnected:true,batteryPercent:71,present:true}` (71% injected). Factory called **0** times for 401/403/405 and **once** per allowed owner GET. | `W629 HTTP injected...` |
| V3 | Apple Silicon evidence never promotes Intel | **PASS** — injected `modelId` Intel + Intel facts + M5-bound arm64 evidence: verdict **untested**, model supportStatus untested, rejected code `evidence_model_mismatch`; Intel stays 0 supported / 14 untested and every Intel matrix row untested. The same M5 evidence only fills its own `relay-down` row (matrix supported 1, untested 69). | `W629 HTTP cross-model...` |
| V4 | No request/query/header spoof | **PASS** — crafted query (`now=0`, `verdict=ready`, `modelId=…`, `owner=attacker`, encoded `powerRecoveryInput`) returns a body **deep-equal** to the clean owner response; arbitrary input/now/verdict headers are ignored (deep-equal); `x-shall-owner-id` / `x-shall-role` are rejected 400 `principal/self-asserted-identity` with no verdict. A non-truthful configured result stays unchanged by query/header. | `W629 HTTP default...`; `W629 HTTP injected...` |
| V5 | Auth + method + no actions | **PASS** — anonymous GET 401 `auth/not-signed-in` (POST 401 too); signed-in non-owner GET 403 `authz/route-not-wired` and POST 403 with no `Allow`; owner GET 200 with `cache-control: no-store`, content-type JSON; owner POST/PUT/PATCH/DELETE/**OPTIONS** all **405** `powerRecoveryRoute/method_not_allowed` + **`Allow: GET`** + `no-store`. Candidate action paths (`wake`, `sleep`, `lock`, `restart`, `shutdown`, `execute`, `ac-restore`, `keep-awake`, `action`) POST are 4xx, return no verdict and no `ok:true`; no action route exists. Static: only one `/api/…` literal (the readiness path) and one `app.all(POWER_RECOVERY_ROUTE_PATH)`; no `app.get/post/put/patch/delete`; only import is the pure model. | `W629 HTTP default...`; `W629 static...` |
| V6 | DB/row counts unchanged, sanitized/no path | **PASS** — full `sqlite_master` table row-count snapshot identical before/after the whole request matrix (default and injected/fail-closed cases); `workforce_settings` power-recovery rows 0; response text contains no temp dir, `runtime.sqlite`, `/Users/`, `/tmp/`, `at Object.`, `Error:`, or `stack`. Malformed trusted input is generic 500 `powerRecoveryRoute/invalid_configuration`, no report/verdict/readiness, no "not an object"/"plain object" text; a query spoof cannot replace it with ready. | `W629 HTTP default...`; `W629 HTTP fail-closed...` |
| V7 | My Devices panel read-only (real Chromium) | **PASS** — headless Chromium **161.0.8219.4**, real temp `createApp` (temp SQLite file) + loopback synthetic IdP + throwing `pluginConnectionVaultFactory` sentinel (keychain-free). EN 1440×900: title `Device Power & Recovery`, verdict untested, **12/12 checks, 9/9 capabilities, 5/5 models untested**, Intel `MacBookPro16,1` untested, relay untested, state Unreachable. **Only one button in the panel (Refresh)**; `nonRefreshButtons:[]`; zero `data-power-recovery-action` attributes; no-actions note present. | `W629 Chromium E2E...` |
| V8 | One GET on open / no polling / Refresh | **PASS** — power-recovery request count after open **1**; after 1.3 s idle still **1**; explicit Refresh click **+1** (total 2); locale reload **+1** (total 3). All 3 are plain `GET /api/v1/v7/power-recovery/readiness`, empty query, `postData:null`; no POST. Console errors 0, page errors 0, server errors 0. | `W629 Chromium E2E...` |
| V9 | EN/AR/RTL/390 no overflow | **PASS** — document and panel `scrollWidth === clientWidth`: EN 1440 (1440/1440, panel 978/978), EN 390 (390/390, panel 364/364), AR 390 (390/390, panel 364/364), AR 1440 (1440/1440, panel 978/978). AR: `lang=ar`, `dir=rtl`, Arabic title `طاقة الجهاز والاستعادة`, verdict `غير مُختبر`, state `غير قابل للوصول`, relay `غير مُختبر`, no-action note `لا أزرار إجراء`; still 12 checks / 9 caps / 5 models and one Refresh button. | `W629 Chromium E2E...` |

Response shape cross-check: `schema shall.powerRecoveryWiring.route.v1`, `version 1`, `route {method:'GET', path}`, `actor.source:'verified_session'` with non-empty userId/accountId, `asOf` = injected server clock ISO (`2026-12-23T22:11:00.000Z`), `limits` flags `syntheticOnly:true`, `probesPerformed:false`, `realPowerActions:0`, `realNetworkActions:0`, `publicPortsAllowed:false`.

---

## 3. Model F1–F7 — independent spot-checks (own fixtures/clock)

All seven prior W623 findings behave as fixed in the current pure model. These are independent spot-checks of the fixed contract, not a new full-model audit.

| ID | Independent check | Result |
|---|---|---|
| **F1** | Evidence lacking/blank/null `modelId` for Intel, M5 Pro, Mac mini; wrong modelId for Intel; unbound evidence in matrix. Positive: own-bound Intel pass reaches ready. | **PASS** — unbound evidence rejected `evidence_model_missing`, `accepted.length 0`, verdict/model untested for all three; Apple-Silicon-bound pass for Intel rejected `evidence_model_mismatch`; unbound matrix evidence leaves 70/70 untested; bound Intel pass still ready. |
| **F2** | Relay variants `trusted:false`, `independent:false`, `alwaysOn:false`, `available:false`, `publicPortsExposed:true`, `publicPort:true`, `portForwarding:true`, `publicPorts:['443']`, `kind:'vendor-relay'`. | **PASS** — every variant: readiness not ready, relay `usableForWake:false` (untested/unsupported); `derivePowerState` → `state:'unreachable'`, `relayAvailable:false`, `relayUsableForWake:false`. Control (trusted fresh relay + reachable host + fresh authenticated health) is `ready`. |
| **F3** | Target scopes missing, `null`, string, number, object, boolean, `[]`, wrong scope. Valid scope baseline. | **PASS** — every invalid shape refused `target_scope_missing`, `allowed:false`, `executed:false`; valid explicit `workspace.power.transfer` array allowed. |
| **F4** | 3 identical duplicate effect entries; duplicate with conflicting status/kind; target `appliedEffectIds`; unique ids. | **PASS** — one `effectsToRun` entry for the duplicate id, 2 deduplicated (`duplicate_effect_id`); conflicting duplicates refuse `duplicate_effect_id_conflict` and never queue both; applied id skips; unique ids queue 2. |
| **F5** | No injected clock; missing heartbeat; 30-day-stale heartbeat; fresh clock+heartbeat. | **PASS** — no clock: readiness `verdict:'untested'`, `asOf:null`, `clock_not_injected`, relay untested `relay_clock_missing`; no heartbeat: untested `relay_heartbeat_missing`, `heartbeatFresh:false`; stale: relay untested `relay_heartbeat_stale`, not ready; fresh: ready with relay supported/`heartbeatFresh:true`. |
| **F6** | Remove each of the 12 readiness fact groups in turn; battery-only removal. | **PASS** — all 12 removals leave `summary.checks.supported < 12` and verdict never ready; battery-only → `verdict:'limited'`, 9/9 capability rows still supported, battery check untested, `readiness_checks_not_all_supported`. |
| **F7** | `[fail, pass]` and `[pass, fail]` matching Intel evidence in readiness and matrix; non-matching failure; pass-only. | **PASS** — both orders: `supportStatus:'unsupported'`, `verdict:'unsupported'`, all capabilities unsupported; matrix `relay-down` row unsupported with `recoveryMs:null`, `dataLoss:null`, summary supported 0; M5 failure does not taint Intel; pass-only still ready. |

---

## 4. Finding (new; non-blocking)

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W629-O1** | **Low** (trusted-input shape / report consistency) | **OPEN — observation, no source edit by audit** | A **single evidence object** (not an array) in the trusted server option `powerRecoveryInput.evidence` promotes **readiness** to `ready` but is **ignored by the matrix**. `buildPowerRecoveryReport` passes `input.evidence` unchanged to `evaluatePowerReadiness` (which accepts a lone object by wrapping it) while it passes only `Array.isArray(input.evidence) ? input.evidence : []` to `buildPowerRecoveryMatrix`. With one matching Intel evidence object carrying `caseId:'relay-down'`, the report is `verdict:'ready'` with 12/12 checks supported, yet `matrix.summary.supported:0`, `untested:70`, Intel model summary `untested`, and the relay-down row `untested`. Wrapping the same object in an array yields model row `supported`, matrix supported 1/untested 69. |

**Reachability / impact:** only a server-owned option (not request-derived; no query/header/body path; no Apple-Silicon→Intel or missing-modelId promotion; no action). The inconsistency is conservative for the matrix (under-reports), but the same response says "ready" while its matrix says all-untested. Suggested follow-up (owner choice, not edited): normalise single-object evidence to a one-element array for both evaluations, or reject non-array `evidence` at the report boundary. Characterisation test: `W629 OBSERVATION O1 ...`.

No other finding was raised; W623-F1..F7 are confirmed fixed by the independent spot-checks above.

---

## 5. Pre-fix sensitivity (base `e630bbb3`) — feasible and run

On `e630bbb3` (the w620 base before the wiring): **no power-recovery route/UI existed**, and the old pure model (SHA-256 `4842469c225a4a1dfe6f89601a39a39373c0c035446ada1b876e84156f9ccbea`, current model `0ee14b53…2d91`) exhibited all seven old defects. A temp archive of the base was probed with the same keychain-free sentinel; no repo file was changed.

| Probe | Base `e630bbb3` | Current `5f847405` | Sensitive? |
|---|---|---|---|
| Route presence in `createApp` route table | **0** power-recovery routes | 1 (`GET` readiness) | yes |
| Unauthenticated `GET /api/v1/v7/power-recovery/readiness` | **404**, no `verdict` | 401 (not-signed-in) / 200 owner | yes |
| `app.js` power-recovery references; `v3-client.js` `data-power-recovery` refs | 0; 0 | present | yes |
| F1 unbound x86_64 evidence (Intel facts) | verdict **ready** | untested | yes |
| F2 relay `publicPort:true` + fresh host/health: state | **ready** | unreachable | yes |
| F3 missing target scopes: `allowed` | **true** | false | yes |
| F4 duplicate effect ids: `effectsToRun.length` | **2** | 1 | yes |
| F5 no injected clock: verdict | **ready** | untested | yes |
| F6 battery facts removed: verdict | **ready** | limited | yes |
| F7 fail-then-pass Intel: `supportStatus` | **supported** | unsupported | yes |

All seven spot-checks are sensitive to the fix; the route-level validation would not find a route at the pre-fix base. Details in the evidence JSON `preFixSensitivity`.

---

## 6. Verification actually run (targeted, keychain-free)

| Command | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| `node --test apps/local-runtime/test/v10-pwr-readonly-wiring-validation.test.js` (default) | 14 | 13 | 0 | 1 (opt-in Chromium) |
| `SHALL_W629_PWR_UI_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_W629_PWR_UI_E2E_EVIDENCE=/tmp/w629-ui-e2e.json node --test …validation.test.js` | 14 | 14 | 0 | 0 |
| All seven keychain-free PWR files together, with the new E2E enabled: `packages/shall-product/test/{powerRecovery,v10-pwr-model-independent-validation,v10-pwr-model-findings-regression}.test.js` + `apps/local-runtime/test/{v10-pwr-readonly-wiring,v10-pwr-readonly-http,v10-pwr-readonly-ui,v10-pwr-readonly-wiring-validation}.test.js` | **114** | **113** | **0** | **1** (existing w620 Chromium opt-in, not enabled) |
| Existing six-file baseline before adding the audit test | 100 | 99 | 0 | 1 (w620 Chromium opt-in) |
| `node scripts/secret-scan.mjs` (after staging only the three new files) | — | — | 0 findings | — |
| `git diff --check` | — | — | clean | — |

The opt-in Chromium E2E ran at 1440×900 and 390×844; evidence was written to the audit's E2E JSON (viewport proof in the permanent evidence JSON). Browser version 161.0.8219.4. No full `npm test`, no workspace-wide suite, no Keychain/SecureStore/credentials test, no live provider/relay/hardware call. Every `createApp` in the audit used the throwing `pluginConnectionVaultFactory` sentinel and a temp SQLite FILE + temp dataDir.

---

## 7. Limits (honest gaps — not claimed)

* **Independent validation only**; no source change, merge, rebase or push. One Low observation W629-O1 remains (trusted-input shape); not a release GO/qualification.
* **Synthetic-only fixtures.** All facts, clocks, observations, accounts, evidence, effects and the loopback IdP are audit-authored. No real Intel MacBook Pro 16,1 / M5 Pro hardware, battery, thermal, power, relay, network, account or Wake-on-LAN path was observed or changed. All 70 matrix rows remain untested with null timings; no hardware evidence is claimed.
* **No action exists and none was attempted:** no wake, AC restore, keep-awake, lock, sleep, restart or shutdown; candidate action paths were only negative HTTP probes.
* **Chromium E2E is headless desktop viewport emulation** (1440×900 / 390×844) on the absent-default report only; no physical device, Safari/WKWebView, screen reader or pixel-diff. Server-side non-owner/401/403 behavior is covered by `createApp` HTTP, not by a second Chromium login (the w620 VM has a non-owner zero-request test and was re-run in the targeted baseline).
* **F1–F7 were spot-checked**, not exhaustively re-audited; primary gates rely on the w606/w623/w626 suites re-run in the 114-test baseline.
* **Keychain-free targeted tests only** per the critical stop; no full suite was run, so unrelated existing tests/pins were not checked.
* **Pre-fix sensitivity** used a temp archive and the old model file; it does not imply the old route could be tested end-to-end (it did not exist).
* The evidence JSON is authoritative for machine-readable detail; this doc summarises it.

---

## 8. Evidence labels

* **INDEPENDENTLY_VALIDATED / FIXTURE_TESTED / HEADLESS CHROMIUM TESTED** — new audit test, route/UI/panel checks, F1–F7 spot-checks, pre-fix sensitivity.
* **PASS_WITH_FINDINGS** — one Low non-blocking W629-O1; no blocking finding; W623-F1..F7 confirmed fixed.
* **NOT A RELEASE GO / SYNTHETIC ONLY / NO LIVE PROBE / NO HARDWARE EVIDENCE** — read-only, server-injected facts only.

---

## 9. Addendum — SW-630 resolution of W629-O1 (2026-12-23)

> **Status:** **W629-O1 FIXED · FIXTURE_TESTED (keychain-free, synthetic)** on branch
> `swarm/v10-pwr-evidence-shape-fix` (base `6490a2f9`), task `SW-630/PWR-01/03/05/09`.
> Still read-only, server-injected, synthetic-only; not a release GO and no hardware evidence.

Chosen fix (the owner choice from §4): **normalise a single evidence object to a one-element
array at both boundaries** rather than rejecting it.

| File | Change |
|---|---|
| `packages/shall-product/src/powerRecovery.js` | New exported pure `normalizePowerRecoveryEvidence(evidenceInput)`: an array passes through; one non-null object becomes `[object]`; null/undefined becomes `[]`; any other single value is wrapped and then rejected/skipped by the unchanged binding gates. `assessModelSupport` (readiness) and `buildPowerRecoveryMatrix` both call this helper. |
| `apps/local-runtime/src/v7PowerRecoveryWiring.js` | `buildPowerRecoveryReport` now passes the same normalized list to `buildPowerRecoveryMatrix` (the old `Array.isArray(input.evidence) ? input.evidence : []` dropped a lone object). `evaluatePowerReadiness` receives the trusted input unchanged and normalizes internally. |
| `apps/local-runtime/test/v10-pwr-readonly-wiring-validation.test.js` | The `W629 OBSERVATION O1` characterisation test is flipped to `FIXED by SW-630`: object shape must equal array shape (same verdict/readiness/matrix/models), unbound single objects promote neither boundary, lone failed object stays sticky-unsupported. |
| `packages/shall-product/test/v10-pwr-evidence-shape-regression.test.js` | **NEW** — 5 pure tests: normalizer shapes, readiness/matrix parity, modelId+architecture binding for single objects, kind/passed gates, non-object evidence. |
| `apps/local-runtime/test/v10-pwr-evidence-shape-regression.test.js` | **NEW** — 4 report-boundary tests: report parity single object vs `[object]`, unbound/wrong-model/wrong-architecture refusal, synthetic/failed gates, absent/non-object fail-closed. |

**Fixed contract.** The exact W629 O1 object-shape input (matching Intel
`macbook-pro-16-2019-intel`, `architecture:'x86_64'`, `buildArchitecture:'x86_64'`,
`kind:'hardware'`, `passed:true`, `caseId:'relay-down'`, `recoveryMs:41000`, `dataLoss:false`,
12/12 supported facts) now yields `verdict:'ready'`, `matrix.summary.supported:1`,
`untested:69`, relay-down row `supported` (recoveryMs 41000, dataLoss false), Intel model
`partial` (1 supported / 13 untested) — the same matrix, readiness and models as the
`[evidence]` shape. Unbound / blank / wrong-model / wrong-architecture single objects promote
neither readiness nor matrix (still `untested`; matrix supported 0 / untested 70). No binding
is bypassed: the same non-empty matching `modelId` + matching `architecture` (plus build,
kind, passed) checks apply to a normalized single object.

**Targeted keychain-free verification** (no full `npm test`; no Keychain/SecureStore/credentials
test): `node --test` on the w606/w623/w626 pure suites + this w629 validation file →
**91 tests, 90 pass, 0 fail, 1 skip** (opt-in Chromium E2E, not enabled). Adding the five w620
wiring/http/UI files and the two new SW-630 regression files →
**123 tests, 121 pass, 0 fail, 2 skip** (both opt-in Chromium). `node scripts/secret-scan.mjs`
→ 0 findings; `git diff --check` clean. See `reports/evidence/v10-pwr-evidence-shape-fix-2026-12-23.json`.

**Limits.** Synthetic fixtures only; no real hardware/power/relay/network action; still
read-only with no action endpoint; the two opt-in Chromium tests were not enabled. This
addendum fixes only W629-O1 (evidence-shape consistency). Other pre-existing evidence-field
gate differences between readiness and matrix (e.g. `platform` / `modelIdentifier` fields)
were not changed.
