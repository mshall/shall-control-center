# V7.1 checkpoint CP-333 — merged state at main 0c0ee759 (wave w484–w497)

> **Status:** DOCUMENTATION ONLY — evidence snapshot for checkpoint CP-2026-12-23-333 at main `0c0ee759b58f7ad482f7f36643ff7073fd3fa3e3`, superseding CP-2026-12-23-332 at `5085e4bf`. No source, test or ledger file changed; no merge, rebase or push.
> **Task:** SW-497 / P0-12 · **Branch:** `swarm/v7-checkpoint-readme-cp333` · **Worktree:** `.worktrees/worker-497-checkpoint-333` · **Base/main:** `0c0ee759b58f7ad482f7f36643ff7073fd3fa3e3`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-497 / P0-12**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** CP-332, `README.md`, `git log --first-parent 5085e4bf..0c0ee759`, merged handoffs for w484/w487/w488, and the tree at `0c0ee759`.
> **Labels:** MERGED · FIXTURE_TESTED · INDEPENDENT_READ_ONLY_AUDIT where the cited handoff says so; **no live qualification, no release GO**.

## 0. Base note — main advanced from 5085e4bf (CP-332) to 0c0ee759

Merged after `5085e4bf` (first-parent order): **w487** Help anchors audit `45713ed2` (commit `520c254b`), **w484** update signing gate `a823ff34` (`26f86857`), **w488** R05 timestamp fix `bec43408` (`215ba596`), **w493** CP-332 docs `0c0ee759` (`4da364ef`). CP-332 was authored at `5085e4bf` and merged last, so this snapshot supersedes it. w478 Project Health UI, w481, w474 etc. are the merged state already recorded in CP-332 and are carried, not re-audited here.

## 1. Verification run at 0c0ee759

| Check | Result at 0c0ee759 |
|---|---|
| Full workspace suite (`TMPDIR=$(mktemp -d …) npm test`) | **exit 1 — 26 workspace summaries · 4602 tests · 4521 pass · 6 fail · 75 skipped · 0 cancelled · 0 todo**. `@shall/local-runtime` accounts for **2479 tests / 2400 pass / 6 fail / 73 skipped**; the other 25 workspaces are green. All six failures are recorded below; no other test failed. |
| The six failures | **(1–2)** `v10-help-new-ui-anchors-audit.test.js:162` and `:317` — w487 audit pins see **261** expanded help-hook specs vs **260** at their base (after w478 Project Health UI added `[data-v7ph-refresh]`, `v3-client.js:29238`); H08 refresh is w494. **(3)** `v10-r01-real-source-manifest.test.js:390` — branch guard: main-generated evidence expects `main`, run on this topic branch. **(4)** `v10-r05-additional-fault-evidence.test.js:1033`, **(5)** `v10-r05-evidence-chain-validation.test.js:320`, **(6)** `v10-r05-watchdog-quota-validation.test.js:714` — `app.js` bytes **997382 expected / 998704 actual** after w484; w496 active. |
| R05 focused 4-file run | **36 tests · 33 pass · 3 fail · 0 skipped · 0 cancelled** (the same failure items 4–6). All 3 are stale `apps/local-runtime/src/app.js` byte pins in the w417 (`v10-r05-additional-fault-evidence`) and w434 (`v10-r05-watchdog-quota-validation`) evidence JSONs and the all-48 chain assertion. w488 was 36/36 at its own pre-w484 base. |
| R01 targeted run | **6 tests · 5 pass · 1 fail** (failure item 3). Recorded source manifest is **stale**: 1521 files / 49,761,445 B at main `af52946e` vs a read-only path/size probe now **1653 files / 54,106,774 B** (25 changed, 132 added, 0 removed). Final refresh pending. |
| Help release gate `npm run check:help` | **exit 1 — FAIL (RED)**: `criticalUnreviewed=18`, `independentReview=0/18`, `articles=23`, `critical=18`; coverage FAIL `failures=18` (`missing-critical-verification` ×18, screens 27/27, actions 80/80, en/ar); benchmark FAIL 262 queries top1 100% / top3 100% / critical-top1 30/30, `reviewed=false`; static export PASS; structural blockers 0; review-gate findings 93 (not deduplicated). |
| `node scripts/secret-scan.mjs` | **passed: 1968 tracked text files · 0 findings (current tree only)** — final staged doc-only tree, exit 0. |
| Wiring / sizes | `app.js` is **16276 lines / 998704 bytes**; `projectGraphRoute` and `pluginHealthRoute`: **0 references** in `app.js` (still unwired). Context Quality route call `app.js:8433`, Project Health route call `app.js:8434`, plugin action boundary call `app.js:11963`; Project Health UI hook `v3-v7-project-health-refresh` / `data-v7ph-refresh` at `v3-client.js:16199`; its help hook spec at `v3-client.js:29238`. |
| Worktree after the suite | The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restored with `git checkout --`. `git status` shows only the three CP-333 doc files before commit. |

## 2. Merged wave state by workstream

### 2.1 W378-G2 update signing/provenance gate — w484 (merged `a823ff34`, source `26f86857`)

Owner `POST /api/v1/updates/{check,preview,apply}` now verify a detached Ed25519 envelope (`manifest.sig.json`) against externally injected trust — keyId, signer/team pin, channel, expiry, and manifest/version/artifact digest binding — **before** the update engine runs. Missing/empty/invalid trust or no verifier fails closed **503 `update_signing_unavailable`**; denials leave the managed install tree byte/mode-identical. The pure verifier is `packages/shall-product/src/updateSigning.js`; runtime gate `apps/local-runtime/src/updateSigningGate.js`; minimal `app.js` wiring keeps **16276 lines** (file now **998704 bytes**). `scripts/shall-updates.mjs` staged-candidate copy includes optional signature bytes.

**Tests:** 7 new tests / 7 pass (real temp runtime, temp SQLite, owner-loopback IdP, synthetic in-memory Ed25519) + **129 related = 128 pass, 1 opt-in live Chromium skipped**. `@shall/shall-product` 1463/1463.

**Honest residual:** **W378-G2 is MITIGATED at the owner content-update routes only — FIXTURE_TESTED, not fully closed.** No production key is bundled or provisioned; default production behavior is deny-503 until external trust is injected. The CLI/direct `scripts/shall-updates.mjs` engine path is **not** signature-gated; W378-G3 is only partial at the gate (`releaseProvenance` model unchanged); W378-G4 is **OPEN**. No codesign/notarytool/Gatekeeper/Authenticode verification, certificate chain/revocation/TSA, key custody, or real signed artifact. w495 validation is an active pending lane; the HIGH_FINDINGS ledger has not yet been refreshed and still records W378-G2 OPEN.

### 2.2 R05 evidence timestamp fix — w488 (merged `bec43408`, source `215ba596`)

All **16** w417 `mappings[*].observation.observedAt` / `negativeControl.observedAt` values corrected from `06:00:09Z` to **`2026-12-23T10:00:09.000Z`**, after the plan `predeclaredAt` `09:00:00Z`. The w417 test now **strictly replays the stored mappings with no clock override** and re-derives the unchanged plan digest `sha256:4c8b64e0…` and report digest `sha256:4c07f7c6…`, all counts and 46 blockers; it previously asserted the stored replay throws. W417's doc top now carries the `W480-F1` / `W480-F2` supersession note with the historical snapshot retained.

**W480-F1 (Medium) and W480-F2 (Low) are FIXED.** Counts, digests, mapping truth and verdicts are unchanged. Fingerprint chain refreshed W426 → W434 → W471 → W482 → W488: **48** current pins match at its base; **36/36** scoped tests and **109/109** related tests passed at base `0a5d36fa`. At `0c0ee759` the focused 36-test run is **33 pass / 3 fail** only because w484 changed `app.js` bytes (997382 → 998704) after the pins were sealed; w496 is the active final pin refresh.

**Strict verdict is still `fail` and R05 stays BLOCKED:** w436 **3/9 scenarios · 11/31 criteria · 20 missing · 40 blocking blockers**; w417 **1/9 · 8/31 · 23 missing · 46 blockers**; `faultLab` remains pure/unwired. This is an evidence repair, not a pass or live qualification.

### 2.3 H01–H08 Help anchors audit — w487 (merged `45713ed2`, source `520c254b`)

Independent read-only audit (static + Node VM + fresh live Chromium inventory), **6 new always-on tests**, no source/help-content edits, scope = new test + handoff doc + evidence JSON. The **3** new Release Provenance / Context Quality controls (`data-v7release-open`, `data-v7release-refresh`, `data-v7cq-refresh`) are real rendered buttons and their selectors resolve to `diagnostics.check` → embedded `errors-troubleshooting#recovery` in EN+AR; all 117 distinct expanded helpIds resolve to real entries/anchors; contextual help uses local `/api/v1/help/*` only and renders with `fetch` throwing (**0 external calls**). **No dead anchor**, but the audit is **not** a content review.

**Open findings:** **SW-487-F1 Medium** — no Help article, section, contextual entry or search term documents Release Provenance or Context Quality (only the generic `diagnostics.check` anchor). **SW-487-F2 Low** — the new controls are `data-help-id`-only: no `?` trigger, `aria-describedby` targets the read-only notes not help, no ARIA help semantics, no disabled-state entry. **SW-487-F3 Low** — the committed H08 inventory (`reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`, w388) is **925 controls / 888 hooked / 37 missing**; a fresh live rerun at its base `3dd1b201` is **928 / 891 / 37 (96.01%, RED)** = exactly the 3 new controls, 74 surfaces, 97 `?` triggers, loaded disclosures not counted. The stale committed test pins remain.

**After w478:** Project Health UI merged after w487's base and added `[data-v7ph-refresh]`, taking expanded help-hook specs **260 → 261**. Hence w487's static/inventory tests now fail in the full suite (failure items 1–2). **w494 H08 inventory refresh is active pending.** Help gate stays **RED**: 18 critical articles unreviewed, **0/18 independent review**, `reviewed=false`, benchmark unreviewed; no `verifiedAt` was set.

### 2.4 CP-332 docs — w493 (merged `0c0ee759`, source `4da364ef`)

`README.md`, `CURRENT_CHECKPOINT.md` and `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w480-w493.md` recorded CP-332 at base `5085e4bf` (4589 tests / 4511 pass / 3 fail / 75 skipped at that base). Docs-only; superseded by this snapshot. No other files changed.

### 2.5 Carried CP-332 state (already merged; not re-audited here)

- HIGH_FINDINGS ledger: **69 rows — 52 FIXED_VERIFIED · 10 PARTIAL · 7 OPEN** (High 25 = 16/7/2; Medium 42 = 34/3/5; 2 legacy low fixed) at `3dd1b201`. It is **unchanged** at `0c0ee759` and still records W378-G2 OPEN / W480 findings open; **w490 ledger accuracy audit and w492 ledger follow-up 4** are active pending lanes. Do not cite it as refreshed.
- P0-11 plugin action boundary wired behind `v7BoundaryFacadeOn` (default OFF; remote-denied fail-closed; w481 independent 9/9); P1-06 plugin-health route echo fix validated (w472, 8/8) but route **unwired**; P1-08 graph root-name fix validated (w476, 10 tests / 185 evaluations) but route **unwired**; P0-10 release provenance UI forgery fix validated (w477, 72-row matrix + Chromium 8/8), source checkout stays Unknown / `verified:false`; P1-08 Project Health route + **owner UI** merged (w474 16/16, w478 8 tests) and route wired (`app.js:8434`, UI `v3-client.js:16199`); R05 fingerprints 27/27 green at w482; w485 baseline at `c2a23416` was 4563/4485/4/74.

## 3. Still blocked / undelivered at 0c0ee759

| Gate | State |
|---|---|
| **R05 fault lab** | strict verdict **`fail`**: **3/9 scenarios, 6/9 blocked, 11/31 criteria, 20 missing, 40 blocking blockers** (w417 also `fail`: 1/9, 8/31, 23 missing, 46 blockers); `faultLab.js` pure/unwired. W480-F1/F2 fixed by w488; 3 stale R05 app.js pins after w484 wait on w496. |
| **R02 restore** | blocked with **exactly 2 `account_manifest_missing` blockers** (no consent/revocation epoch model); **w489** R02 account model design active pending. |
| **Help H01–H08** | gate **RED: 18 critical articles unreviewed (0/18 independent review)**; coverage 27/27 screens · 80/80 actions; benchmark 262 `reviewed=false`; SW-487-F1 Medium content gap, F2 Low reachability, F3 stale H08 inventory; **w494** H08 refresh active. |
| **P0-12 real qualification** | **0 real qualification days** — no wall-time window has run; all elapsed values are fixture-clock arithmetic. |
| **W378-G2 residual** | mitigated **only** on owner `POST /api/v1/updates/{check,preview,apply}` content-update routes (synthetic Ed25519 fixture, no production key → 503); CLI/direct engine ungated; W378-G3 partial, W378-G4 OPEN; no real signing/notarization/Authenticode. **w495** validation active. |
| **Route wiring** | `pluginHealthRoute` and `projectGraphRoute`: **0 `app.js` references — unwired**, no UI. Project Health route + UI **wired**; Context Quality route/UI wired; plugin action boundary wired only when its flag is ON. |
| **Flags** | all opt-in V7/V10 runtime flags remain **default OFF**; none enabled for this evidence. |
| **Evidence freshness** | R01 source manifest stale (1521→1653 files; 49,761,445→54,106,774 B; 25 changed, 132 added); **3** stale R05 app.js pins; **2** stale w487 Help-hook pins (260→261 after w478). The full-suite failures at 0c0ee759 are exactly these 6. |
| **Release decision** | **No release GO**; R01–R08 qualification gates remain open. |

## 4. Active assignments observed at 0c0ee759

8/8 active (harness cap 8): **w489** R02 account model design; **w490** ledger accuracy audit; **w491** Project Health UI audit; **w492** ledger follow-up 4; **w494** H08 inventory refresh; **w495** signing gate validation; **w496** final R05 pin refresh; **w497** this checkpoint/README (docs only).

## 5. Reproduce

```bash
TMPDIR=$(mktemp -d /tmp/shall-w497-suite.XXXXXX) npm test   # 26 workspaces at 0c0ee759 -> 4602/4521/6/75
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js \
  apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js   # 36 -> 33 pass / 3 fail
node --test apps/local-runtime/test/v10-r01-real-source-manifest.test.js   # 6 -> 5 pass / 1 branch-guard fail
node --test apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js  # 6 -> 2 stale-count failures in full run
npm run check:help
node scripts/secret-scan.mjs
git grep -nE "projectGraphRoute|pluginHealthRoute" -- apps/local-runtime/src/app.js   # exit 1, 0 refs
git grep -n "registerV7ContextQualityRoute\|registerV7ProjectHealthRoute\|runV7PluginActionWiring" apps/local-runtime/src/app.js
wc -l -c apps/local-runtime/src/app.js   # 16276 998704
git status --short   # suite-side-effect evidence file restored before commit; three doc files only
```

## 6. Limits

- This is a **documentation snapshot** of merged handoffs plus direct tree/command checks at `0c0ee759`; it is not a new independent audit. The full workspace suite and the help gate were run on this worker branch (same tree as `0c0ee759`). Opt-in browser/live tests stayed skipped; no Chromium, screen-reader, packaged-candidate, signing or live-provider run was performed for this checkpoint.
- The full-suite run was on the topic branch, so the R01 main-generated-evidence branch guard fails as expected; the recorded source manifest is independently stale by a read-only path/size probe (not a full rehash assertion). The two w487 audit failures and three R05 failures are stale-tree pins after later merges (w478, w484), not product regressions; w494 and w496 own the refreshes. No failure is waived.
- Counts for R05, R02, help, qualification, ledger, plugin live state and W378-G2 are the latest recorded merged values; no GO, qualification day, live credential or external access is claimed. The ledger and W378-G2 residual must be read as open until the active audit/validation lanes and a later merged refresh say otherwise.
