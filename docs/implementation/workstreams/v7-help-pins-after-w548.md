# V7.1 H08 — SW-551 validation pin refresh after w548 (`v3-client.js`)

> **Status:** **PIN / EVIDENCE REFRESH — read-only validation unit restored to green** · validation test **10 tests · 9 pass · 0 fail · 1 opt-in skip** · all 21 help test files **122 tests · 111 pass · 0 fail · 11 opt-in skipped** · **H08 gate RED (unchanged): 935 / 898 / 37 / 96.04%, 102 `?` triggers, 264 specs** · help **reviewed:false / 18 critical / 0 independent / benchmark unreviewed** · **NO source or help content edit, NO GO**
>
> **Task:** SW-551 / H08 / R05 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w551-help-pins`
> **Branch:** `swarm/v7-help-pins-after-w548` · **Worktree:** `.worktrees/worker-551-help-pins` · **Base:** `b38e336c6051cb3461f75649ebd5b32d55abbbcb` (`b38e336c`, merge of w548)
> **Predecessor pin state:** `v7-help-h08-pins-after-w532.md` (SW-534) + help source re-pin by SW-538 · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Why this refresh was needed

After SW-534 pinned the validation evidence's `v3ClientSha256` to `6430b63c…` (and SW-538 re-pinned only the help source to v1.4.1), **w548** (`3181aa43`, merged `b38e336c`) changed `apps/local-runtime/src/v3-client.js` to `1d14cca5…` for the Project Health CI `current` latest-per-workflow tie and the delivery freshness tally residual (W541-O1). Running all help tests at base `b38e336c` produced **4 failures of 122** (107 pass / 4 fail / 11 skipped); all four were the stale `v3ClientSha256` / `CLIENT_SHA` literal.

| Input | After SW-534 | Now (SW-551 at `b38e336c`) | Changed by |
|---|---|---|---|
| `apps/local-runtime/src/v3-client.js` | `6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536` · 2,522,725 B | **`1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3`** · **2,526,888 B** | **w548** (`3181aa43`, merged `b38e336c`): Project Health CI current/latest + delivery freshness tally residual, `v3-client.js` only, `+80/-4` (84 changed lines) |

The failing tests were:

| Test file | Failing test | Assertion |
|---|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | `SW-527 reachability …` | `w534.v3Client.afterSha256 === sha256(current v3-client.js)` |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | `SW-527 validation evidence …` | `VALIDATION.pinnedInputs.v3ClientSha256 === sha256(current v3-client.js)` |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | `SW-527 pins …` | `VALIDATION.pinnedInputs.v3ClientSha256 === '6430b63c…'` |
| `apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` | `SW-545 source identity …` | `sha256(current v3-client.js) === CLIENT_SHA` (w545 snapshot literal) |

## 2. What changed in SW-551 (scope)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | `VALIDATION.pinnedInputs.v3ClientSha256` literal → `1d14cca5…`; assert the w534 pin block stays historical (`6430b63c…`) and add assertions for the new `pinRefreshW551` block (before/after hashes, bytes, base, commit/merge, changed pin, unchanged hook table/counts/review state, test records). Count/hook/negative-control/review-state assertions and the opt-in live wrapper are unchanged. |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | `VALIDATION.pinnedInputs.v3ClientSha256` literal → `1d14cca5…`; assert w534 stays historical and the new `pinRefreshW551` block matches the current client. |
| `apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` | `CLIENT_SHA` / `CLIENT_BYTES` → current actual `1d14cca5…` / 2,526,888 B; keep the w545 snapshot (and SW-525 fix-parent) hash/bytes as `CLIENT_SHA_AT_W545` / `CLIENT_BYTES_AT_W545`; assert the SW-545 evidence `shippedKpi` snapshot and its new `pinRefreshW551` addendum. No wording/count/review assertion was removed. |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | Top-level `pinnedInputs.v3ClientSha256` → `1d14cca5…`; new `pinRefreshW551` block; `verdict.pinsRefreshedByW551`; `evidenceLabel` and a limit entry note the refresh; `tests.validationReRunAfterW551`, `tests.focusedHelpSuiteAfterW551`, `tests.secretScanAfterW551` recorded. The w507 `pinRefresh`, w522 `pinRefreshFinal`, w527 `pinRefreshW527`, w534 `pinRefreshW534` and w538 `pinRefreshW538` blocks are untouched historical snapshots. |
| `reports/evidence/v7-help-context-kpi-wording-validation-2026-12-23.json` | Additive `pinRefreshW551` addendum + one limit entry only: the w545 `shippedKpi` / `claims` snapshot stays as recorded; the addendum pins the current v3-client bytes and confirms the help source / KPI / counts / review claims are unchanged. |
| `docs/implementation/workstreams/v7-help-h08-inventory-validation.md` | Addendum: SW-551 pin refresh paragraph, header pointer, file/run rows and limit. |
| `docs/implementation/workstreams/v7-help-new-ui-triggers-and-select-hook.md` | Superseded-for-current-pins banner refreshed to the w551 pin; the SW-527 record and its pin table stay as the historical snapshot. |
| `docs/implementation/workstreams/v7-help-new-ui-dedicated-content-validation.md` | Superseded pin pointer updated to the w551 pin. |
| `docs/implementation/workstreams/v7-help-h08-validation-pins-final.md` | Superseded-for-current-pins pointer updated to the w551 pin. |
| `docs/implementation/workstreams/v7-help-h08-pins-after-w532.md` | Superseded-for-current-pins pointer added; the w534 record stays historical. |
| `docs/implementation/workstreams/v7-help-context-kpi-wording-validation.md` | Superseded pin pointer added; the w545 validation record stays historical. |
| `docs/implementation/workstreams/v7-help-pins-after-w548.md` | **NEW** — this record. |

**Not edited:** product source (incl. `v3-client.js`), help content (`docs/help/shall-help.v1.json`), the H08 inventory evidence (`reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`), the w487 audit evidence, any other test, review state, manifest or migration.

## 3. Pins (all seven recorded inputs re-read from disk)

| Key | Path | Current actual sha256 |
|---|---|---|
| `v3ClientSha256` | `apps/local-runtime/src/v3-client.js` | `1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3` |
| `helpSourceSha256` | `docs/help/shall-help.v1.json` | `fbe11368d12ed703bb32badf544cd072ea2d0e05bb38dd8a4d9825ee3a4802ad` |
| `h08InventorySha256` | `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | `47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78` |
| `w487AuditEvidenceSha256` | `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | `45fb5aaecf73bffbf4fad36cb29c4fa41d6d94c9178947654d3513a9839a1d09` |
| `h08RefreshDocSha256` | `docs/implementation/workstreams/v7-help-h08-inventory-refresh.md` | `ea030c91d907b7f402dd9309a7ccf0fa33bdd25ea2bb4bc3816a4dc58f36bdab` |
| `h08InventoryDocSha256` | `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | `e3c25ebeb4b62bc30464137c7c070d75be9d43fabe37a29f0d577b028891777d` |
| `w487AuditDocSha256` | `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | `c9e5da5971727df65d841020f2f5f419e00d4f97e5f24249e04fd00570eb5f5d` |

**Only `v3ClientSha256` changed.** The other six recorded input hashes equal the w534/w538 values (unchanged file bytes). Help source stays v1.4.1 at 455,747 B / `fbe11368…` (semantic `607cd49e…`).

**Historical pins kept, not rewritten:** the w487 `AUDIT.pinnedInputs` keeps `v3-client` `394c5969…` (help source v1.3.0 `18287b96…`); the w507 `pinRefresh` keeps `6ca115a9…`; the w522 `pinRefreshFinal` keeps `fd841b17…`; the w527 `pinRefreshW527` keeps `fe9ccad8…`; the w534 `pinRefreshW534` keeps `6430b63c…`; the w538 `pinRefreshW538` keeps the help source v1.4.1 pin. Top-level `pinnedInputs` and `pinRefreshW551` are the current actual values. The SW-545 validation evidence keeps its w545 `shippedKpi.sha256` snapshot (`6430b63c…`, 2,522,725 B) and gains a `pinRefreshW551` addendum with the current bytes.

## 4. What w548 changed (and what did not)

**w548 — `v3-client.js` `+80/-4` (84 changed lines), `6430b63c…` → `1d14cca5…`:**

- All hunks are inside `v7PhCheckedPayload` (`v3-client.js` ~16101–16236), the Project Health freshness validation helper: CI `current` is tied to the latest observation per workflow (exactly one current per workflow, the latest by `observedAt` with equal timestamps broken by greater run id); CI counts (`runs` / `workflows` / `currentRuns` / `superseded` / `stale` / `undated` / `future`) must describe that same selection and `ci_evidence_missing` is tied to an empty run list.
- Delivery rows with `observedAt: null` or a timestamp later than `evaluatedAt` now contribute to the browser freshness tally (`observedFreshness.undated` / `.future`) with matching `delivery.counts`; delivery never contributes fresh/stale.
- **No DOM control added/removed; no help hook spec, help id or trigger changed; no help source change.** Deep-equality of the parsed tables before/after (from `3181aa43^` vs current):

| Parsed client table | Before | After | Deep-equal |
|---|---:|---:|---|
| `HELP_HOOK_SPECS` | 18 specs / 15 distinct helpIds | 18 / 15 | **YES** |
| `HELP_HOOK_SPECS_EXPANDED` | 264 specs / 264 unique selectors / 63 triggers / 122 helpIds | 264 / 264 / 63 / 122 | **YES** |
| `HELP_CONTEXTUAL` | unchanged | unchanged | **YES** |
| `HELP_EXTRA_ENTRIES` | unchanged (5 `ui.v7.*`) | unchanged | **YES** |

## 5. Counts / gates that must stay unchanged (asserted)

- H08 committed inventory: **935 controls / 898 hooked / 37 missing / 96.04% / RED**, **102 `?` triggers**, 74 surfaces, 390 `data-help-id` elements, 9 aria-describedby controls / 0 → help; negative controls intact (935/898/37 RED → 935/899/36 RED → 935/935/0 GREEN).
- Static hook table: 18 original specs / 15 original distinct helpIds; 264 expanded specs / 264 unique selectors / 63 trigger specs / 122 distinct helpIds.
- Help gate unchanged: `reviewed:false`, `sourceStatus:baseline-authored-unreviewed`, help source **v1.4.1** 455,747 B / `fbe11368…`, 26 articles / 18 critical, 0 verifiedAt, 0/18 independent, coverage RED (18 `missing-critical-verification`), 37 quality findings / 36 critical, benchmark unreviewed (262 queries), `releaseReady:false`.
- The committed H08 inventory evidence (sha `47fe2b22…`), w487 audit evidence and help source v1.4.1 are unchanged by SW-551.

## 6. Tests / verification (worktree at `b38e336c` plus the SW-551 commit)

| Run | Command | Result |
|---|---|---|
| Validation test (default, static) | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 9 pass · 0 fail · 1 skipped (opt-in live) · exit 0** |
| All help test files (21 files matched by the glob) | `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` | **122 tests · 111 pass · 0 fail · 11 skipped (opt-in) · exit 0** |
| Affected files only (H08 validation + new-UI triggers + SW-545 validation) | `node --test apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js apps/local-runtime/test/v10-help-new-ui-triggers.test.js apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` | **24 tests · 23 pass · 0 fail · 1 skipped (opt-in) · exit 0** |
| Secret scan (after staging the SW-551 files) | `node scripts/secret-scan.mjs` | **passed — 2079 tracked text files, 0 findings (current tree only)** |
| Whitespace | `git diff --check` | clean |

No live Chromium rerun was performed by SW-551: this is a static pin refresh, and the H08 inventory evidence was not rewritten.

## 7. Limits (honest)

1. This is a static pin/evidence refresh only. It does not re-run the inventory, change H08 counts, or re-audit the help hooks; the committed H08 inventory evidence and w487 audit evidence are byte-identical to their prior hashes.
2. **No help content review** was performed; all 26 articles (18 critical) remain baseline-authored-unreviewed, `reviewed:false`, no `verifiedAt`, 0/18 independent, coverage RED, benchmark unreviewed, `releaseReady:false`. No self-review or release claim.
3. Only the three affected help tests, the two validation evidence JSONs, the help pin docs listed in §2 and this new doc were edited. Historical pin blocks stay frozen; the w487 audit pins are not current pins.
4. The pins are exact for base `b38e336c` plus the SW-551 commit. Any later edit to `v3-client.js`, the help source, the H08 inventory, the w487 audit evidence, the inventory/refresh docs or the audit docs re-opens the pin refresh requirement.
5. The default validation run includes 1 opt-in live skip; the 11 help-suite skips are the pre-existing opt-in live wrappers. No live wrapper was executed in this slice.
6. `w548` changed only `v3-client.js` (plus its own tests/docs). Its `v7PhCheckedPayload` changes are client validation logic; the parsed help tables are deep-equal before/after, which is the static evidence that the H08 inventory counts are unchanged.
7. The SW-545 validation evidence's w545 snapshot values (`shippedKpi.sha256` `6430b63c…`) are kept as recorded history; only the additive `pinRefreshW551` block names the current `1d14cca5…` bytes.

## 8. Next actions for the lead

- Treat the current pin as `v3-client.js` `1d14cca5…` (2,526,888 B) and the current H08 counts as **935 / 898 / 37 / 96.04% RED / 102 `?` triggers**.
- Merge SW-551 with the usual pin-refresh slices; validation test green (9 pass + 1 opt-in skip) and all help tests green (122 tests · 111 pass · 0 fail · 11 skipped).
- Keep help **unreviewed / 18 critical / 0 independent / benchmark unreviewed**; no release claim.
- If `v3-client.js` or any other recorded input changes again, re-run the help suite and re-pin via a new `pinRefresh` block, keeping the w551 block as history.
