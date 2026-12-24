# V10 R02 — W581-F3 content-aware credential value scan for isolated restore

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — closes the
> W581-F3 Low residual ("credential scan is column-name based; a token-shaped string in
> `workforce_settings.value_json` survives"). **Not merged, not a release qualification.**
> No full `npm test`, no Keychain/SecureStore/credentials test, no real account/device/network/
> deployment/spend was used.

**Task:** `R02-W581-F3-VALUE-SCAN` · **Worker:** `w636-r02-value-scan`
**Branch:** `swarm/v10-r02-w581-f3-value-scan` · **Base:** `1f11c96e919bea2f297370357728c2c03f7b4c18` (main)
**Worktree:** `.worktrees/worker-636-r02-value-scan` · **As of:** 2026-12-23 (Asia/Dubai)

## 1. Result in one page

The isolated restore path no longer relies on column names alone. A deterministic content-aware scan
now reads **every non-excluded text column** (via `PRAGMA table_info` + a bounded `SELECT`) and looks
for credential-shaped values before an archive can be restored:

- **High-confidence shape layer** — GitHub (`ghp_/gho_/ghs_/ghu_/ghr_/github_pat_`), OpenAI
  (`sk-`, `sk-proj-`, ...), Anthropic (`sk-ant-`), Stripe live (`sk_live_`/`rk_live_`/`whsec_`),
  Slack (`xox?-`), GitLab (`glpat-`), npm, Google (`AIza...`), SendGrid, PEM private-key blocks,
  `Bearer <token>` and AWS `AKIA/ASIA...` access-key ids **with nearby secret context**.
- **JSON key-aware layer** — every JSON document is walked recursively (nested JSON-in-string too);
  a non-placeholder string value under a secret-like key (`token`, `password`, `secret`,
  `credential`, `apiKey`, `accessToken`, `clientSecret`, `accessKey`, ...) is a finding. A
  secret-like container (for example `credentials: { password: ... }`) propagates to its string
  leaves. `secretExposure: "prohibited"`, `maxTokens: 1200`, `tokenType`, `secretName`,
  `accessTokenExpiresAt` and similar metadata/counter/policy keys are not treated as secrets.
- **Decision: fail closed (reject).** Matched values are never echoed. Findings contain only
  `table`, `column`, `rowRef` (SQLite rowid), JSON `path`/key name, `kind` and `matchLength`.
  Restore is refused with **`ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`**; preview refuses with
  **`restore/credential-shaped-value` (HTTP 409)** and **no `previewDigest`**. No target directory
  or target DB is published when a finding exists.
- **Three gates in the real path:** (1) `verifyFullDatabaseBackup` scans the authenticated archived
  DB read-only and returns `credentialScan`; (2) `restoreFullDatabaseBackup` refuses on the archived
  scan before creating the target; (3) `applyRestoreHardening` scans the post-migration target
  inside the `BEGIN IMMEDIATE` transaction before committing (findings roll back; target removed).
  A clean archive that later gains a migration-added credential is therefore still refused.
- **Evidence is honest:** `report.hardening.credentialScan` now carries `valueScan` (ok, complete,
  scanned counts, fixed limits, findingCount, findings, `findingsTruncated`, heuristic). The epoch-2
  receipt carries the same zero-finding summary. The sealed runtime manifest has
  `restoredState.credentialScan`, and `verifyRestoreRuntimeManifest` requires it to declare a
  completed zero-finding scan and compares its `scanned` counts with a fresh scan of the target DB.
  The credentialScan heuristic now says it is a **column-name scan plus a content-aware value scan**
  (it no longer says JSON values are not scanned).
- **Bounded:** fixed caps on tables, columns/table, rows/table, field length, total characters,
  JSON depth and reported findings. Any overflow throws
  **`ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED`** — a partial scan is never reported safe.

| Fact | Result |
|---|---|
| Primary source | `apps/local-runtime/src/isolatedRestoreService.js` |
| Preview honesty wiring | `apps/local-runtime/src/v7RestoreWiring.js` (minimal, additive: 409 refusal + safe message map) |
| New error codes | `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`, `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED`, `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_FAILED`; wiring `restore/credential-shaped-value` |
| New test file | `v10-r02-w581-f3-value-scan.test.js` · **4 tests · 4 pass · 0 fail** |
| Updated pin test | `v10-r02-isolated-restore-hardening-wiring-validation.test.js` TEST 6 now pins fixed behaviour (was: secret survives) |
| New scan report field | `report.hardening.credentialScan.valueScan.ok / findingCount / scanned / limits / findings / heuristic` |
| New manifest field | `report.runtimeManifest.restoredState.credentialScan` (required, re-checked by verifier) |
| Secret value in report/receipt/manifest/log/error | **none** — only table/column/path/key name/kind/length |
| Decision | **reject + fail closed** (no deterministic scrub/removal, no silent retention) |
| Tracked-tree secret scan | `node scripts/secret-scan.mjs` → **passed: 2296 tracked text files, 0 findings** (synthetic token-shaped test literals are concatenated at runtime) |

## 2. Scope — files

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | content-aware scanner (`scanRestoreCredentialValues`), shape matchers, JSON secret-key/placeholder predicates, fixed limits; archived-DB scan in `verifyFullDatabaseBackup`; pre-target refusal in `restoreFullDatabaseBackup`; post-migration gate + post-hardening evidence rescan in `applyRestoreHardening`; new error codes; report/receipt/sealed-manifest `credentialScan`; updated `credentialScan.heuristic`; `verifyRestoreRuntimeManifest` re-checks the sealed scan |
| `apps/local-runtime/src/v7RestoreWiring.js` | `assertCredentialScanSafe`: preview/apply refuse a credential-bearing archive with code `restore/credential-shaped-value`, status 409, a redacted `blockers` item and a sanitized `credentialScan` summary; **no previewDigest is issued**; safe service-message mappings for the new service codes |
| `apps/local-runtime/test/v10-r02-w581-f3-value-scan.test.js` | **NEW** — 4 targeted tests: scanner positives/negatives + no-echo, placeholders/normal values restore unchanged, ordinary-text token preview/restore fail closed + clean retry + report/receipt/manifest evidence, scan-limit fail-closed |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js` | TEST 6 updated from the old W581-F3 "survives" pin to fixed behaviour: preview/restore refuse the JSON credential, no target DB, no echo; after removing the probe the 19-table hardening and verbatim non-policy `preview_sessions` row are re-verified; `backupCoordinatorFixture` now uses `mkdirSync(..., {recursive:true})` for a second backup; `captureThrow` returns `extra`/`details` (additive) |
| this document | **NEW** handoff |

**Not touched:** `app.js`, `v3-client`/`v3client` UI, Help, ledger rows, CP/R01, R01 source/evidence
manifests, migrations, dependencies. No existing historical evidence payload was edited. Existing
W581-F3 ledger/document rows are left for the lead to reconcile after merge.

## 3. Scan contract

### 3.1 Columns and rows in scope

- Every `sqlite_master` table (`type='table'`, excluding `sqlite_%`), except the existing
  `EXCLUDED_TABLE_ROWS` (identity/session/account tables, which are emptied before restore).
- Every column of those tables **except** columns already covered by the existing hardening policy:
  `HARDENING_SCRUB_COLUMNS` (physically scrubbed to NULL) and
  `HARDENING_NON_CREDENTIAL_SECRET_LIKE_COLUMNS` (explicitly allow-listed evidence/provenance
  columns such as `task_leases.fencing_token`). This avoids false positives on values the policy
  already removes or deliberately keeps.
- Only SQLite **text** values (`typeof === 'string'`, non-empty) are inspected; BLOBs/numbers are not.
- Rows are read with `SELECT rowid, ... FROM table ORDER BY rowid LIMIT maxRowsPerTable + 1`; the
  overflow row triggers the limit error. `rowRef` in findings is that SQLite rowid (not a secret).

### 3.2 Placeholders that are NOT findings

Under a secret-like JSON key a string is treated as a placeholder when it is empty, a known
placeholder word (`null`, `none`, `redacted`, `placeholder`, `example`, `sample`, `dummy`, `fake`,
`test`, `test-only`, `synthetic`, `changeme`, `todo`, ...), a template (`<token>`, `${TOKEN}`,
`{{token}}`, `%TOKEN%`, `[redacted]`), a mask of only `* x X 0 ? . _ -`, a pointer
(`env:NAME`, `keychain:...`, `vault:...`, `op://...`, `ref:...`), or a value explicitly labelled
example/test/sample/placeholder/redacted (prefix/suffix). High-confidence token matches are also
skipped when the token clearly contains `placeholder|example|sample|dummy|fake|redacted` or starts
`your-`/`my-`. Normal prose, URLs, SHA-256 hex digests and policy/counter keys are not findings.

### 3.3 JSON key predicate

Word-position aware: a secret noun must be the final word of the key (`token`, `secret`, `password`,
`passphrase`, `credential`, `apiKey`, `accessKey`, `privateKey`, `clientSecret`, `refreshToken`,
`accessToken`, `sessionKey`, ...), or a qualified `key` (`apiKey`, `accessKey`, `privateKey`), or a
secret noun followed by a value/hash/pem suffix (`secretValue`, `password_hash`). Plural `tokens`
only counts when qualified (`authTokens`, `accessTokens`) — never `maxTokens`/`promptTokens`.

### 3.4 Bounds (`RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS`)

| Limit | Value |
|---|---|
| `maxTables` | 1024 |
| `maxColumnsPerTable` | 512 |
| `maxRowsPerTable` | 200000 |
| `maxFieldChars` | 1048576 (1 MiB per text value) |
| `maxTotalChars` | 67108864 (64 MiB of scanned text) |
| `maxFindings` | 100 stored findings (count continues; `findingCount`/`findingsTruncated` stay honest) |
| `maxJsonDepth` | 32 nested JSON containers |

Overflow → `IsolatedRestoreError` code `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED` with
limit/table/column context and **no value**; restore aborts before any target is published. A
read/statement failure → `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_FAILED`.

## 4. Gate sequence (fail closed)

1. **`verifyFullDatabaseBackup`** → `verifyArchiveInternal` → `inspectArchiveDatabase` opens the
   decrypted archived DB read-only, and (after the existing schema/summary/exclusion checks) calls
   `scanRestoreCredentialValues(db)`. The returned public `credentialScan` has `ok:false` when a
   finding exists. `ok:true` on the archive still means authenticity/integrity verified; callers
   must treat `credentialScan.ok:false` as unsafe.
2. **`restoreFullDatabaseBackup`** refuses `internal.credentialScan.ok !== true` with
   `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED` **before** `preflightIsolatedRestoreTarget` / target
   creation. The error message names only table/column/JSON path/kind; `details.credentialScan`
   carries the structured redacted findings.
3. **`applyRestoreHardening`** runs `scanRestoreCredentialColumns(db)` then
   `scanRestoreCredentialValues(db)` inside `BEGIN IMMEDIATE` after migrations/exclusions and
   before any hardening rule. A finding throws the same typed error; the existing catch rolls the
   transaction back, and `restoreFullDatabaseBackup`'s catch removes the created target directory.
   If rules changed rows, a post-hardening scan records the final counts used by the report;
   `verifyRestoreRuntimeManifest` later re-scans and compares.
4. **`v7RestoreWiring.preview`/`apply`** call `assertCredentialScanSafe(verified)` right after
   archive verification/preflight (and before issuing the preview digest). A non-safe scan throws
   `V7RestoreWiringError('restore/credential-shaped-value', 409)` with a `blockers` entry and a
   sanitized finding summary (table/column/rowRef/path/kind, max 12) — never the value. No
   preview record/digest exists for a refused preview, so apply cannot proceed.
5. **Post-restore verification** — `verifyRestoreRuntimeManifest` now requires
   `restoredState.credentialScan` with the scan schema, `ok:true`, `complete:true`,
   `findingCount:0`, a string heuristic and `scanned` equal to a fresh scan of the actual target
   DB. Missing/tampered/mismatching scan evidence throws `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`.

## 5. Evidence fields

| Location | Fields |
|---|---|
| `report.hardening.credentialScan` | existing column arrays + `heuristic` (now says column-name **plus content-aware value scan**) + `valueScan { schema, ok, complete, scanned{tables,columns,rows,textValues,jsonDocuments,chars}, limits, findingCount, findings[], findingsTruncated, heuristic }` |
| `report.hardening.totals` | `credentialValuesScanned`, `credentialValuesFound` (0 on success) |
| epoch-2 receipt `hardening.credentialScan` | heuristic, scrubbedColumns, allowedNonCredentialColumns, `valueScan` summary (ok/complete/scanned/limits/findingCount/findingsTruncated/heuristic) |
| sealed manifest `restoredState.credentialScan` | schema, ok, complete, findingCount, scanned, limits, heuristic (sealed by the existing manifest SHA-256; re-derived by verifier) |
| failure `error.details.credentialScan` | valueScan object with redacted findings; `error.message` lists up to 5 locations + count and never a value |
| preview/apply refusal | `error.code = restore/credential-shaped-value`, `status = 409`, body `blockers[]` + `credentialScan{ schema, ok:false, complete, findingCount, findings[<=12], findingsTruncated, heuristic }` |

## 6. Verification (targeted, keychain-free only)

Commands used (from the worktree; never the full suite):

```bash
node --test apps/local-runtime/test/v10-r02-w581-f3-value-scan.test.js
node --test apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-value-scan.test.js
# plus the restore/manifest/rehearsal/wiring files listed in the final report
git diff --check
```

| Targeted file (default env) | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| `v10-r02-w581-f3-value-scan.test.js` (NEW) | 4 | 4 | 0 | 0 |
| `v10-r02-isolated-restore-hardening.test.js` (w574) | 4 | 4 | 0 | 0 |
| `v10-r02-isolated-restore-hardening-wiring-validation.test.js` (w581; TEST 6 fixed) | 6 | 6 | 0 | 0 |
| `v10-r02-restore-durable-jobs-hardening.test.js` (w582) | 3 | 3 | 0 | 0 |
| `v10-r02-isolated-restore.test.js` | 4 | 4 | 0 | 0 |
| `v10-r02-isolated-restore-wiring.test.js` | 8 | 8 | 0 | 0 |
| `v10-r02-runtime-manifest-proof.test.js` | 1 | 1 | 0 | 0 |
| `v10-r02-restore-evidence-contract.test.js` | 1 | 1 | 0 | 0 |
| `v10-r02-authoritative-restore-verifier.test.js` | 1 | 1 | 0 | 0 |
| `v10-r02-account-manifest-proof.test.js` | 9 | 9 | 0 | 0 |
| `v10-r02-account-security-model.test.js` | 5 | 5 | 0 | 0 |
| `v10-r02-disposable-restore-rehearsal.test.js` | 5 | 5 | 0 | 0 |
| `v10-r02-isolated-restore-ui.test.js` | 4 | 4 | 0 | 0 |
| `v10-r02-runtime-manifest-validation.test.js` (opt-in env enabled; evidence redirected to `/tmp`) | 1 | 1 | 0 | 0 |
| `v10-r02-restore-drill-real-receipts.test.js` (opt-in env enabled; evidence redirected to `/tmp`) | 1 | 1 | 0 | 0 |
| `v10-r02-backup-restore-runtime.test.js` (opt-in env enabled; evidence redirected to `/tmp`) | 1 | 1 | 0 | 0 |
| **Total distinct targeted files** | **58** | **58** | **0** | **0** |

The default (non-opt-in) run of the same files was **55 pass / 0 fail / 3 skipped** (the three
opt-in tests are skipped until their env flag is set); the three opt-in files were then run
individually with their flags set and redirected evidence paths so no tracked evidence payload was
modified: **58 pass / 0 fail / 0 skipped**.

Existing tests changed (documented above): TEST 6 of the W581 validation file (fixed-behaviour pin),
its `backupCoordinatorFixture` recursive mkdir and `captureThrow` `extra`/`details` return fields.
No existing test was weakened or skipped to pass. `v10-r02-restore-evidence-contract.test.js` keeps
its exact step-count assertion: the content scan is described in the existing `verify_archive` step
detail rather than adding a step.

## 7. Residual limits (honest)

- This is a heuristic content gate, not a DLP/entropy classifier. It cannot prove absence of a
  credential. Unprefixed low-entropy secrets in non-secret-named JSON keys, secrets hidden in
  base64/compressed/encrypted/hex-without-prefix payloads, credential material inside BLOBs, and
  credential-like values only in malformed JSON (shape scan still applies to its raw text) can
  escape. It targets the documented W581-F3 vector plus common high-confidence shapes and
  secret-like JSON keys.
- Only the restored SQLite DB is content-scanned. Profile files are still governed by the
  existing path denylist/exclusion policy; they are not JSON-key scanned. The default profile
  roots do not include credential stores.
- Columns already scrubbed to NULL or explicitly allow-listed as non-credential by the existing
  hardening policy are skipped from the value scan (documented policy choice; no silent
  credential retention by those rules — scrubbed columns are NULLed; allow-listed columns are
  evidence/provenance such as `task_leases.fencing_token`).
- Placeholder/test-label exemptions are heuristic. An operator could deliberately label a real
  secret as `example...`/`placeholder...` and it would not be flagged; actual high-confidence
  token shapes are still scanned except when the token text itself is an obvious synthetic label.
- Reject is the chosen response; there is no deterministic scrub/removal mode. A refused archive
  remains encrypted on disk and the source/live DB is untouched; the operator must remove the
  credential value and create a new backup before retry.
- Scan limits are fixed and fail closed. A legitimate DB larger than the limits will be refused
  until the limits/report are changed deliberately; this is documented rather than silently
  truncated.
- The sealed runtime manifest's `credentialScan` adds a required field to the same manifest
  schema/version. Restore targets produced by this build verify; historical pre-change reports
  without the field are refused by the verifier (fail closed), not migrated.
- No real restore/qualification, no live dataDir, no Keychain/SecureStore, no network/deploy/
  spend, no merge/push. The W581-F3 ledger row, CP and R01 refresh are owned by the lead after
  merge.
