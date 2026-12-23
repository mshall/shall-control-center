# V10 HELP-PWR-V145 — independent static/wired audit of Help v1.4.5 PWR claims

> **Status:** **PASS_WITH_FINDINGS** — all core Help v1.4.5 Device Power & Recovery claims were independently corroborated by static source inspection, pure model/handler execution and raw evidence recomputation. **3 Low documentation-accuracy findings remain (OPEN, not edited).** This is an **AI independent static/wired audit — NOT human review**. **Help gate remains RED:** `reviewed:false`, 18 critical articles pending independent review, **0/18** independent, coverage RED, benchmark unreviewed. **No GO.**
> **Task:** `HELP-PWR-V145-INDEPENDENT-AUDIT` · **Branch:** `swarm/v10-help-pwr-v145-independent-audit` · **Base / HEAD:** `a7619b42d6ae94475c3d21ad976a02964a7f487f` · **Worktree:** `.worktrees/worker-634-help-v145-audit`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · keychain-free targeted tests only · no real account, device, network, browser, deployment or spend action

> **Addendum (w635, 2026-12-23 — Help v1.4.6):** the three Low findings below (W634-F1, W634-F2,
> W634-F3) were **addressed by the docs-only w635 pass** in Help v1.4.6
> (`swarm/v7-pwr-help-v146-fixes`, fix commit `f215a91a`). The v1.4.5 audit text below is kept
> as the historical record and is not rewritten; see §8 for the fix status and new identities.
> Help remains RED and this AI audit is still NOT human review.

**Directive anchors read:** the assignment message; the product source at HEAD; Help v1.4.5 `docs/help/shall-help.v1.json`; `packages/shall-product/src/contextualHelp.js`; `packages/shall-product/src/powerRecovery.js`; `apps/local-runtime/src/v7PowerRecoveryWiring.js`; the PWR registration/default-deny gate in `apps/local-runtime/src/app.js`; the PWR panel/loader/hooks in `apps/local-runtime/src/v3-client.js`; `reports/evidence/v7-help-pwr-v145-2026-12-23.json`; the w627 H08 inventory + validation evidence; the frozen v1.4.4 PWR evidence.

---

## 1. Deliverables — three NEW files, no product/Help/ledger edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js` | **NEW** — 19 `node:test` cases: **16 invariant/negative-control checks + 3 finding-pin characterisation tests**. Pure/static imports only: `node:test`, `node:assert/strict`, `node:crypto`, `node:fs`, `node:path`, `node:url`, `node:vm` (to parse the trusted in-repo array literal), and the pure `helpCenter` / `helpQuality` / `helpBundle` / `contextualHelp` / `powerRecovery` / `v7PowerRecoveryWiring` modules. No server, browser, socket, OS/device/battery/relay/network probe or Keychain/SecureStore access. |
| `docs/implementation/workstreams/v10-help-pwr-v145-independent-audit.md` | **NEW** — this audit record. |
| `reports/evidence/v10-help-pwr-v145-independent-audit-2026-12-23.json` | **NEW** — machine-readable verdict, counts, findings, verification, limits. |

**Not edited:** any product source; Help source `docs/help/shall-help.v1.json`; `packages/shall-product/src/contextualHelp.js`; `apps/local-runtime/src/v3-client.js`; `apps/local-runtime/src/app.js`; `apps/local-runtime/src/v7PowerRecoveryWiring.js`; ledger verdicts; `CURRENT_CHECKPOINT.md`; `README.md`; R01 report/evidence; any existing test/pin; any v1.4.4/v1.4.5 evidence file. No merge, push, rebase, worktree change or dependency change.

---

## 2. Method — independent recomputation, not trust in w633's pins

1. **Identity and counts** recomputed from `docs/help/shall-help.v1.json` (bytes, sha256, `helpSourceHash`, articles/critical/sections/examples/interactive/errorCodes/flags/queries).
2. **Review gate** recomputed through the real `checkHelpCoverage()` + `auditHelpQuality()` code at an audit-owned clock (`2026-12-23T23:15:00Z`).
3. **Contextual truth** recomputed from `listContextualHelpEntries()` / `answerContextualHelp()` and the parsed `HELP_CONTEXTUAL` embed in `v3-client.js` (all 101 ids, EN+AR title+answer equality), plus `HELP_HOOK_SPECS_EXPANDED` parsed from the same file (384 specs / 132 triggers / 176 ids; PWR 60/37/36; 3 unmapped).
4. **H08** re-derived from the 1039 raw `inventory.items` rows (hook presence from `helpHookKind`; `?` triggers from the label/aria/title regex and the `data-help-trigger=` action prefix); inventory sha256 checked against the validation evidence pin.
5. **Actual route behaviour** exercised via the framework-free `createPowerRecoveryRouteHandler` + `buildPowerRecoveryReport({ now })`: signed-out 401, non-owner 403, owner 405 + `Allow: GET` across 9 non-GET/unknown/lowercase methods, owner GET 200 + `no-store`, zero-argument reader, a Proxy that records every request-property read (only `method` + `authContext`), and getters that throw for query/body/headers/params/url/spoof fields.
6. **Static guard rails** over the wiring module, pure model, `app.js` registration/default-deny, and the v3-client PWR slice: no probe imports, fetch, child_process, timers, `Date.now`, mutating route, POST/patch helper, action attribute, or extra button; exactly two panel buttons, both `data-power-recovery-refresh`.
7. **Negative controls** prove the checks are not vacuous: tampered EN article stale phrase; tampered embed answer; deleted embed id; removed `helpHookKind` row; injectable stale claim; writable/probed payload rejection by the UI predicate.
8. **Findings pinned** as characterisation tests that assert the ACTUAL code behaviour and the existing claim text — no assertion was weakened and no product/Help file was edited.

No w633 fixture/helper was reused; only the tracked source, evidence and pure modules above were read/imported.

---

## 3. Cross-check result — Help v1.4.5 claims vs the current tree

| # | Claim under audit | Independent result | Evidence (test / source) |
|---|---|---|---|
| C1 | Source is v1.4.5: 605,764 B, raw `d5ea50aa…`, semantic `2565a683…`, 30/18/160+160/60/101/72/20/262 | **PASS** — all recomputed from the file | `AUDIT-01`; `shall-help.v1.json` |
| C2 | `reviewed:false`; 18 critical pending independent review; 0/18 independent; 37 quality findings; benchmark unreviewed; RED | **PASS** — real coverage/quality code, every `verifiedAt` null | `AUDIT-02` |
| C3 | Owner-only `GET /api/v1/v7/power-recovery/readiness`; non-GET 405 + `Allow: GET`; signed-out 401; signed-in non-owner 403 | **PASS** — handler + static gate; owner check precedes method check; central non-owner default-deny | `AUDIT-11..13`; `v7PowerRecoveryWiring.js:44,47,263-283,328-345`; `app.js:8443,3562` |
| C4 | Facts are server-injected only (`createApp powerRecoveryInput`); no request field supplies facts/clock/owner/action | **PASS** — request Proxy shows only `method` + `authContext` reads; spoof getters never fire | `AUDIT-12`; `app.js:757,8443`; `v7PowerRecoveryWiring.js:105-117,287` |
| C5 | Absent input = honest all-untested: 12 checks, 9 capabilities, 70 matrix rows, state unreachable, Intel `MacBookPro16,1` untested, no probes | **PASS** | `AUDIT-14`; `buildPowerRecoveryReport({ now })` |
| C6 | No probes / scheduler / power action or command endpoint or button / polling timer / persistence | **PASS** — static guard rails; wiring imports only the pure model; PWR UI slice has no timer; both panel buttons are Refresh | `AUDIT-15/16`; `v7PowerRecoveryWiring.js`; `powerRecovery.js`; `v3-client.js:9736-9985` |
| C7 | On-open GET + explicit Refresh re-reads the same GET | **PASS (wording limit F3)** — `loadCurrentView` remote branch calls `loadPowerRecovery()`; click handler calls `refreshPowerRecovery()`; one `api(POWER_RECOVERY_ROUTE)` default-GET call; no `post`/`patch`/`fetch` in slice | `v3-client.js:4011,9954-9985,30062`; `AUDIT-16` |
| C8 | Live contextual embed = all 101 pure entries, EN+AR identical to pure answers | **PASS** — 101 keys, deep equality for title+answer; tamper/deletion controls fire | `AUDIT-07` |
| C9 | 39 PWR helpIds / 9 sets; 36 wired; exactly `thresholds`,`transfer`,`account-isolation` embedded-unmapped; 60 specs / 37 triggers / 36 distinct | **PASS** — recomputed from registry + parsed hook table; equals validation `staticHookTable` | `AUDIT-06/08`; `v3-client.js` `HELP_HOOK_SPECS_EXPANDED` |
| C10 | H08 rendered-UI inventory RED at 1039 controls / 997 hooked / 42 missing / 95.96% / 164 `?` triggers | **PASS** — recomputed from 1039 raw rows; inventory sha `5b275cfa…` equals validation pin; source hashes current | `AUDIT-09`; `v10-h08-help-ui-inventory-2026-12-23.json` |
| C11 | No stale "not wired / model-only / مش موصول" PWR wording in article, PWR contextual sets or embed | **PASS** — detector returns no hits; injected stale phrase fires in EN and AR | `AUDIT-05` |
| C12 | No claim of real device/battery/relay/Intel execution; synthetic/hardware limits preserved | **PASS** — article EN/AR term checks; default matrix 70/70 untested; evidence limits all true | `AUDIT-03/04/14/10` |
| C13 | v1.4.4 PWR evidence stays frozen | **PASS** — still 1.4.4 / 601,828 B / `c4a50834…` / `12a655a3…` | `AUDIT-10`; `reports/evidence/v7-help-pwr-v144-2026-12-23.json` |
| C14 | Help says the route/panel itself is the rendered path "My Devices → Device Power & Recovery" | **Finding F2** — rendered nav label/heading is `Remote Control` | `FINDING F2`; `v3-client.js:574,9703,9718` |
| C15 | "another only when you press Refresh" (absolute) | **Finding F3** — route re-entry / project or workspace switch re-runs `loadCurrentView` and re-issues the GET (no polling) | `FINDING F3`; `v3-client.js:3373,3433,3471,3513,4011` |
| C16 | "The read-only panel and route return deep-frozen JSON reports" | **Finding F1** — pure sub-reports frozen; route `jsonClone` body and parsed panel JSON are not | `FINDING F1`; `v7PowerRecoveryWiring.js:164-188,303-315`; `contextualHelp.js:3103,3127` |

No Medium/High claim failure and no auth/read-only/safety-gate regression was found. The system remains: owner-only GET, server-injected facts, absent input all-untested, no probe/action/scheduler/polling, no real hardware claim.

---

## 4. Findings — OPEN, Low, documentation-accuracy only (not edited by this audit)

### W634-F1 — "deep-frozen JSON reports" is false for the route response and the parsed panel data

* **Claim:** `packages/shall-product/src/contextualHelp.js:3103` (power-panel/en/sections/effect) — "The read-only panel and route return deep-frozen JSON reports (syntheticOnly:true, probesPerformed:false)…"; Arabic at `:3127`. Introduced by v1.4.5 commit `05b78d82` from the v1.4.4 wording "The synthetic model returns deep-frozen JSON reports".
* **Actual:** the pure evaluator sub-reports **are** deep-frozen (`powerRecovery.js:960` readiness `deepFreeze`, `:2059` matrix). But `buildPowerRecoveryReport()` returns a new plain object (`v7PowerRecoveryWiring.js:164-188`), and the handler's `jsonClone(...)` at `:303` (`JSON.stringify` → `JSON.parse`) returns an unfrozen object; the browser `api()` `JSON.parse` result is also unfrozen. The audit test proves `Object.isFrozen(res.body) === false` and `Object.isFrozen(res.body.readiness) === false` after the handler.
* **Impact:** Low — wording only; no auth/probe/action implication. The separate `power-readiness` effect (`:3158`) accurately describes the pure readiness report.
* **Suggested fix (not applied):** docs-only v1.4.6 wording — say the pure evaluator returns deep-frozen reports while the route returns plain JSON (drop "deep-frozen" for route/panel). The `effect` is a section, not part of the embedded title+plainAnswer, so the embed would not change.

### W634-F2 — "My Devices → Device Power & Recovery" is not the rendered navigation path

* **Claim:** `contextualHelp.js:3096` (power-panel what) "the shipped My Devices → Device Power & Recovery read-only surface"; `:3112` example; `:3154` (power-readiness prerequisites) "Open the report from My Devices → Device Power & Recovery"; Help source `:5717,5722,5762` same framing.
* **Actual:** `apps/local-runtime/src/v3-client.js:574` nav entry is `{ id: 'remote', label: 'Remote Control' }`; `:9703` renders `<h2>Remote Control</h2>`; the panel is rendered at `:9718` inside `renderRemote()`. No rendered "My Devices" nav label/heading exists in v3-client (only comments/help text). The w620 workstream calls the same view the "Remote Control view (the My Devices workspace surface)".
* **Impact:** Low — a reader following the Help path will not find a "My Devices" nav item; the panel lives under Remote Control.
* **Suggested fix (not applied):** docs-only wording — "Remote Control → Device Power & Recovery" (optionally "My Devices (Remote Control)").

### W634-F3 — "another only when you press Refresh" is not absolute

* **Claim:** `contextualHelp.js:3098` (power-panel/en/sections/how) "On My Devices the panel issues one GET on open and another only when you press Refresh"; Arabic at `:3122`.
* **Actual:** `v3-client.js:3433` `applyRouteChange` always `await loadCurrentView()`; `:3471/:3513` call `applyRouteChange` on accepted route changes (including a project/workspace switch); the remote branch `:4011` calls `loadPowerRecovery()` → `:9965 api(POWER_RECOVERY_ROUTE)`. Re-entering the already-active view (`:3373`, `navigateAction` `{changed:false}`) also calls `loadCurrentView()`. So extra GETs occur without a Refresh click on route change/re-entry. **There is no timer/polling** (AUDIT-15/16 PASS) and the explicit Refresh does re-read.
* **Impact:** Low — wording only; no polling, write, probe or action. "no polling timer" remains true.
* **Suggested fix (not applied):** docs-only reword — "GET on open and on explicit Refresh; re-entering the view or changing project/workspace reloads it; no timer/polling."

**Severity rationale:** all three are documentation accuracy/wayfinding; each is pinned by a passing characterisation test and a precise file/line. No assertion was relaxed. If the lead wants only safety claims, these do not block the wired read-only contract; if the content is to be cited as exact, a docs-only v1.4.6 wording pass is advised. Help review state is untouched and stays RED.

---

## 5. Verification — targeted, keychain-free (run from this worktree)

| Group | Suites | Tests | Pass | Fail | Skipped |
|---|---|---:|---:|---:|---:|
| G1 new independent audit suite | `v10-help-pwr-v145-independent.test.js` | 19 | 19 | 0 | 0 |
| G2 current Help PWR pins + H03 reaudit + H08 static validation + new audit (4 files) | `v7-help-pwr-v144`, `v10-h03-help-reaudit`, `v10-h08-help-ui-inventory-validation`, new | 57 | 56 | 0 | 1 |
| G3 remaining Help static suites (10 files) | `v10-help-*.test.js` (excluding new) | 60 | 57 | 0 | 3 |
| G4 pure product Help + power-recovery model (8 files) | `packages/shall-product/test/{contextualHelp*,helpBundle,helpCenter,helpQuality,helpStaticRenderer,helpUiController,powerRecovery}.test.js` | 151 | 151 | 0 | 0 |
| G5 PWR wired route/UI validation (5 files) | `v10-pwr-*.test.js` incl. keychain-free http/UI-VM/validation | 41 | 39 | 0 | 2 |
| G6 H08 rendered inventory file | `v10-h08-help-ui-inventory.test.js` | 2 | 1 | 0 | 1 |
| **Unique total (overlapping G1/G2 counted once)** | | **311** | **304** | **0** | **7** |

Commands:

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-help-pwr-v145-independent.test.js
node --test --test-reporter=spec apps/local-runtime/test/v10-help-pwr-v145-independent.test.js \
  apps/local-runtime/test/v7-help-pwr-v144.test.js apps/local-runtime/test/v10-h03-help-reaudit.test.js \
  apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js
node --test apps/local-runtime/test/v10-help-a11y-residual.test.js \
  apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js \
  apps/local-runtime/test/v10-help-hooks-expansion.test.js apps/local-runtime/test/v10-help-hooks-remaining.test.js \
  apps/local-runtime/test/v10-help-hooks-scroll.test.js apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js \
  apps/local-runtime/test/v10-help-new-ui-content-validation.test.js apps/local-runtime/test/v10-help-new-ui-triggers.test.js \
  apps/local-runtime/test/v10-help-package.test.js apps/local-runtime/test/v10-help-ui-wire.test.js
node --test packages/shall-product/test/contextualHelp.helpSource.test.js packages/shall-product/test/contextualHelp.test.js \
  packages/shall-product/test/helpBundle.test.js packages/shall-product/test/helpCenter.test.js \
  packages/shall-product/test/helpQuality.test.js packages/shall-product/test/helpStaticRenderer.test.js \
  packages/shall-product/test/helpUiController.test.js packages/shall-product/test/powerRecovery.test.js
node --test apps/local-runtime/test/v10-pwr-evidence-shape-regression.test.js \
  apps/local-runtime/test/v10-pwr-readonly-http.test.js apps/local-runtime/test/v10-pwr-readonly-ui.test.js \
  apps/local-runtime/test/v10-pwr-readonly-wiring-validation.test.js apps/local-runtime/test/v10-pwr-readonly-wiring.test.js
node --test apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

The 7 skips are all default-skipped opt-in Chromium/live tests (no `SHALL_*` live env was set). The unchanged `v10-pwr-readonly-http/-wiring-validation` suites that ran used the existing temp SQLite file + temp dataDir + loopback synthetic test IdP + throwing `pluginConnectionVaultFactory` sentinel (keychain-free); no real account, provider, device, network, deployment or spend action. `git diff --check` is clean.

---

## 6. Limits and gate honesty

* **AI independent static/wired audit, NOT human review.** `reviewed:false`, 18 critical articles pending independent review, **0/18** independent, coverage RED (18 `missing-critical-verification`), quality 37 findings, benchmark unreviewed. **Help gate stays RED; no GO/qualification/release claim.** This audit fabricated no `verifiedAt` or review.
* **No live browser/Chromium rerun** (opt-in H08/Help/PWR Chromium tests skipped). H08 numbers are the unchanged w627 live snapshot recomputed from its raw 1039 rows — static validation, not a new DOM observation.
* **No full `npm test`**, no workspace-wide suite, no Keychain/SecureStore/credentials test. Targeted keychain-free runs only.
* **No real hardware/power/battery/relay/network execution or probe**; no real accounts/devices; no deployment/spend; no Kiorly.
* Findings are documentation-accuracy only; the audited runtime behaviour (owner-only GET, server-injected facts only, all-untested default, no probe/action/polling) is unchanged and confirmed.

---

## 7. Recommendation for the next slice

1. **Docs-only v1.4.6 wording pass** for W634-F1/F2/F3 in `packages/shall-product/src/contextualHelp.js` sections (and, for the "My Devices" path sentence, the Help source article); regenerate embed/pins only if a `plainAnswer`/title changes. Do not treat this audit as the required human independent review.
2. **Keep Help RED** pending a named human independent review of the 18 critical articles; this AI audit does not substitute for it.
3. **No new PWR runtime capability is justified by this audit.** Keep the route/panel as read-only, owner-only, server-injected, all-untested-by-default; any real hardware/battery/relay/Intel evidence remains explicitly gated and unclaimed.

**Evidence:** `reports/evidence/v10-help-pwr-v145-independent-audit-2026-12-23.json` · test file `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js` (19 tests: 16 invariant/negative-control, 3 finding-pin).


---

## 8. Addendum — W634 findings addressed by w635 (Help v1.4.6, not silently rewritten)

**Recorded:** 2026-12-23 (Asia/Dubai) · task `PWR-HELP-V146-FIXES` · branch
`swarm/v7-pwr-help-v146-fixes` · fix commit `f215a91a17f106b8c5712919d0f3787edbe59b68` ·
workstream `docs/implementation/workstreams/v10-help-pwr-v146-fixes.md`.

This is a docs/content-only v1.4.6 pass. The v1.4.5 findings above remain true of v1.4.5 and the
historical audit evidence JSON is unchanged. The three findings are now **FIXED** in v1.4.6:

| Finding | v1.4.5 defect (historical) | v1.4.6 fix (w635) |
|---|---|---|
| W634-F1 | `power-panel` `effect` claimed the read-only panel/route return "deep-frozen JSON reports" | `effect` EN+AR now says read-only JSON reports and states the truth: pure evaluator sub-reports are frozen server-side, but the route HTTP JSON body is a plain cloned object and the browser `JSON.parse` data is not frozen. The pure `power-readiness` effect still correctly describes the pure evaluator's frozen return. |
| W634-F2 | wayfinding said "My Devices → Device Power & Recovery" (no such rendered nav label) | wayfinding now says **"Remote Control → Device Power & Recovery"** in the EN+AR article and PWR contextual sets (plus regenerated embed); the rendered nav label/heading remains `Remote Control`, and the panel stays inside `renderRemote()`. PWR content no longer uses "My Devices" wayfinding. |
| W634-F3 | "another only when you press Refresh" was not absolute | EN+AR now says GET on open, explicit Refresh, **and when the current view reloads** (project/workspace or route change, same-view re-entry); there is no timer or polling. Static code invariants are unchanged. |

The independent suite `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js` was updated
(the file name is kept) so its three FINDING tests now verify F1/F2/F3 are fixed in v1.4.6 while
keeping all corroborated invariants and negative controls: **19/19 pass**. Current source/client
identity pins moved (Help v1.4.6: 607,089 B / raw `cda7202d…` / semantic `dd7342f6…`; v3-client
33,229 lines / 2,829,343 B / `6c3bc6b6…`), with `pinRefreshW635` added to the current H08/new-UI
validation evidence. The v1.4.4 and v1.4.5 PWR evidence files stay frozen. Counts are unchanged
(30 articles / 18 critical / 160+160 sections / 60 examples / 101 entries / 72 error codes / 20
flags / 262 queries) and Help remains **RED** (`reviewed:false`, 18 critical pending, 0/18
independent). Targeted keychain-free run for this pass: **390 tests — 375 pass / 0 fail / 15
opt-in skips**. No live Chromium/browser rerun. See the w635 workstream doc for the full file list
and verification table.

**Status of the three findings: FIXED in Help v1.4.6 (w635).** This addendum does not change the
historical v1.4.5 verdict or fabricate a review.
