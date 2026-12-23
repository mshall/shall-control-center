# V7.1 H08 — SW-507 validation pin refresh after w499 + w504 + SW-500-F1 wording fix

> **Superseded for current pins (2026-12-23):** SW-522 / H08 / R05 re-pinned `v3-client.js` to `fd841b17…` (w515) and the help source to v1.4.0 `b86a0bc1…` (w516), and flipped the validation `newUiHelpContent` evidence to the positive state; see `v7-help-h08-validation-pins-final.md`. This file remains the historical SW-507 record — its hashes were the current actual values at `112b62b9`.
>
> **Status:** FIXTURE_TESTED / VALIDATION-ONLY PIN REFRESH — w500 validation **10/10** (incl. opt-in live Chromium wrapper at final main `112b62b9`), focused help **81 tests · 70 pass · 0 fail · 11 skipped**, combined **91 · 79 pass · 0 fail · 12 skipped**; all 7 recorded input hashes equal the current actual files; **SW-500-F1 FIXED_BY_SW-507**; **no product source or help-content edit**; **H08 gate RED unchanged**; **NO GO**
>
> **Task:** SW-507 / H08 / R05 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w507-h08-validation-pins`
> **Branch:** `swarm/v7-help-h08-validation-pins` · **Worktree:** `.worktrees/worker-507-h08-validation-pins` · **Base / final main:** `112b62b931a20c303958bdc567c01dac8eef2189` (`112b62b9`)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Headless Chromium 161.0.8219.4 · darwin arm64

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | Re-pinned all seven recorded input hashes to current actual; the AUDIT-vs-VALIDATION v3-client divergence is asserted with the w499 + w504 change notes; the SW-500-F1 case now asserts the doc fix and `FIXED_BY_SW-507` status; the opt-in live wrapper is variance-aware for the documented ±1 Git-plugin fixture variance only (missing still fixed at 38, all other surfaces/rows strict). Same 10 tests (9 static + 1 opt-in live). |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | `pinnedInputs` refreshed (`v3ClientSha256`, `h08InventoryDocSha256`); new `pinRefresh` block; `headDelta` records the w499 + w504 changes; SW-500-F1 `status: FIXED_BY_SW-507` + resolution fields; `tests` results refreshed. |
| `docs/implementation/workstreams/v7-help-h08-inventory-validation.md` | Re-pin note; corrected the stale §3 claim that the v3-client hash still equalled the w487 pin; SW-500-F1 marked fixed; verification numbers refreshed. |
| `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | Fixed only the SW-500-F1 sentence at line 35: per-surface missing counts now point at `inventory.surfaces[].missingHelpHooks`, not the absent `counts.missingBySurface`. |
| `docs/implementation/workstreams/v7-help-h08-validation-pins.md` | **NEW** — this record. |

**No product source, no help content, no route, no migration, no w487 audit evidence and no other existing test/evidence was edited.** No merge commit, no rebase, no push. The working-tree diff is limited to the five files above; the branch was fast-forwarded from the assigned base `725cb77c` to final main `112b62b9` before committing.

## 2. Why the pins were stale

The w500 validation snapshot (`7afad40e`) pinned `VALIDATION.pinnedInputs.v3ClientSha256` to `394c5969…`, equal to `AUDIT.pinnedInputs.v3ClientSha256` (the w487 audit snapshot refreshed by SW-494 at `45713ed2`). After w500 merged into main, **w499 was already in the base** and had changed `apps/local-runtime/src/v3-client.js` to `dc12b5cc…`; **w504 then changed it again** to the final `6ca115a9…` (2,509,193 bytes). The validation test's claim "v3-client hash unchanged since the w487 audit" therefore failed.

### w499 — low UI cleanup only

- Commit `1cec2c5e5bae67fcc8f75f0945f1d02b392c5f13`, merge `bccf034e4c850fb361b154cdea602517bb43e37e`.
- `apps/local-runtime/src/v3-client.js` only, **14 lines changed (12 insertions, 2 deletions)**, sha256 `dc12b5ccfe1eab34590c42709b9c4ae73d634d965e31ea2d594eb7f4ebafa912`:
  - adds `V7_RELEASE_PACKAGING_CONTRADICTION = 'help_packaging_unverified'`;
  - `v7CheckedReleasePayload` now requires that contradiction for `runtimeKind: 'unverified-package'`, rejects an empty `report.checks`, and rejects duplicate check ids;
  - the Context Quality requirements KPI wording now shows **“not observed”** with the reported count kept in the subtext.
- Matching release/context tests and `docs/implementation/workstreams/v7-ui-release-context-low-cleanup.md`; **no other product source file**.

### w504 — Project Health UI W491-O1 status/severity honesty

- Commit `14cd727afd21c6913c241f3b404568e4f70b79ef`, merge `112b62b931a20c303958bdc567c01dac8eef2189`.
- `apps/local-runtime/src/v3-client.js` only, **74 lines changed (73 insertions, 1 deletion)** from the w499 state, final sha256 `6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf`:
  - adds `V7_PH_SEVERITY_ORDER`, `v7PhDerivedStatus`, `v7PhDerivedSeverity`;
  - `v7PhCheckedPayload` now derives overall status/severity from the report's own blocker/unknown/warning reasons, requires each dimension's status/severity/counts/reasonCodes to agree with its reasons, and cross-checks summary coverage/risk/CI/owner/delivery/freshness counters;
  - no HTML template change. The W491-O1 forged "healthy" flip is refused.
- Matching tests and `docs/implementation/workstreams/v7-p108-project-health-ui-status-fix.md`; **no other product source file**.

**Neither change added/removed a DOM control or changed a hook spec, help id, trigger or the help source.** Re-parsing the final client still yields **18 original / 15 distinct original helpIds; 261 expanded / 261 unique selectors / 58 trigger specs / 117 distinct helpIds**. The committed inventory still reproduces **931 controls / 893 hooked / 38 missing / 95.92% RED**, 74 surfaces, 98 `?` triggers.

## 3. Pinned inputs — current actual

All seven hash pins recorded in the validation evidence were recomputed from the actual files; the test now recomputes each one (it previously checked only four) and also checks the `pinRefresh.inputs` array.

| Key | File | Before (w500) | Current actual | Status |
|---|---|---|---|---|
| `v3ClientSha256` | `apps/local-runtime/src/v3-client.js` | `394c5969…` | `6ca115a9…` | **re-pinned** — changed by w499 then w504 |
| `helpSourceSha256` | `docs/help/shall-help.v1.json` | `18287b96…` | `18287b96…` | unchanged |
| `h08InventorySha256` | `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | `28d8e033…` | `28d8e033…` | unchanged |
| `w487AuditEvidenceSha256` | `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | `45fb5aae…` | `45fb5aae…` | unchanged |
| `h08RefreshDocSha256` | `docs/implementation/workstreams/v7-help-h08-inventory-refresh.md` | `ea030c91…` | `ea030c91…` | unchanged |
| `h08InventoryDocSha256` | `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | `3f7d4e33…` | `e3c25ebe…` | **re-pinned** — SW-507 changed the SW-500-F1 sentence |
| `w487AuditDocSha256` | `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | `c9e5da59…` | `c9e5da59…` | unchanged |

Full current values: `6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf` (v3-client, 2,509,193 bytes), `e3c25ebeb4b62bc30464137c7c070d75be9d43fabe37a29f0d577b028891777d` (inventory doc), `18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753`, `28d8e033443a0dc255cd0c6eb78bbd954b78127dfd37800d303b9138feaa1452`, `45fb5aaecf73bffbf4fad36cb29c4fa41d6d94c9178947654d3513a9839a1d09`, `ea030c91d907b7f402dd9309a7ccf0fa33bdd25ea2bb4bc3816a4dc58f36bdab`, `c9e5da5971727df65d841020f2f5f419e00d4f97e5f24249e04fd00570eb5f5d`.

### AUDIT vs VALIDATION cross-pin

- **`AUDIT.pinnedInputs.v3ClientSha256` is deliberately NOT rewritten**: it stays `394c5969…` as the historical w487-audit snapshot pin (audit base `3dd1b201`, refreshed by SW-494 at `45713ed2`).
- **`VALIDATION.pinnedInputs.v3ClientSha256`** is now `6ca115a9…`, the final actual after w499 + w504.
- The test asserts `AUDIT.pinnedInputs.v3ClientSha256 === 394c5969…`, `VALIDATION.pinnedInputs.v3ClientSha256 === sha256(current v3-client)`, and `notEqual(VALIDATION…, AUDIT…)` with the notes that **w499 changed v3-client by low UI cleanup only** and **w504 changed it for Project Health status/severity honesty** (both: no DOM control or hook change).
- `pinRefresh.v3Client` records both commits in order: w499 sha `dc12b5cc…` → w504 final sha `6ca115a9…`, plus `beforeSha256` `394c5969…` and `afterSha256` = current actual.
- `headDelta.v3ClientHashStillMatchesW487Pin` is now `false`; `headDelta.fiveRenderedClientFilesChangedSinceInventoryBase` is `["apps/local-runtime/src/v3-client.js"]`; `headDelta.v3ClientChangedBy` names both w499 and w504. `headDelta.sourceFilesChangedSinceValidationBase` is the same single file.
- Unchanged cross-pins still hold: `helpSourceSha256 === AUDIT.pinnedInputs.helpSourceSha256`; `h08InventorySha256 === AUDIT.pinnedInputs.committedInventorySha256`.

## 4. SW-500-F1 wording fix (doc-only)

- **Before:** “They are listed by surface in `counts.missingHelpHookSurfaceIds` and `counts.missingBySurface`.” — `counts.missingBySurface` does not exist in the H08 evidence (nor does `inventory.coverage.missingBySurface`).
- **After (line 35):** the 38 missing controls are “listed by surface in `counts.missingHelpHookSurfaceIds` and counted per surface in `inventory.surfaces[].missingHelpHooks` (the `counts` object carries no derived per-surface map; the w487 audit evidence separately records `inventory.currentLiveRerun.missingBySurface`).”
- Validation evidence: `findings[0].status = "FIXED_BY_SW-507"`, `fixedBy = "w507-h08-validation-pins"`, `fixTask = "SW-507 / H08 / R05"`, `resolutionRef = "docs/implementation/workstreams/v10-h08-help-ui-inventory.md:35"`, and a `resolution` string naming `inventory.surfaces[].missingHelpHooks`.
- The test asserts the doc no longer contains `counts.missingBySurface`, the fixed line names `inventory.surfaces[].missingHelpHooks`, the evidence still lacks `counts.missingBySurface`, and the per-surface map recomputes to the documented 11 surfaces / sum 38 (unchanged). The derived map in AUDIT remains separate.
- The inventory-doc hash pin is refreshed to the post-fix file (`e3c25ebe…`).

## 5. Counts unchanged at the final re-pinned head `112b62b9`

| Measure | Value | Changed by re-pin? |
|---|---|---:|
| Controls / hooked / missing | **931 / 893 / 38** | NO |
| Coverage / status | **95.92% / RED** | NO |
| Surfaces enumerated / with controls / with any hook | 74 / 73 / 69 | NO |
| `?` triggers | 98 (27 distinct trigger actions) | NO |
| Static hook table | 18 original / 15 distinct ids; 261 expanded / 261 unique / 58 triggers / 117 distinct helpIds | NO |
| Consequential / disabled | 155 / 19 | NO |
| Help review | `reviewed:false`; 18 critical articles pending / 0 independent; coverage RED (18 failures); benchmark unreviewed; releaseReady false | NO |

### Live rerun variance (why the w500 live wrapper was tightened/enabled)

The opt-in live wrapper (`SHALL_H08_INVENTORY_VALIDATION_LIVE=1`) spawns the **unmodified** `v10-h08-help-ui-inventory.test.js` harness into a temp evidence path and compares its output to the committed SW-494 snapshot. At final main `112b62b9` the raw harness produced **930 controls / 892 hooked / 38 missing / 95.91% / 97 `?`** — the documented **±1 Git-plugin fixture variance**: the Git connector row is either “Unavailable for this connection: Git” (disabled, grant help) with one more `Help: Plugin grants` trigger, or “Retry health check: Git” (enabled, `diagnostics.check` help) with one fewer. Earlier runs at `725cb77c` produced 931/893/38 and one 932/894/38 variant. `missing` stayed **38** and every other surface/row state matched in each case.

The w500 wrapper used strict `deepEqual` for counts/surfaces, so it fails on the documented variance at `112b62b9`. SW-507 made only the live wrapper variance-aware: `totalControls` delta must be in `[-1, 0, 1]`, `withHelpHook = totalControls − 38`, `missingHelpHooks === 38`, the four varying counters move by the same delta, only `view:plugins:discover` may differ, the negative control is derived from the live baseline, and the per-row hook/class vector must match as a multiset after excluding only the documented Git-plugin variance rows. **The committed inventory snapshot and all static validation stay strict at 931/893/38.** After this change the opt-in wrapper is **10/10 pass** at `112b62b9`.

## 6. Verification

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **tests 10 · pass 9 · fail 0 · skipped 1 (opt-in live) · exit 0** |
| `SHALL_H08_INVENTORY_VALIDATION_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **tests 10 · pass 10 · fail 0 · skipped 0 · exit 0** (~63.5 s; headless Chromium, temp evidence only; live variant accepted only within documented ±1 Git-plugin variance) |
| Raw unmodified inventory harness at `112b62b9`, temp evidence `/tmp/w507-live-inventory.json` | **tests 2 · pass 2 · fail 0 · exit 0** — 930/892/38, 95.91%, 97 `?` (the documented variant) |
| Focused help suite (15 files from the w494 handoff) | **tests 81 · pass 70 · fail 0 · skipped 11 (opt-in) · exit 0** |
| Combined focused help suite (15 files + validation test) | **tests 91 · pass 79 · fail 0 · skipped 12 (opt-in) · exit 0** |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — 18 `missing-critical-verification` failures; independentReview 0/18; benchmark reviewed=false (unchanged) |
| `node scripts/secret-scan.mjs` | **passed — 1996 tracked text files, 0 findings (current tree only)** |
| `git diff --check` / scoped `git status` | clean; only the five in-scope files changed |

## 7. Limits

1. This is a validation-only pin refresh: no product source, help content, route, migration, ledger or help review state was touched. The only non-validation file edited is the one SW-500-F1 sentence in the inventory doc (line 35).
2. Pins are exact only for `112b62b9` plus the SW-507 commit. Any later edit to `v3-client.js`, the help source, the H08 evidence, the w487 audit evidence or the three pinned handoffs needs another pin refresh.
3. The w487 audit evidence keeps its historical `394c5969…` v3-client pin; it is intentionally not equal to the current actual. Do not read it as a current pin; read `VALIDATION.pinnedInputs` (or this doc).
4. The live wrapper re-run is headless Chromium 161 at 1440×900 light, temp SQLite/dataDir, loopback IdP, synthetic fixture — no physical display, screen reader, WKWebView, mobile/dark/Arabic pass. Loaded-state report content is not in the 931 denominator. Full limits remain in `v7-help-h08-inventory-validation.md` §7.
5. The live count is fixture-variant (±1 in `view:plugins:discover` only; 930/892/38, 931/893/38 and 932/894/38 observed across runs); **missing stays 38** and the committed snapshot stays 931/893/38. The variance-aware allowance is limited to the documented Git-plugin rows; it is not a general tolerance for count drift.
6. No help review was performed: `reviewed:false`, 18 critical pending / 0 independent, coverage RED, benchmark unreviewed; no release readiness, no self-review, **no GO**.

## 8. Next actions

- Treat the validation pins as current for `112b62b9` + this SW-507 commit; re-pin if `v3-client.js` or another pinned input changes again.
- Keep **SW-487-F1 (Medium, OPEN)**, **SW-487-F2 (Low, OPEN)** and the new-UI help content/reachability gap open for a separate help-content slice.
- **SW-500-F1 is fixed**; keep the corrected wording (`inventory.surfaces[].missingHelpHooks`) and do not reintroduce `counts.missingBySurface`.
- Help stays unreviewed / coverage RED / benchmark unreviewed / releaseReady false; no GO.
