# V7.1 H08 — SW-534 validation pin refresh after w532 (`v3-client.js`)

> **Status:** **PIN / EVIDENCE REFRESH — read-only validation unit restored to green** · validation test **10 tests · 9 pass · 0 fail · 1 opt-in skip** · all 20 help test files **113 tests · 102 pass · 0 fail · 11 opt-in skipped** · **H08 gate RED (unchanged): 935 / 898 / 37 / 96.04%, 102 `?` triggers** · help **reviewed:false / 18 critical / 0 independent / benchmark unreviewed** · **NO source or help content edit, NO GO**
>
> **Task:** SW-534 / H08 / R05 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w534-help-pins`
> **Branch:** `swarm/v7-help-h08-pins-after-w532` · **Worktree:** `.worktrees/worker-534-help-pins` · **Base:** `d06b9077ef08bbeef9267a760be5b67c178388f5` (`d06b9077`, merge of w532)
> **Predecessor pin state:** `v7-help-new-ui-triggers-and-select-hook.md` (SW-527) · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Superseded for current pins (SW-551 after w548):** this w534 record stays historical — w548 (`3181aa43`, merged `b38e336c`) moved `v3-client.js` from `6430b63c…` (2,522,725 B) to `1d14cca5…` (2,526,888 B) with no DOM control, hook spec, help id or help source change; H08 stays **935 / 898 / 37 / 96.04% RED / 102 `?` triggers**, 264 specs. Current pins and the new `pinRefreshW551` block are in `v7-help-pins-after-w548.md`.

## 1. Why this refresh was needed

After SW-527 pinned the validation evidence's `v3ClientSha256` to `fe9ccad8…`, **w532** (`45bd57b0`, merged `d06b9077`) changed `apps/local-runtime/src/v3-client.js` to `6430b63c…` for the Project Health UI freshness lows W524-O1/O2. Running all help tests at base `d06b9077` produced **3 failures of 113** (99 pass / 3 fail / 11 skipped): all three were the stale `v3ClientSha256` literal.

| Input | After SW-527 | Now (SW-534 at `d06b9077`) | Changed by |
|---|---|---|---|
| `apps/local-runtime/src/v3-client.js` | `fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70` · 2,518,540 B | **`6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536`** · **2,522,725 B** | **w532** (`45bd57b0`, merged `d06b9077`): Project Health UI freshness lows W524-O1/O2, `v3-client.js` only, `+77/-5` (82 changed lines) |

The failing tests were:

| Test file | Failing test | Assertion |
|---|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | `SW-527 reachability …` | `w527.v3Client.afterSha256 === sha256(current v3-client.js)` |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | `SW-527 validation evidence …` | `VALIDATION.pinnedInputs.v3ClientSha256 === sha256(current v3-client.js)` |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | `SW-527 pins …` | `VALIDATION.pinnedInputs.v3ClientSha256 === 'fe9ccad8…'` |

## 2. What changed in SW-534 (scope)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | `VALIDATION.pinnedInputs.v3ClientSha256` literal → `6430b63c…`; assert the w527 pin block stays historical (`fe9ccad8…`) and add assertions for the new `pinRefreshW534` block (before/after hashes, bytes, base, changed pin, unchanged hook table/counts/review state, test records). Count/hook/negative-control/review-state assertions and the opt-in live wrapper are unchanged. |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | `VALIDATION.pinnedInputs.v3ClientSha256` literal → `6430b63c…`; assert w527 stays historical and the new `pinRefreshW534` block matches the current client. |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | Top-level `pinnedInputs.v3ClientSha256` → `6430b63c…`; new `pinRefreshW534` block; `verdict.pinsRefreshedByW534`; `evidenceLabel` and a limit entry note the refresh; `tests.validationReRunAfterW534`, `tests.focusedHelpSuiteAfterW534`, `tests.secretScanAfterW534` recorded. The w507 `pinRefresh`, w522 `pinRefreshFinal` and w527 `pinRefreshW527` blocks are untouched historical snapshots. |
| `docs/implementation/workstreams/v7-help-h08-inventory-validation.md` | Addendum: SW-534 pin refresh paragraph, header pointer, file/run rows and limit. |
| `docs/implementation/workstreams/v7-help-new-ui-triggers-and-select-hook.md` | Superseded-for-current-pins banner only; the SW-527 record and its pin table stay as the historical snapshot. |
| `docs/implementation/workstreams/v7-help-new-ui-dedicated-content-validation.md` | One superseded pin pointer noting SW-525-F2 (the pre-existing pin drift at base `cea42fb1`) is resolved by the later pin refreshes. |
| `docs/implementation/workstreams/v7-help-h08-validation-pins-final.md` | One superseded-for-current-pins pointer only. |
| `docs/implementation/workstreams/v7-help-h08-pins-after-w532.md` | **NEW** — this record. |

**Not edited:** product source (incl. `v3-client.js`), help content (`docs/help/shall-help.v1.json`), the H08 inventory evidence (`reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`), the w487 audit evidence, any other test, review state, manifest or migration.

## 3. Pins (all seven recorded inputs re-read from disk)

| Key | Path | Current actual sha256 |
|---|---|---|
| `v3ClientSha256` | `apps/local-runtime/src/v3-client.js` | `6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536` |
| `helpSourceSha256` | `docs/help/shall-help.v1.json` | `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a` |
| `h08InventorySha256` | `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | `47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78` |
| `w487AuditEvidenceSha256` | `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | `45fb5aaecf73bffbf4fad36cb29c4fa41d6d94c9178947654d3513a9839a1d09` |
| `h08RefreshDocSha256` | `docs/implementation/workstreams/v7-help-h08-inventory-refresh.md` | `ea030c91d907b7f402dd9309a7ccf0fa33bdd25ea2bb4bc3816a4dc58f36bdab` |
| `h08InventoryDocSha256` | `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | `e3c25ebeb4b62bc30464137c7c070d75be9d43fabe37a29f0d577b028891777d` |
| `w487AuditDocSha256` | `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | `c9e5da5971727df65d841020f2f5f419e00d4f97e5f24249e04fd00570eb5f5d` |

**Only `v3ClientSha256` changed.** The other six recorded input hashes equal the w527 values (unchanged file bytes).

**Historical pins kept, not rewritten:** the w487 `AUDIT.pinnedInputs` keeps `v3-client` `394c5969…` (help source v1.3.0 `18287b96…`); the w507 `pinRefresh` keeps `6ca115a9…`; the w522 `pinRefreshFinal` keeps `fd841b17…`; the w527 `pinRefreshW527` keeps `fe9ccad8…`. Top-level `pinnedInputs` and `pinRefreshW534` are the current actual values.

## 4. What w532 changed (and what did not)

**w532 — `v3-client.js` `+77/-5` (82 changed lines), `fe9ccad8…` → `6430b63c…`:**

- all six diff hunks are inside the Project Health freshness validation/render helpers: `v7PhCheckedPayload` now validates the shape of each freshness evidence entry (`v7PhFreshnessEvidenceOk` / `V7_PH_FRESHNESS_EVIDENCE_FIELDS` / `V7_PH_FRESHNESS_CATEGORIES`), requires boolean `run.current`, ties `coverage`/`security` freshness to their evidence and validates `stale` / `observedAt` / `ageHours` consistency, and derives the observed freshness counts from those fields.
- `v7PhFreshnessIssueHtml` renders the freshness issue list entries from string-typed fields only (primitive / malformed entries become a fixed placeholder instead of `String(entry)`).
- **No DOM control added/removed; no help hook spec, help id or trigger changed; no help source change.** Deep-equality of the parsed tables before/after (from `45bd57b0^` vs current):

| Parsed client table | Before | After | Deep-equal |
|---|---:|---:|---|
| `HELP_HOOK_SPECS` | 18 specs / 15 distinct helpIds | 18 / 15 | **YES** |
| `HELP_HOOK_SPECS_EXPANDED` | 264 specs / 264 unique selectors / 63 triggers / 122 helpIds | 264 / 264 / 63 / 122 | **YES** |
| `HELP_CONTEXTUAL` | unchanged | unchanged | **YES** |
| `HELP_EXTRA_ENTRIES` | unchanged (5 `ui.v7.*`) | unchanged | **YES** |

## 5. Counts / gates that must stay unchanged (asserted)

- H08 committed inventory: **935 controls / 898 hooked / 37 missing / 96.04% / RED**, **102 `?` triggers**, 74 surfaces (73 with controls, 69 with any hook), 390 `data-help-id` elements, 9 aria-describedby controls / 0 → help; negative controls intact (935/898/37 RED → 935/899/36 RED → 935/935/0 GREEN).
- Static hook table: 18 original specs / 15 original distinct helpIds; 264 expanded specs / 264 unique selectors / 63 trigger specs / 122 distinct helpIds.
- Help gate unchanged: `reviewed:false`, `sourceStatus:baseline-authored-unreviewed`, 26 articles / 18 critical, 0 verifiedAt, 0/18 independent, coverage RED (18 `missing-critical-verification`), 37 quality findings / 36 critical, benchmark unreviewed (262 queries), `releaseReady:false`.
- The committed H08 inventory evidence (sha `47fe2b22…`), w487 audit evidence and help source v1.4.0 are unchanged by SW-534.

## 6. Tests / verification (worktree at `d06b9077` plus the SW-534 commit)

| Run | Command | Result |
|---|---|---|
| Validation test (default, static) | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 9 pass · 0 fail · 1 skipped (opt-in live) · exit 0** |
| All help test files (20 files matched by the glob) | `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` | **113 tests · 102 pass · 0 fail · 11 skipped (opt-in) · exit 0** |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 2046 tracked text files, 0 findings (current tree only)** |
| Whitespace | `git diff --check` | clean |

No live Chromium rerun was performed by SW-534: this is a static pin refresh, and the H08 inventory evidence was not rewritten.

## 7. Limits (honest)

1. This is a static pin/evidence refresh only. It does not re-run the inventory, change H08 counts, or re-audit the help hooks; the committed H08 inventory evidence and w487 audit evidence are byte-identical to their prior hashes.
2. **No help content review** was performed; all 26 articles (18 critical) remain baseline-authored-unreviewed, `reviewed:false`, no `verifiedAt`, 0/18 independent, coverage RED, benchmark unreviewed, `releaseReady:false`. No self-review or release claim.
3. Only the validation test, the new-UI triggers test, the validation evidence JSON, the validation handoff, the w527 triggers handoff, the w525 content-validation handoff, the w522 pins-final handoff and this new doc were edited. Historical pin blocks stay frozen; the w487 audit pins are not current pins.
4. The pins are exact for base `d06b9077` plus the SW-534 commit. Any later edit to `v3-client.js`, the help source, the H08 inventory, the w487 audit evidence, the inventory/refresh docs or the audit docs re-opens the pin refresh requirement.
5. The default validation run includes 1 opt-in live skip; the 11 help-suite skips are the pre-existing opt-in live wrappers. No live wrapper was executed in this slice.
6. `w532` changed only `v3-client.js` (plus its own tests/docs). Its `v7PhCheckedPayload` / `v7PhFreshnessIssueHtml` changes are client validation/copy logic; the parsed help tables are deep-equal before/after, which is the static evidence that the H08 inventory counts are unchanged.

## 8. Next actions for the lead

- Treat the current pin as `v3-client.js` `6430b63c…` (2,522,725 B) and the current H08 counts as **935 / 898 / 37 / 96.04% RED / 102 `?` triggers**.
- Merge SW-534 with the usual pin-refresh slices; validation test green (9 pass + 1 opt-in skip) and all help tests green (113 tests · 102 pass · 0 fail · 11 skipped).
- Keep help **unreviewed / 18 critical / 0 independent / benchmark unreviewed**; no release claim.
- If `v3-client.js` or any other recorded input changes again, re-run the help suite and re-pin via a new `pinRefresh` block, keeping the w527 block as history.
