# W869 — storage runtime enforcement evidence

Task **STORAGE-ADMISSION-RUNTIME-ENFORCEMENT** · tree `tree-5b69afa374319480` ·
worker `w869-storage-enforcement` · branch `swarm/storage-admission-runtime-enforcement` ·
base `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` · local-only (no push/PR/fetch/gh, no network,
no Kiorly, no real Ollama/download).

Design and semantics: [`docs/implementation/workstreams/w869-storage-runtime-enforcement.md`](../../../docs/implementation/workstreams/w869-storage-runtime-enforcement.md).

**Commit:** `4e0a6de66c2aecefbac43c3320c1394a64a5e376` — `feat(storage): enforce runtime storage admission for model installs (w869)` on `swarm/storage-admission-runtime-enforcement` (the branch tip adds only this commit-SHA note to the README/workstream doc). Local only; not pushed or merged.

## Files

| File | What it is |
|---|---|
| `real-default-check.mjs` | Reproducible read-only check script. Runs real `createApp()` with **no** `storageAdmission*` options (shipped policy + real statfs + real bounded scanner); the two spawn seams are fake guards that only record calls. Temp SQLite/dataDir only. Run from the worktree root: `node reports/evidence/w869-storage-runtime-enforcement/real-default-check.mjs > reports/evidence/w869-storage-runtime-enforcement/real-default-readonly-check-a.json` |
| `real-default-readonly-check-a.json` | Real Device A result, 2026-12-26T10:56:00Z (14:56 GST). See summary below. |
| `new-w869-tests.txt` | `node --test apps/local-runtime/test/w869-storage-runtime-enforcement.test.js` → 11 tests, 11 pass, 0 fail. |
| `focused-marketplace-boundary-tests.txt` | `v65-models-marketplace` (13) + `v7-boundary-curated-knowledge` (5) + `v7-boundary-sink-remaining` (10) + `v7-boundary-independent-validation` (22) → 50 pass, 0 fail. |
| `focused-storage-tests.txt` | `w845-storage-admission-api`, `w847-storage-admission-ui`, `w853-storage-inventory-api`, `w853-storage-inventory-scanner`, `w860-budget-token-audit-fixes`, `w861-scanner-storage-audit-fixes`, `w864-audit-postfix-recheck` → 64 pass, 0 fail. |
| `focused-model-settings-tests.txt` | `w857-new-surfaces-adversarial-audit`, `v5-model-evolution-api`, `v6-model-routing`, `v62-settings-registry`, `v63-installer`, `v64-model-release`, `v65-rtl-settings-ui`, `v65-settings-registry`, `v65-settings-ux`, `v65-sidebar-model`, `v65-sidebar-ui`, `v7-model-runtime-boundary` → 117 pass, 0 fail. |
| `opt-in-live-e2e-skip.txt` | `v65-models-live-e2e.test.js` (Chromium opt-in) → 1 skipped by its gate; fixture seams were added to that file but the live E2E was not run in this wave. |
| `app-line-pin-sweep.txt` | All 40 test files mentioning `14737`/`14738`: 354 pass / 8 fail. Every failure is an old `app.js` **byte/sha256** pin expecting `f2b73cd7…` while the new `app.js` is `d064b2e7…`; no line-budget or behaviour assertion failed. Pins intentionally not edited (no pins/R01 edits). |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` on the final staged tree → 0 findings. |
| `diff-check.txt` | `git diff --cached --check` → exit 0, no output. |

## Real Device A check summary (default seams, read-only)

- `GET /api/v1/v7/storage/admission` → HTTP 200, `readOnly:true`, `dryRun:true`, `sideEffects:false`,
  `pressure.level:"ok"`, `inventory.source:"scanner"`; scanner name `storageInventoryScanner` v1,
  `durationMs:200`, `truncated:true`, `truncatedCategories:["ci","caches","app-backups"]`,
  `categoriesMeasured:3`, `errors:0`.
- Measured `local-ai-models`: `usedBytes 37,431,065,875`, `measured:true`, `capBytes 32,212,254,720`,
  `overCapBytes 5,218,811,155`, `remainingToCapBytes:0`, `status:"over-cap"`.
- Dry-run preview `?category=local-ai-models&bytes=550502400` → `allowed:false`, `reasons:["category-cap"]`.
- `POST /api/v1/settings/models/install` `{name:"qwen2.5:0.5b"}` → **HTTP 409**,
  `code:"storage_admission/blocked"`, `reasons:["category-cap"]`, no `jobId`;
  estimate `550,502,400` B via `catalog-approximate-disk-requirement`; `reservation:false`, `sideEffects:false`.
- `POST /api/v1/models/install` `{identifier:"w353/model-fixture"}` → **HTTP 409**,
  `code:"storage_admission/blocked"`, `reasons:["category-cap"]`, no `jobId`;
  estimate `16,106,127,360` B via `policy-unreserved-headroom-reserve`.
- Fake spawn guards recorded **0 calls**; temp DB `models` rows **0**; refusal audit rows
  (`storage_admission.model_install_blocked`) **2**.
- Nothing was downloaded, no job was created, no model-storage file was written or deleted.

## Scope notes

- New source: `apps/local-runtime/src/storageRuntimeAdmission.js` (629 lines).
- `apps/local-runtime/src/app.js`: 14,737 lines before and after (same-line additive wiring),
  916,402 B, sha256 `d064b2e7934cc95faafa6fbdd45d9de604144d3bb5a2afcc6a7cf25539be75b5`.
- New tests: `apps/local-runtime/test/w869-storage-runtime-enforcement.test.js` (1,162 lines, 11 tests).
- Existing tests updated with deterministic trusted storage-admission fixtures only (no assertion
  weakened): `v65-models-marketplace`, `v65-models-live-e2e`, `v7-boundary-curated-knowledge`,
  `v7-boundary-sink-remaining`, `v7-boundary-independent-validation`.
- Not touched: `modelMarketplace.js`, `storageAdmissionApi.js`, `storageInventoryScanner.js`,
  `storageBudget.js`, `scripts/local/vanthor-storage-policy.json`, client/UI code, pins, R01.
- Residual: see §6 of the workstream doc (approximate estimate, no reservation, no post-completion
  re-scan/rollback, process-local concurrency accounting only, manual CLI/direct callers outside
  the runtime gate, boundary/egress approval may be consumed before a storage refusal).
