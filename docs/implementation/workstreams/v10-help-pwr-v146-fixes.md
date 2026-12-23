# PWR-HELP-V146-FIXES / PWR-10 / H01–H08 — Help v1.4.6 documentation-accuracy fixes

> **Status:** BUILT · FIXTURE_TESTED — docs/content-only Help v1.4.6 pass addressing the three
> W634 Low documentation-accuracy findings. **Help gate stays RED.** No runtime capability change.
> **Branch:** `swarm/v7-pwr-help-v146-fixes` · **Base:** `848c59e7` (848c59e74de15935a88ff4ee0cc2be4733adbfcc)
> **Worktree:** `.worktrees/worker-635-help-v146-fixes` · **Task:** `PWR-HELP-V146-FIXES`
> **As of:** 2026-12-23 (Asia/Dubai) · targeted keychain-free tests only; no live browser/device/network
> **Fix commit:** `f215a91a17f106b8c5712919d0f3787edbe59b68` (content + tests + evidence)

**Scope:** fix W634-F1/F2/F3 without changing anything real: no runtime capability, hook, route or UI
logic change. The v1.4.5 independent audit remains the historical record of the defects; this pass
corrects the Help wording, regenerates the changed EN+AR contextual answers from the pure registry,
and re-pins the current source/client identities via new `pinRefreshW635` blocks. The v1.4.4 and
v1.4.5 PWR evidence snapshots stay frozen.

---

## 1. W634 findings fixed

- **W634-F1 — false "deep-frozen JSON reports" route/panel transport claim (Low).** Removed from
  `power-panel` `effect` EN+AR. The Help now says the read-only panel and route return *read-only
  JSON reports* and never execute a grant; it states the truth explicitly: the pure evaluator's
  sub-reports are frozen server-side, but the route's HTTP JSON response body is a plain cloned
  object (`jsonClone`) and the browser's `JSON.parse` data is not frozen. The separate
  `power-readiness` `effect` still correctly describes the pure evaluator's frozen return.
- **W634-F2 — wrong wayfinding "My Devices → Device Power & Recovery" (Low).** Corrected to the
  rendered nav label **"Remote Control → Device Power & Recovery"** across the EN+AR
  power-recovery article, the PWR contextual content sets and the regenerated embed. The panel is
  rendered by `renderRemote()` inside the Remote Control view; there is no rendered "My Devices"
  nav label. PWR content no longer uses "My Devices" wayfinding (EN+AR); other product copy was not
  touched.
- **W634-F3 — absolute "another only when you press Refresh" claim (Low).** Corrected in EN+AR to
  the real behaviour: a GET happens on open, on explicit Refresh, and when the current view reloads
  (for example a project/workspace or route change, or same-view re-entry). There is no timer or
  polling. All no-polling / no-probe / no-action / no-real-device limits are unchanged.

## 2. Identity (v1.4.5 → v1.4.6)

| Field | Before (v1.4.5) | After (v1.4.6) |
|---|---|---|
| Help source bytes | 605,764 | **607,089** |
| Help source sha256 | `d5ea50aa…` | **`cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2`** |
| semantic `helpSourceHash` | `2565a683…` | **`dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa`** |
| articles / critical | 30 / 18 | **30 / 18 (unchanged)** |
| EN / AR sections | 160 / 160 | **160 / 160 (unchanged)** |
| examples / interactive entries | 60 / 101 | **60 / 101 (unchanged)** |
| errorCodes / flags / queries | 72 / 20 / 262 | **72 / 20 / 262 (unchanged)** |
| v3-client lines / bytes | 33,225 / 2,828,948 | **33,229 / 2,829,343** |
| v3-client sha256 | `aa84a921…` | **`6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e`** |
| app.js | 16,284 lines / 1,003,917 B / `bcfa2169…` | **unchanged** |

`v3-client` changed only in the generated `HELP_CONTEXTUAL` embed and its generated-comment header:
the EN+AR title/plainAnswer pairs for the changed PWR entries were regenerated from the pure
`listContextualHelpEntries()` / `answerContextualHelp()` registry (all 101 entries still match the
pure registry; ids/anchors/hooks unchanged; +4 comment lines). No client UI logic changed.

## 3. Files changed

- `docs/help/shall-help.v1.json` — version 1.4.6; power-recovery EN+AR `what`, `limits` (current
  build) and `account-isolation` wording; `reviewNote` appends the v1.4.6 correction. Counts and
  review state unchanged.
- `packages/shall-product/src/contextualHelp.js` — PWR content sets (`power-panel`,
  `power-readiness`, `power-account-isolation`) corrected for F1/F2/F3 in EN+AR. No id/count change.
- `apps/local-runtime/src/v3-client.js` — generated `HELP_CONTEXTUAL` embed only (changed EN+AR
  title/plainAnswer entries from the pure registry) plus generated-comment header.
- Current Help tests/pins updated for the new identities and fixes: `v7-help-pwr-v144.test.js`,
  `v10-h03-help-reaudit.test.js`, `v10-h08-help-ui-inventory-validation.test.js`,
  `v10-help-context-kpi-wording-validation.test.js`, `v10-help-new-ui-anchors-audit.test.js`,
  `v10-help-new-ui-content-validation.test.js`, `v10-help-new-ui-triggers.test.js`,
  `v10-help-ui-wire.test.js`, `v7-help-audit-findings-v143.test.js`,
  `v7-help-independent-review.test.js`, `v7-help-s614-live-embeds-terminal-lows.test.js`.
  `v10-help-pwr-v145-independent.test.js` now verifies W634-F1/F2/F3 are FIXED in v1.4.6 while
  keeping the code-behaviour invariants and negative controls (19/19 pass).
- New/refreshed current evidence: `reports/evidence/v7-help-pwr-v146-2026-12-23.json` (new v1.4.6
  snapshot with `pinRefreshW635`); `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`
  and `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json` refresh current
  source/client/bundle pins and add `pinRefreshW635` (historical `pinRefreshW633` blocks untouched;
  the dedicated-content `project health` search score moved 310.4593 → 308.4935 because the PWR
  wording changed corpus statistics).
- `docs/implementation/workstreams/v10-help-pwr-v145-independent-audit.md` — appended explicit
  addendum: W634-F1/F2/F3 addressed by w635 (v1.4.6); original v1.4.5 audit text stays historical.
- This workstream record.

**Not edited:** runtime capability/route/UI logic; R01 report/evidence; `CURRENT_CHECKPOINT.md`;
`README.md`; `DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md`; ledger rows; any frozen v1.4.4/v1.4.5
evidence snapshot; no merge/push.

## 4. Verification (targeted, keychain-free)

| Group | Files | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|---:|
| `v10-help-*.test.js` (incl. the updated W634 independent suite 19/19) | 11 | 79 | 76 | 0 | 3 |
| `v7-help-pwr-v144`, H03 re-audit, H08 validation (independent suite counted once in the row above) | 3 | 38 | 37 | 0 | 1 |
| `v7-help-audit-findings-v143`, `v7-help-independent-review`, `v7-help-s614` | 3 | 22 | 20 | 0 | 2 |
| ledger 7 + ledger-validation 10 + ci-governance 7 | 3 | 24 | 24 | 0 | 0 |
| remaining Help-named static files (H01/H04/H07/H08-coverage/stop-control) | 10 | 35 | 28 | 0 | 7 |
| pure product Help + powerRecovery model | 8 | 151 | 151 | 0 | 0 |
| PWR wired read-only route/UI (keychain-free) | 5 | 41 | 39 | 0 | 2 |
| **Total** | **43** | **390** | **375** | **0** | **15** |

The 15 skipped tests are the default-skipped opt-in Chromium/live browser suites (no `SHALL_*`
live env was set); no live Chromium/browser was run. Also verified: the W634 independent suite is
19/19 pass with F1/F2/F3 now asserting the fixed v1.4.6 wording and the unchanged UI/handler
behaviour; a temp `scripts/build-help-bundle.mjs` rebuild reproduces the refreshed v1.4.6 bundle,
static, package and source hashes. `git diff --check` clean.
No full `npm test`, workspace-wide suite, Keychain/SecureStore/credentials test, real
device/network/deployment/spend action or Kiorly call was run.

## 5. Limits / residual stale pins outside this slice

- **Help stays RED:** `reviewed:false`, 18 critical pending independent review, 0/18 independent,
  coverage RED, benchmark unreviewed. This docs-only pass is not a review.
- No live browser rerun; H08 counts are the unchanged w627 snapshot (1039 controls / 997 hooked /
  42 missing / 95.96% / 164 `?` triggers — RED).
- **Out-of-scope current-version references left for the lead/integrator:** `CURRENT_CHECKPOINT.md`,
  `DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md`, `README.md` and
  `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` still describe v1.4.5 (R01
  manifest refresh / CP-344 / README are lead-owned). Historical v1.4.4/v1.4.5 workstream docs and
  evidence remain frozen as history. No other current test pin was found stale.

**Evidence:** `reports/evidence/v7-help-pwr-v146-2026-12-23.json` ·
pin blocks `pinRefreshW635` in `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`
and `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json`.
