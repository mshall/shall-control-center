# V10 POWER-RECOVERY — READ-ONLY owner route + My Devices panel (PWR-01/03/05/09)

> **Status:** BUILT · FIXTURE_TESTED · VM_TESTED · OPT-IN CHROMIUM TESTED. **NOT MERGED.** No real hardware, power, relay or battery fact was probed or changed.
> **Branch:** `swarm/v10-pwr-readonly-runtime-api-ui` · **Base:** `e630bbb3`
> **Worktree:** `.worktrees/worker-620-pwr-readonly-wire` · **Task:** `SW-620 / PWR-01/03/05/09`
> **As of:** 2026-12-23 (Asia/Dubai) · keychain-free targeted tests only (no full `npm test`, no Keychain/SecureStore/credentials test)

**Directive anchors:** w606 pure model `packages/shall-product/src/powerRecovery.js` (PWR-01/03/05/09) and its handoff `docs/implementation/workstreams/v10-pwr-readiness-capability-model.md`; the existing owner-only route pattern (`v7ContextQualityWiring.js` / `contextQualityRoute.js`) and the existing `v7-client` settings-card contract. No help content, qualification, restore, account-security, rich-response or workspace-tree file was touched.

---

## 1. Files changed (additive, scoped)

| File | Change |
|---|---|
| `apps/local-runtime/src/v7PowerRecoveryWiring.js` | **NEW** (343 lines) — trusted-input builder + framework-free owner-only GET handler + thin Hono `app.all` adapter. |
| `apps/local-runtime/src/app.js` | **3 same-line additive edits; line count unchanged at 16,284** (was 16,284 at `e630bbb3`): import appended to the `v7ReadinessHistory` import line; `powerRecoveryInput = null` added to the `v7Now` option line; `registerV7PowerRecoveryRoute(app, …)` appended to the once-per-app `registerV7ContextQualityRoute` line. No new app.js line, no extraction. |
| `apps/local-runtime/src/v3-client.js` | `+263` lines (33,562 → 33,825): My Devices (Remote Control view) `Device Power & Recovery` read-only panel + owner-only on-open loader. |
| `apps/local-runtime/test/v10-pwr-readonly-wiring.test.js` | **NEW** (12 pure keychain-free tests: builder, handler, spoof, scope, app.js budget). |
| `apps/local-runtime/test/v10-pwr-readonly-http.test.js` | **NEW** (3 real `createApp` HTTP tests: temp SQLite file, temp dataDir, loopback test IdP, owner + real signed-in non-owner + anonymous). |
| `apps/local-runtime/test/v10-pwr-readonly-ui.test.js` | **NEW** (7 Node-VM UI tests + 1 opt-in Chromium E2E that also covers Arabic/390). |
| `reports/evidence/v10-pwr-readonly-ui-e2e.json` + `reports/screenshots/w620-pwr-recovery-*.png` | Opt-in Chromium run evidence + 3 screenshots (1440 EN, 390 EN, 390 AR). |
| this doc | Handoff/limits. |

No change to `packages/` (w606 pure model untouched), help content (w621), qualification (w625), restore/account/rich/tree, CSS, migrations, lockfiles or dependencies.

---

## 2. Server API (one owner-only READ-ONLY route)

```
GET /api/v1/v7/power-recovery/readiness
```

* **Owner-only:** signed-out → `401 auth/not-signed-in`; signed-in non-owner → `403 authz/route-not-wired` from the central auth gate (default-deny). The handler additionally re-validates the verified session context and requires `isOwner(authContext) === true` before reading; a malformed/revoked context is `401 auth/invalid-context`.
* **GET only:** registered with `app.all`, so an authenticated owner's `POST`/`PUT`/`DELETE` reaches an explicit `405 powerRecoveryRoute/method_not_allowed` with `Allow: GET`. No POST/execute route exists anywhere for power recovery.
* **Read-only:** no storage, no scheduler, no probes, no side effects. Response `readOnly:true`, `actionsAvailable:false`, `syntheticOnly:true`, `probesPerformed:false`; `Cache-Control: no-store`.
* **Facts come ONLY from the trusted server value:** `createApp({ powerRecoveryInput })` (absent by default). The option may be a plain object, or a synchronous zero-argument factory returning one. The object is passed to the pure evaluators unchanged: `modelId` / `facts` / `evidence` → `evaluatePowerReadiness`, `evidence` → `buildPowerRecoveryMatrix`, `observation` → `derivePowerState`. The clock is the server's `v7Now`; query, headers, params, cookies and bodies are **never read** (the reader function takes zero arguments).
* **Absent input is honest:** `evaluatePowerReadiness({})` → `verdict: "untested"` (12/12 checks untested, 9/9 capabilities untested, relay `untested`, `usableForWake:false`); `derivePowerState({})` → state `unreachable`, reason `no_fresh_evidence`, confidence `unknown`; `buildPowerRecoveryMatrix({})` → 70/70 rows `untested`, `recoveryMs:null`, `dataLoss:null`. The Intel `MacBookPro16,1` catalog row is present and explicitly `untested` (0 supported / 14 untested). Nothing is inferred from another architecture.

### Response shape (top-level keys)

`schema` (`shall.powerRecoveryWiring.route.v1`) · `version` 1 · `route {method:'GET', path}` · `actor {source:'verified_session', userId, accountId}` · `readOnly:true` · `actionsAvailable:false` · `syntheticOnly:true` · `probesPerformed:false` · `asOf` · `provenance {source:'server_injected'|'absent_default', provided, requestDerived:false, probesPerformed:false}` · `verdict` · `readiness` (full pure report: checks, capabilities, summary, relay, power, restrictions, help ids, model) · `powerState` (pure state report) · `power` · `relay` · `matrix` (70 rows + 5 model summaries) · `models` (catalog + live status/counts + `modelIdentifier`) · `states` · `limits` (`POWER_RECOVERY_LIMITS`) · `limitations` (8 fixed content-free strings).

**Error codes:** `auth/not-signed-in`, `auth/invalid-context`, `authz/route-not-wired`, `powerRecoveryRoute/method_not_allowed` (405 + Allow:GET), `powerRecoveryRoute/invalid_configuration` (bad trusted input/clock → generic 500, no raw error text), `powerRecoveryRoute/invalid_reader_result`, `powerRecoveryRoute/internal_error`.

No `/models` route was added (the matrix is part of the same readiness response; fewer routes = smaller surface).

---

## 3. UI — My Devices → Device Power & Recovery (read-only)

Location: the v3 **Remote Control view** (the My Devices workspace surface), rendered by `renderRemote()` as a new `.card` with `data-power-recovery-panel="1"` / `data-power-recovery-read-only="1"`. The existing Remote Control cards are unchanged.

* **On-open GET only / no polling:** the `loadCurrentView()` remote-view branch (after `loadRemote()`) does one `GET /api/v1/v7/power-recovery/readiness`; device-revoke re-renders (`loadRemote()`) do not refetch it. No timer/`setInterval`/`setTimeout` is added. The only other read is an explicit Refresh button click (also a single GET). Re-renders use the saved state without refetching; the VM test steps all pending timers and confirms no second call.
* **Owner-only without a request:** a signed-in account positively known as non-owner (`state.auth.user.isInstanceOwner === false`) sends **zero** power-recovery requests and shows an owner-only note. A 401/403 response clears any saved report and shows the owner-only state; invalid responses fail closed to a generic error (never Ready).
* **Honest defaults:** verdict badge `untested` (`Untested` / `غير مُختبر`), 12/12 untested checks, 9/9 untested capabilities, relay `untested`, state `Unreachable — no_fresh_evidence`, matrix `70 / 70 untested`, Intel row shows `MacBookPro16,1` and `Untested · 14/14`. The sentinel is `data-power-recovery-verdict`; a void/report can never paint `ready` when `readOnly!==true`, `actionsAvailable!==false`, `syntheticOnly!==true` or `probesPerformed!==false`.
* **No action controls:** the only button in the loaded panel is Refresh (`data-power-recovery-refresh`); there is no wake / AC / lock / sleep / restart / shutdown control and no `data-power-recovery-action` element. The panel says so explicitly (`data-power-recovery-no-actions`).
* **EN + AR labels / RTL:** all titles, statuses, section labels, empty/blocked/error messages and the capability note have English and Arabic strings; the pure model's bilingual `label.en/label.ar` is used for each check and capability. `currentLocale()` reads `documentElement.lang`; the locale switch sets `dir=rtl`. Numeric ratios use `dir="ltr"` so Arabic shows `0 / 12` correctly.
* **390px:** reuses the existing token-only `.card` / `.v7-kpi-grid` / `.v7-dl` / `.table-wrap` / `.message-table` classes; no new CSS and no inline fixed pixel width in the panel. Live Chromium measured `document.scrollWidth === clientWidth` at 1440 and 390 (EN + AR), and the panel's `scrollWidth === clientWidth`.
* **No secrets:** the panel renders only ids/statuses/reason codes/pure model labels; no credentials, paths, or raw server error text are echoed. Requests are plain GETs with no query string or body.

**Data driving the panel** (all from the route response; UI computes nothing about hardware): KPI strip (verdict, checks, capabilities, power state, matrix), provenance/no-probe line, readiness checks list (12), capability availability list (9), power state + power facts + relay status, per-model matrix table (5 models incl. Intel `MacBookPro16,1`), no-actions note, and a collapsed `<details>` with the route's limitations.

---

## 4. Verification actually run (keychain-free, targeted)

```bash
node --test packages/shall-product/test/powerRecovery.test.js
# 37 pass / 0 fail  (w606 pure model untouched)

node --test apps/local-runtime/test/v10-pwr-readonly-wiring.test.js
# 12 pass / 0 fail

node --test apps/local-runtime/test/v10-pwr-readonly-http.test.js
# 3 pass / 0 fail  (real createApp, temp SQLite FILE + temp dataDir + loopback test IdP; owner 200 / non-owner 403 / anonymous 401 / owner POST·PUT·DELETE 405 + Allow:GET; query/body spoof ignored; self-asserted identity header 400; DB table counts unchanged; invalid trusted input 500 fail-closed)

node --test apps/local-runtime/test/v10-pwr-readonly-ui.test.js
# 7 pass / 0 fail / 1 skipped (opt-in Chromium default-skipped) — Node VM:
#   honest default + 1 GET on open + no action buttons + no fake ready
#   Refresh click = exactly one more GET, no POST/action call
#   non-owner UI = zero requests; server 403 fails closed and clears data
#   invalid/falsely-ready response fails closed
#   Arabic RTL labels + 390px-safe markup (12 checks / 9 capabilities / 5 models)
#   data comes only from the response; no secrets echoed
#   UI source contains no setInterval/setTimeout/polling or write helper

SHALL_V10_PWR_UI_E2E=1 \
SHALL_V10_PWR_UI_E2E_SCREENSHOT_DIR=/tmp/w620-pwr-shots \
SHALL_V10_PWR_UI_E2E_EVIDENCE=/tmp/w620-pwr-ui-e2e.json \
node --test apps/local-runtime/test/v10-pwr-readonly-ui.test.js
# 8 pass / 0 fail (opt-in real headless Chromium + temp createApp + loopback test IdP):
#   signed-in owner → My Devices view at 1440×900 and 390×844, then Arabic RTL after reload
#   exactly 1 GET on open, no additional request after >1s idle, no console/page/server errors
#   verdict untested; 12/12 checks, 9/9 capabilities, 5/5 models untested; Intel shows MacBookPro16,1
#   document + panel scrollWidth <= clientWidth at 1440 and 390 (EN + AR)
#   only Refresh button exists; no action attribute; Arabic labels + dir=rtl
#   throwing pluginConnectionVaultFactory sentinel never fired (Keychain-free)
# Evidence: reports/evidence/v10-pwr-readonly-ui-e2e.json
# Screenshots: reports/screenshots/w620-pwr-recovery-{1440-en,390-en,390-ar}.png

node --test apps/local-runtime/test/v7-remote-ui.test.js     # 7 pass — existing Remote Control VM contract intact
node --test apps/local-runtime/test/v65-settings-ux.test.js  # 7 pass — pinned settings 15/20/3 contract intact

node scripts/secret-scan.mjs   # secret scan passed: 2258 tracked text files, 0 findings (current tree only)
```

**Keychain stop honored:** no full `npm test`, no workspace-wide suite, no Keychain/SecureStore/credentials test was run. Every executed test above is pure/VM/keychain-free; the two `createApp`-based tests inject `pluginConnectionVaultFactory: () => { throw new Error('keychain-free sentinel') }` so any vault creation would fail loudly. No `SHALL_*` credential/provider env is used beyond the existing loopback test IdP fixture.

**Not run (intentionally):** full suite, any keychain/credential/plugin-connection test, any live network/provider/relay call, any real OS power/battery/network/device probe.

---

## 5. What is usable / limits

**Usable now**
* Owner can open **My Devices → Remote Control** and read an honest, bilingual, read-only Device Power & Recovery snapshot: verdict, 12 checks, capability availability, power state + AC/battery facts, relay status, per-model matrix.
* An operator can inject trusted facts server-side with `createApp({ powerRecoveryInput })` (object or sync factory) and the panel/route reflect them via the real evaluators (e.g. `limited` with partial facts, `ready` only with a fully supported injected fixture).
* Route-level tests can use the framework-free `createPowerRecoveryRouteHandler` and `buildPowerRecoveryReport` directly.

**Limits (not claimed)**
* **No real probes, ever, in this slice:** facts come only from the server-owned option. Production creates the app without `powerRecoveryInput`, so the UI honestly shows all-untested/unreachable. There is no OS/network/battery/device/relay probe and no spawn.
* **No actions:** no execute route, no wake/AC/keep-awake/lock/sleep/restart/shutdown button or handler, no scheduler/ledger persistence, no step-up flow. PWR-04/06/07/08 actions remain pure-model-only (w606).
* **No hardware evidence:** Intel `MacBookPro16,1` stays untested unless real matching hardware evidence is injected server-side; synthetic/test fixtures never promote anything in production.
* **No help content (w621), no qualification (w625), no restore/account/rich/tree changes**, no migrations, no new CSS.
* **No non-owner surface:** the route/panel is owner-only. The UI skip for a positively known non-owner plus server 401/403 fail-closed is the contract.
* **Live E2E is headless Chromium viewport emulation only** (1440×900, 390×844); no screen reader, physical device, Safari/WKWebView or pixel-diff baseline.
* **Existing app.js byte/hash pins from earlier rounds (e.g. 1,003,465 B / sha256 prose in old validation tests)** are necessarily stale after this legitimate additive app.js edit; the 16,284-line budget is preserved. Those unrelated pinned tests were not edited here — the Lead/integrator should re-pin them as usual. No full suite was run to discover any other stale byte pin.
* No merge, rebase, push or full-suite run performed. Lead is the integrator.

---

## 6. Evidence labels

* **BUILT:** `v7PowerRecoveryWiring.js`, app.js wiring (3 same-line edits, 16,284-line budget preserved), v3-client My Devices panel (+263 lines).
* **FIXTURE_TESTED / VM_TESTED:** 12 unit + 3 real-HTTP + 7 VM UI tests pass; 37 w606 pure tests + 7 existing Remote Control VM + 7 settings UX VM pass.
* **OPT-IN CHROMIUM TESTED:** 8/8 pass with evidence JSON + 3 screenshots, including Arabic RTL and 390px.
* **KEYCHAIN-FREE:** throwing vault-factory sentinel; no keychain/SecureStore/credentials test run; no full `npm test`.
* **NOT MERGED / LIMITED:** read-only, server-injected facts only, no probes, no real power action, no hardware evidence, no help/qualification/restore/account/rich/tree changes.
