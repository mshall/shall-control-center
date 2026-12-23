# V7.1 H08 — SW-522 final validation pin refresh (v3-client after w515 + help source v1.4.0 after w516)

> **Status:** **PIN / EVIDENCE REFRESH — read-only validation unit restored to green** · validation test **10 tests · 9 pass · 0 fail · 1 opt-in skip** (live wrapper **10/10 pass** at `1577f600`) · 18 help test files **97 tests · 86 pass · 0 fail · 11 opt-in skipped** · **H08 gate RED (unchanged): 931 / 893 / 38 / 95.92%, missing 38** · help **reviewed:false / 18 critical / 0 independent / benchmark unreviewed** · **NO source or help content edit, NO GO**
>
> **Task:** SW-522 / H08 / R05 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w522-h08-pins-final`
> **Branch:** `swarm/v7-help-h08-validation-pins-final` · **Worktree:** `.worktrees/worker-522-h08-pins` · **Base:** `1577f60012a590d34d945a07d9b9296b9cf9a4f2` (`1577f600`)
> **Predecessor:** `v7-help-h08-validation-pins.md` (SW-507, `swarm/v7-help-h08-validation-pins`, merged `87cc1ced`)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Superseded for current pins (SW-551 after w548):** this is the w522 snapshot at `1577f600` — `v3-client.js` is now `1d14cca5…` (2,526,888 B) after w548 and the H08 inventory is 935/898/37 (96.04% RED) from SW-527. See `v7-help-h08-pins-after-w548.md` (w534 record: `v7-help-h08-pins-after-w532.md`).

## 1. Why this refresh was needed

After SW-507 pinned the validation evidence to `112b62b9`, two of the seven recorded validation inputs changed before this slice's base `1577f600`:

| Input | After SW-507 | Now (SW-522) | Changed by |
|---|---|---|---|
| `apps/local-runtime/src/v3-client.js` | `6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf` · 2,509,193 B | **`fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74`** · **2,513,670 B** | **w515** (`bd70f7da`, merged `f2393abc`): Project Health UI counter/freshness reconciliation W509-O1/O2, `v3-client.js` only, `+78/-0` lines |
| `docs/help/shall-help.v1.json` | `18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753` · v1.3.0 · 406,425 B | **`b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a`** · **v1.4.0** · **454,661 B** | **w516** (`872b8e9e`, merged `1577f600`): 3 dedicated EN+AR Help articles, `+538/-5` lines |

The failing assertion was `SW-500 validation evidence …` → "`v3ClientSha256` equals the current actual sha256 of `apps/local-runtime/src/v3-client.js`" (**1 failure of 97 help tests** at base `1577f600`).

## 2. What changed in SW-522 (scope)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | Recompute/assert all seven current actual input hashes against `pinnedInputs` and the new `pinRefreshFinal.inputs`; assert the w507 `pinRefresh` block stays historical (`v3-client` `6ca115a9…`, help source v1.3.0 `18287b96…`); assert the w487 audit pins stay frozen; assert `helpReview` v1.4.0 / 26 articles; flip the `newUiHelpContent` assertions to positive (3 dedicated articles, mention true, search 3/10/14, 36 localized sections); assert the new `pinRefreshFinal` metadata/history. **Unchanged:** count/hook/negative-control assertions, live variance rule, opt-in live wrapper. |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | Top-level `pinnedInputs` re-pinned (`v3ClientSha256` → `fd841b17…`, `helpSourceSha256` → `b86a0bc1…`, `helpSourceVersion` → `1.4.0`); `helpReview` v1.4.0 / 26 articles / pending 26 (18 critical, 0 independent, coverage RED, benchmark unreviewed); `newUiHelpContent` → positive w516 state; new `pinRefreshFinal` block (w515 + w516 commits, seven current input hashes, historical w500/w507 values); verdict headline + `newUiHelpContentAbsent:false`; limits/tests refreshed. The w507 `pinRefresh` block is left as the historical snapshot. |
| `docs/implementation/workstreams/v7-help-h08-inventory-validation.md` | Handoff addendum: final pins, v1.4.0 / 26 articles, positive new-UI content state, updated limits/tests. |
| `docs/implementation/workstreams/v7-help-h08-validation-pins-final.md` | **NEW** — this record. |
| `docs/implementation/workstreams/v7-help-h08-validation-pins.md` | One superseded-by-SW-522 pointer added only; the SW-507 historical record is not rewritten. |
| `docs/implementation/workstreams/v7-help-new-ui-dedicated-content.md` | One pointer updated: its note that the w500 validation help-source pin stayed frozen is superseded by SW-522's re-pin (the w500/w507 historical values stay in `pinRefreshFinal.historicalPins`). |

**Not edited:** product source (incl. `v3-client.js`), help content (`shall-help.v1.json`), the H08 inventory evidence, the w487 audit evidence, other tests, the w507 `pinRefresh` / `pinRefreshFinal.historicalPins` values, review state or any manifest/migration.

## 3. Final pins (all seven re-read from disk)

| Key | Path | Current actual sha256 |
|---|---|---|
| `v3ClientSha256` | `apps/local-runtime/src/v3-client.js` | `fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74` |
| `helpSourceSha256` | `docs/help/shall-help.v1.json` | `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a` |
| `h08InventorySha256` | `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | `28d8e033443a0dc255cd0c6eb78bbd954b78127dfd37800d303b9138feaa1452` |
| `w487AuditEvidenceSha256` | `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | `45fb5aaecf73bffbf4fad36cb29c4fa41d6d94c9178947654d3513a9839a1d09` |
| `h08RefreshDocSha256` | `docs/implementation/workstreams/v7-help-h08-inventory-refresh.md` | `ea030c91d907b7f402dd9309a7ccf0fa33bdd25ea2bb4bc3816a4dc58f36bdab` |
| `h08InventoryDocSha256` | `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | `e3c25ebeb4b62bc30464137c7c070d75be9d43fabe37a29f0d577b028891777d` |
| `w487AuditDocSha256` | `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | `c9e5da5971727df65d841020f2f5f419e00d4f97e5f24249e04fd00570eb5f5d` |

**Historical pins kept, not rewritten:** the w487 `AUDIT.pinnedInputs` keeps `v3ClientSha256` `394c5969…` and help source v1.3.0 `18287b96…`; the w507 `pinRefresh` block keeps `v3Client` `6ca115a9…` (after w499 + w504) and help source `18287b96…`; `pinRefreshFinal.historicalPins.w500AbsenceSnapshot` keeps the original `helpSourceMentionsNewUi:false` / dedicated `0` / search `0` state. `pinRefreshFinal.inputs` and top-level `pinnedInputs` are the current actual values.

## 4. What w515 and w516 changed (and what did not)

**w515 — `v3-client.js` `+78/-0`, hash `6ca115a9…` → `fd841b17…`:**
- client-only Project Health payload checker (`v7PhCheckedPayload`) additions for **W509-O1/O2**: classification buckets must equal `report.reasons` filtered by classification (order and structural JSON equality), summary blocker/unknown/warning counts must equal the reason classifications, freshness stale/undated/future counts must equal their evidence array lengths, the freshness state must agree with the observations, and the observed freshness counts are re-derived from `ci.runs` (current run only), `checks.checks`, `dependencies.dependencies`, `coverage`, `security`.
- **No DOM control added/removed; no hook spec, help id, help trigger or help source change.**

**w516 — `docs/help/shall-help.v1.json` v1.3.0 → v1.4.0, hash `18287b96…` → `b86a0bc1…`:**
- 3 dedicated EN+AR articles: **`release-provenance`**, **`context-quality`**, **`project-health`** (6 sections per locale each = 36 localized sections; 18 per locale); articles 23 → **26**; examples 46 → 52; pending articles 23 → 26; critical stays **18**; localized articles/search docs 46 → 52; 3 new search aliases; benchmark queries stay 262 and **unreviewed**.
- Search via the real `searchHelp(buildHelpIndex(source))`, locale `en`: `provenance` total **3**, top `release-provenance`; `context quality` total **10**, top `context-quality`; `project health` total **14**, top `project-health`. Whole-JSON terms still absent: `review interval`, `v7cq`, `v7release`, `v7ph`.
- Help review state is **unchanged**: `reviewed:false`, `sourceStatus: baseline-authored-unreviewed`, `verifiedAt` null for all 26 articles, critical verified 0, independent 0/18, coverage gate `ok:false` with 18 `missing-critical-verification` failures, quality findings 37 / critical findings 36 (18 + 18 + 1 benchmark-unreviewed), `releaseReady:false`.
- The 5 new-UI controls are unchanged and still data-help-id-only: 4 hooked to the generic `diagnostics.check` → `errors-troubleshooting#recovery`, the Project select unhooked, **0 `?` triggers**, `ariaDescribedByHelpControls` 0. **SW-487-F1 is addressed by w516 content only** (archived w487 audit stays OPEN; independent content review pending); **SW-487-F2 stays OPEN**.

## 5. Counts / gates that must stay unchanged (asserted)

- H08: **931 controls / 893 hooked / 38 missing / 95.92% / RED**; 74 surfaces (73 with controls, 69 with any hook); 98 `?` triggers; 155 consequential / 19 disabled; missing-by-surface unchanged (new only `data-v7ph-project`, other 37 from w487).
- Static hook table: 18 original specs / 15 original distinct helpIds; 261 expanded specs / 261 unique selectors / 58 trigger specs / 117 distinct helpIds; w478 Project Health spec is data-only; select not in the selector map.
- Negative controls unchanged: baseline 931/893/38 RED → one synthetic hook 931/894/37 RED → all synthetic hooks 931/931/0 GREEN.
- Live variance rule unchanged: the opt-in wrapper accepts only the documented **±1** Git-plugin fixture variance in `view:plugins:discover` (missing fixed at 38; every other surface/row strict; tracked H08 evidence never overwritten).
- Help gate unchanged: **RED** — 18 critical unreviewed, 0/18 independent, benchmark unreviewed, `releaseReady:false`.

## 6. Tests / verification (from the worktree at `1577f600` + this commit)

| Run | Command | Result |
|---|---|---|
| Focused validation test (default) | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 9 pass · 0 fail · 1 skipped (opt-in live) · exit 0** |
| Validation test + opt-in live wrapper | `SHALL_H08_INVENTORY_VALIDATION_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 10 pass · 0 fail · 0 skipped · exit 0** (61.0 s; spawns the unmodified inventory harness to a temp evidence path; ±1 variance only; missing 38) |
| All 18 help test files | `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` | **97 tests · 86 pass · 0 fail · 11 opt-in skipped · exit 0** |
| Help coverage gate | `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — v1.4.0 `b86a0bc1…`, articles 26 / critical 18, coverage failures 18, independentReview 0/18, benchmark reviewed=false, quality critical findings 36, structural blockers 0 |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 0 findings (current tree only)** |
| Whitespace | `git diff --check` | clean |

## 7. Limits (honest)

1. This is a static pin/evidence refresh. It does not re-run the inventory or produce new H08 counts; `v10-h08-help-ui-inventory-2026-12-23.json` (sha `28d8e033…`) and the w487 audit evidence are untouched. The live wrapper run at `1577f600` passed 10/10 within the documented ±1 Git-plugin variance (missing fixed at 38); it writes temp evidence only and never overwrites the tracked evidence.
2. **No help content review** was performed; all 26 articles (18 critical) stay `baseline-authored-unreviewed`, `reviewed:false`, `verifiedAt` null, 0/18 independent, coverage RED, benchmark unreviewed, releaseReady false. No `verifiedAt` set; no GO.
3. The new-UI controls still have **no contextual `?` trigger / no aria-describedby→help** (SW-487-F2 OPEN). Adding reachability would need a `v3-client.js` change, which this slice did not make.
4. The w487 audit and w507 pin-refresh evidence keep their historical snapshot values (pins, F1 OPEN, v1.3.0 help source, absence fields). Only the validation evidence current pins/positive content state and the validation handoff were refreshed.
5. A full workspace suite was not run; only the focused H08 validation test and the 18 help test files were run in this slice, plus the help coverage gate and secret scan. The w487/`v10-r01-real-source-manifest` branch-guard/R01 main refresh items remain outside this slice.
6. The validation evidence's `scope`/`headDelta` blocks remain the w500/w507 historical record; SW-522's changes are recorded in `pinRefreshFinal` and the `tests` block.

## 8. Next actions for the lead

- Treat the pins as **current at `1577f600`**: v3-client `fd841b17…`, help source v1.4.0 `b86a0bc1…`; validation test green (9 pass + 1 opt-in skip; live 10/10); 18 help files 97 tests / 0 fail / 11 skipped.
- Keep **931 / 893 / 38 / 95.92% RED**, missing 38, 98 `?`, 18/15/261/261/58/117 unchanged; keep help **unreviewed / 18 critical / 0 independent / benchmark unreviewed**.
- **SW-487-F1** content is added (w516) but independent review is still pending; **SW-487-F2** (no `?` triggers) stays OPEN; a future v3-client change re-opens the pin requirement for this validation.
- R01 real-source-manifest / checkpoint pins referencing the previous help-source hash remain the normal main-branch refresh work owned outside this slice.
