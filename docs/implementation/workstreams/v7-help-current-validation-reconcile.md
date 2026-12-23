# V7.1 H08 — SW-599 current Help validation reconciliation after w596 v1.4.2 trigger wiring

> **Status:** **DONE — static validation reconciled, keychain-free; HELP UNREVIEWED / coverage RED.** H08 current snapshot: 975 controls / 937 hooked / 38 missing / 96.10% RED, 119 `?` triggers, 74 surfaces; static table 18 original specs / 15 ids, 307 expanded specs / 307 unique selectors / 84 triggers / 133 helpIds.
>
> **Task:** SW-599 / H08 / current-validation batch · **Timeline:** tree `tree-5b69afa374319480`
> **Branch:** `swarm/v7-help-v142-current-validation-reconcile` · **Worktree:** `.worktrees/worker-599-help-pins-batch` · **Base:** `3aa3f4028d135e5749968e0a8c08d04ffd51a4ae` (`3aa3f402`, w596 merge)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` (`pinRefreshW599`, current top-level fields); H08 snapshot `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (w596, untouched).

## 1. What changed

Only current validation expectations, the validation evidence pin block and docs. **No source, no help content, no inventory/history evidence was edited.**

| Pin | Before (w551/w588 state) | After (w596 snapshot) |
|---|---|---|
| `v3-client.js` sha256 | `1d14cca5…` (2,526,888 B) | **`8def27d6ce0132f3a389e6ee5bc3fa578b3e2442e438d78ded14e6578f0167b1`** (2,672,188 B) |
| H08 inventory sha256 | `47fe2b22…` (840,269 B) | **`c02980a50a508f8c58d1f04ed0b669974a412aa2d1b8e5e5981089caa0c10129`** (882,376 B) |
| help source v1.4.2 | `b47bf338…` (510,770 B) | unchanged — 28 articles / 18 critical / 141+141 sections / 56 examples / 55 interactive entries |
| H08 counts | 935 / 898 / 37 / 96.04% / 102 `?` | **975 / 937 / 38 / 96.10% / 119 `?`** |
| static hook table | 18/15, 264/264/63/122 | **18/15, 307/307/84/133** |

The one new missing rendered control is **Check QA evidence** (`data-v7qe-refresh`) on `settings:v7-controls`; the prior 37 missing controls are unchanged (9 consequential-heuristic, 0 disabled). The new hooked controls come from the w596 v1.4.2 Workspace tree, rich-response, shipped Steer and isolated-restore hook wiring (+43 specs / +21 triggers / +11 helpIds).

## 2. History preserved (not rewritten)

- w487 audit evidence/docs, the archived 931/893/38 snapshot and the w487/current audit assertions are frozen.
- Validation evidence `pinRefresh`, `pinRefreshFinal`, `pinRefreshW527`, `pinRefreshW534`, `pinRefreshW538`, `pinRefreshW551`, `pinRefreshW588` blocks keep their recorded values. `pinRefreshW599` is additive and holds the before/after hashes, byte sizes, counts, hook table and unchanged review state.
- Earlier help handoffs (w527 triggers, w534/w551 pin notes, w545 context-KPI validation, etc.) keep their historical counts; no historical raw evidence was rewritten.
- Help review state unchanged: `reviewed:false`, 18 critical pending / **0/18 independent**, coverage RED, benchmark unreviewed, releaseReady false. No weakening and no skip-as-pass.

## 3. Files touched

- 7 affected test files: `v10-h08-help-ui-inventory-validation.test.js`, `v10-help-new-ui-triggers.test.js`, `v10-help-new-ui-anchors-audit.test.js`, `v10-help-context-kpi-wording-validation.test.js`, `v10-help-hooks-expansion.test.js`, `v10-help-hooks-remaining.test.js`, `v10-help-new-ui-content-validation.test.js`.
- `v10-h05-accessibility-audit.test.js` — only its current H08 cross-check literals (935/898/37/96.04 → 975/937/38/96.1) used by the validation stale-pin scan; no threshold weakened.
- `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` — current top-level fields + additive `pinRefreshW599` + post-run test records.
- `docs/implementation/workstreams/v7-help-h08-inventory-validation.md` (header note + §9), this new handoff.

## 4. Verification (keychain-free, targeted only)

| Run | Result |
|---|---|
| 7 affected help test files | 54 tests · 51 pass · 0 fail · 3 opt-in skip · exit 0 |
| all 22 `apps/local-runtime/test/*help*.test.js` | **125 tests · 114 pass · 0 fail · 11 opt-in skip · exit 0** |
| focused `packages/shall-product` help/contextualHelp tests (7 files) | **114 tests · 114 pass · 0 fail · 0 skip · exit 0** |
| `node scripts/secret-scan.mjs` | passed — 0 findings |

The 11 skips are the pre-existing opt-in live Chromium / benchmark / packaged-App tests (env-gated by design); no test was skipped or weakened to turn it green. No `npm test`, no Keychain/SecureStore/credentials tests were run. No live Chromium rerun was performed by SW-599 (static reconciliation only).

## 5. Limits

- Counts are re-derived from the committed w596 inventory snapshot at base `3aa3f402`; no new live browser evidence was produced by this batch.
- H01–H03/H05–H07 were not re-run; the unrelated ledger-validation suite is outside this help scope and stays as found.
- The rich-response controls are not in the 975 H08 denominator (the synthetic chat fixture has no completed assistant output); they are covered by the opt-in scroll/rich tests.
- Pins are exact for base `3aa3f402` plus this SW-599 commit; historical blocks are exact only for their recorded bases.
