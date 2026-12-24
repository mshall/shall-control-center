# V10 R02 — W581-F3 independent validation of the content-aware credential value scan

> **Status:** `PASS_WITH_FINDINGS` — **W581-F3 FIXED for the declared vector** (evidence-level, targeted, keychain-free). **AI independent validation — NOT R02/C4 acceptance or qualification; NOT a release GO.** W581-F2 and W581-F4 remain OPEN (not re-audited here). 13/13 new independent tests pass; the worker's 58-test targeted set reproduced 58/58 at the subject commit.
> **Task:** `R02-W581-F3-INDEPENDENT-AUDIT` · **Worker:** `w637-r02-value-scan-audit`
> **Branch:** `swarm/v10-r02-w581-f3-audit` · **Worktree:** `.worktrees/worker-637-r02-value-scan-audit`
> **Subject (read-only):** `65605ea0f117ca5e619631c91647493d4f1695a3` — w636 "fix(v10-r02): W581-F3 content-aware restore credential value scan" (parent `1f11c96e919bea2f297370357728c2c03f7b4c18`).
> **Timeline:** parent tree `tree-5b69afa374319480` · task ID `R02-W581-F3-INDEPENDENT-AUDIT` · **As of:** 2026-12-23 22:57 +04 (Asia/Dubai) · Node v24.15.0 · macOS arm64.

## 0. What this is and is not

An independent, evidence-level re-check of the w636 content-aware credential value scan in the
isolated restore path. All work was local in the assigned worktree: no push, no PR, no merge, no
Actions trigger, no Kiorly access, no real credential/account/device/network/deploy/spend, no
Keychain/SecureStore test, no full `npm test`. Everything ran against temporary synthetic SQLite
DBs and synthetic archives. Token-shaped literals are assembled from fragments at runtime.

This audit does **not** claim R02/C4 acceptance, qualification, a DLP guarantee or a release GO.
`W581-F3` is reported **FIXED for its declared vector**; the new findings below are Low residual
heuristic gaps and one defense-in-depth observation, not a reopening of that vector.

## 1. Scope — three NEW files, zero edits to existing files

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r02-w581-f3-independent-validation.test.js` | **NEW** — 13 independent `node:test` cases (1,003 lines), sha256 `ca0246f25f092552360e4d823cd0641862f3111aa3aedaff5aa7bdf7042d67e5` |
| `docs/implementation/workstreams/v10-r02-w581-f3-independent-validation.md` | **NEW** — this audit record |
| `reports/evidence/v10-r02-w581-f3-independent-validation-2026-12-23.json` | **NEW** — machine-readable checks, findings, counts; sha256 `00a90a8ad59379a7332ec2b9365a8043855ad2a75bd349081836983dab117446` |

**Read-only, not edited:** `apps/local-runtime/src/isolatedRestoreService.js`,
`apps/local-runtime/src/v7RestoreWiring.js`, the existing w636 test
(`v10-r02-w581-f3-value-scan.test.js`), the updated w581 wiring-validation test, the w636 doc
(`v10-r02-w581-f3-value-scan.md`), any ledger/CP/README/R01 file, any existing evidence payload,
migrations, dependencies. No merge/rebase/push. `git status` at the start was clean at
`65605ea0`; after the audit it shows only the three new files in this section.

Subject source hashes at the audited commit:
`isolatedRestoreService.js` `a2e3fec3539deadee2e49334d62a5f5abd2658761144361af37b7f2121b62562`,
`v7RestoreWiring.js` `36fcad89df70c4bd0037597ba296f17717376f80b2fbe60a3c70ddf2db77bf49`.

## 2. Result in one page

| Fact | Independent result |
|---|---|
| Original W581-F3 vector (`workforce_settings.value_json` with an `api_key` secret) | **CLOSED** — archive scan reports `credentialScan.ok:false`; preview refuses `restore/credential-shaped-value` 409 with no `previewDigest`; direct restore throws `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`; no target DB is published; live source fingerprint unchanged |
| High-confidence shapes in ordinary text columns | **VERIFIED** — google / openai / pem / slack / npm / gitlab / bearer / github findings across `projects.description`, `projects.product_name`, `projects.name`, `workspaces.name`, `audit_events.action`, `audit_events.payload_json`, `workforce_settings.key` |
| JSON secret-like keys, variants, casing, nesting, arrays | **VERIFIED** — `apiKey`, `API_KEY`, `access_token`, `clientSecret`, `password_hash`, `secretValue`, `authTokens[0]`, `credentials[0].password`, `deep.access.apiKey`, one object-wrapped JSON-in-string layer |
| Negative controls not flagged | **VERIFIED** — placeholders, templates (`<…>`, `{{…}}`, `${…}`, `%…%`), `env:`/`keychain:`/`vault:`/`op:`/`ref:` pointers, masks, `example-`/`test-only` labels, URLs, SHA-256 hex, prose, `secretExposure`/`maxTokens`/`promptTokens`/`accessTokenExpiresAt`/`tokenType`/`secretName`, numeric token; restored verbatim with a zero-finding report |
| Redaction (no token echo) | **VERIFIED** — scan JSON, `verifyFullDatabaseBackup` result, preview message/extra, service error message/details, recovery report, receipts, sealed manifest all asserted to contain none of the synthetic token values; finding objects carry only `table/column/rowRef/path/kind/matchLength` |
| Preview refusal surface | **VERIFIED** — `V7RestoreWiringError` code `restore/credential-shaped-value`, HTTP 409, `blockers[]`, `credentialScan.findings` ≤ 12, **no `previewDigest`**, no target; guessed digest on apply → `restore/preview-required` 409 |
| Apply re-verifies | **VERIFIED** — a clean `previewDigest` issued before the archive bytes at the same path were swapped for a credential-bearing archive → apply refuses **409 credential-shaped-value**, no target |
| Scan ordering before target creation | **VERIFIED** — credential archive + pre-existing target gives `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`, **not** `ERR_RESTORE_TARGET_EXISTS`; the pre-existing sentinel target is untouched; a fresh parent directory gains no new entries |
| Post-migration in-transaction scan / rollback | **VERIFIED** — clean archive + migration that inserts `{api_key: <opaque>}` → `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED` from `applyRestoreHardening`; target removed; live source unchanged; clean retry restores and verifies |
| Bounded caps | **VERIFIED at exact boundary** — tables 1024/1025, columns/table 512/513, rows/table 200000/200001, field chars 1048576/1048577, total chars 64 MiB/64 MiB+1 row, JSON depth 32/33; at-limit completes, over-limit throws `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED` with `details.limit`; maxFindings 105 → stored 100, `findingCount` 105, `findingsTruncated:true` |
| Malformed JSON | **VERIFIED** — a token shape in malformed JSON is found by the raw shape scan (`path:null`); an unprefixed secret under `api_key` in malformed JSON is missed (documented residual); `\u`-escaped key names are decoded before matching |
| Sealed manifest re-check | **VERIFIED** — a re-sealed manifest with `credentialScan.scanned.textValues + 1` (audit chain recomputed and valid) → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` "credential value scan no longer matches"; a re-sealed manifest with `credentialScan` deleted → tampered "does not declare a completed zero-finding credential value scan" |
| Evidence fields | **VERIFIED** — `report.hardening.credentialScan.valueScan.ok:true`, `findingCount:0`, `scanned.textValues > 0`, heuristic says content-aware (not "not credential-scanned"); `runtimeManifest.restoredState.credentialScan.ok:true`; 2 receipts with epoch 2 carrying `valueScan`; `verifyRestoreAuditChain` and `verifyRestoreRuntimeManifest` both ok |
| Exclusion policy | **VERIFIED** — a token in a `sessions` row is skipped by the scan, emptied from the archive and the target (`sessions` count 0); documented allow-listed `task_leases.fencing_token` is skipped by the value scan |
| Findings | **7 OPEN Low** — W637-F1..F6 heuristic gaps/false-positive risk, W637-F7 defense-in-depth; see §4. None reopens the declared W581-F3 vector |

Gate references at the audited commit: archive scan and refusal before target preflight
(`isolatedRestoreService.js:3167-3172` vs preflight `:3189`, `mkdirSync` `:3228`);
post-migration scan inside `BEGIN IMMEDIATE` / rollback (`:1491-1495`, `:1564-1571`), target
cleanup (`:3799-3804`); wiring guard call sites `v7RestoreWiring.js:630` (preview) and `:753`
(apply); verifier re-scan `isolatedRestoreService.js:2656-2669`.

## 3. Independent test coverage (13/13 pass)

`apps/local-runtime/test/v10-r02-w581-f3-independent-validation.test.js` — fresh fixtures and
helpers, not imported from the w636 test.

| # | Test focus | Result |
|---:|---|---|
| 1 | Positive shapes in ordinary text columns + 10 JSON key variants; exact 18 findings (10 JSON secret-key + 8 shape), only redacted fields, no echo | PASS |
| 2 | Negative controls restore verbatim; zero findings in report/receipt/manifest; epoch-2 receipt; chain + manifest verify; live unchanged | PASS |
| 3 | Preview 409 / no previewDigest / no target; guessed digest cannot apply; direct `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`; no echo; clean retry + sealed evidence | PASS |
| 4 | Clean `previewDigest` cannot apply a credential archive swapped in at the same path | PASS |
| 5 | Archive scan before preflight: pre-existing target untouched; no parent entries added | PASS |
| 6 | Post-migration credential added by a `migrations` callback refused; target removed; clean retry succeeds | PASS |
| 7 | Caps at boundary: tables/columns/rows/field-chars/total-chars | PASS |
| 8 | JSON depth boundary 32/33; findings cap truncation honesty | PASS |
| 9 | Malformed JSON shape scan; object-wrapped JSON-in-string; escaped key names; W637-F3 scalar gap | PASS |
| 10 | **W637-F1..F4/F6 characterisation** (incl. F1 end-to-end restore of a token-shaped JSON key) + F5 false-positive risk | PASS (pins observed gaps) |
| 11 | Re-sealed manifest wrong scanned count and missing `credentialScan` both rejected | PASS |
| 12 | Excluded table emptied; allow-listed evidence column skipped | PASS |
| 13 | **W637-F7** characterisation: wiring treats a missing `credentialScan` as safe (injected service seam) | PASS (pins current behavior) |

## 4. Findings (open; no source or existing file was edited by this audit)

| ID | Severity | Where (subject commit) | Actual vs expected |
|---|---|---|---|
| **W637-F1** | **Low** | `apps/local-runtime/src/isolatedRestoreService.js:1345-1350` (object branch of `walkCredentialJsonValue`; keys only feed path + secret-key predicate), `:1336` (`scanCredentialShapes` only for string leaves), `:1310-1317` (`formatCredentialJsonPathKey` even redacts token-like keys) | **Actual:** a high-confidence token used as a **JSON object key** — `{"ghp_…":"placeholder-only"}` — yields `scan.ok:true`, `findingCount:0`; `verifyFullDatabaseBackup().credentialScan.ok:true`; `restoreFullDatabaseBackup` proceeds and the token is present in the restored target DB. **Expected:** the doc claims high-confidence token shapes in every non-excluded text value should be refused. Fix idea: also run `scanCredentialShapes` over object keys (or the raw JSON text). |
| **W637-F2** | **Low** | `isolatedRestoreService.js:1304` (JSON.parse is last-key-wins) with `:1444-1445` (parsed values skip the raw shape scan) | **Actual:** `{"api_key":"<opaque>","api_key":"changeme"}` → `ok:true`; reversed order is flagged. **Expected:** no credential field value should survive because JSON.parse hid it. Fix idea: duplicate-key-aware parse or raw shape scan of the full JSON text. |
| **W637-F3** | **Low** | `isolatedRestoreService.js:1301-1302` (`tryParseJsonContainer` requires a leading `{` or `[`) | **Actual:** `JSON.stringify('{"password":"<opaque>"}')` and double-encoded JSON object → `ok:true`; **one object-wrapped JSON-in-string layer IS flagged** (`$.wrapper.credentials.password`). **Expected:** nested JSON-in-string recursion when a JSON string scalar itself encodes a container. |
| **W637-F4** | **Low** | `isolatedRestoreService.js:1241` (`last === 'tokens'` requires a qualifier prefix) | **Actual:** `{"tokens":["<opaque>"]}` and `{"tokens":{"access":"<opaque>"}}` → `ok:true`; `accessTokens` is flagged. **Expected:** documented word-position exclusion (w636 doc §3.3) — natural OAuth-style key remains a heuristic gap. |
| **W637-F5** | **Low** | `isolatedRestoreService.js:1211` (`CREDENTIAL_JSON_SECRET_NOUNS` includes `authorization`, `cookie`, `cookies`) | **Actual:** `{"authorization":"required"}` and `{"cookies":"sameSite=lax"}` → `ok:false` (json-secret-key-value); restore would be refused. **Expected:** benign configuration metadata should not stop a restore. Fail-closed denial only, not a leak; no occurrence found in shipped migration defaults (grep). |
| **W637-F6** | **Low** | `isolatedRestoreService.js:1233-1247` (`isCredentialJsonSecretKey`; the last part must be a secret noun) | **Actual:** `apiKey2`, `api_key_v2`, `password1` → `ok:true`; `api_key` is flagged. **Expected:** common suffixed/versioned credential key names should be flagged; word-position heuristic limitation. |
| **W637-F7** | **Low (defense-in-depth)** | `apps/local-runtime/src/v7RestoreWiring.js:214-216` (`if (scan === null || scan.ok === true) return;`) | **Actual:** via the coordinator `service` seam, stripping `credentialScan` from `verifyFullDatabaseBackup`'s result → preview `ok:true` and a `previewDigest` is issued for a credential-bearing archive. **Expected:** fail closed unless `scan.ok === true`. **Not reachable with the shipped service** (always returns the scan); service-contract change / defense-in-depth. |

No other defect was found in the verified gates. The original W581-F3 residual is closed; F1 is the
only finding that survives a full archive→restore path, and it requires a credential stored as a JSON
object key (unusual placement).

## 5. Residual limits (confirmed from the w636 doc; not defects by themselves)

- Heuristic content gate, **not DLP/entropy**: unprefixed low-entropy secrets in secret-free key
  names, base64/compressed/encrypted/hex-without-prefix payloads, BLOB values and profile files are
  not scanned.
- Malformed JSON is shape-scanned only (an unprefixed secret under a secret-like key is missed).
- Placeholder/test-label exemptions are heuristic (a deliberately mislabelled unprefixed secret can
  escape); high-confidence token shapes are separately scanned.
- `HARDENING_SCRUB_COLUMNS`, `HARDENING_NON_CREDENTIAL_SECRET_LIKE_COLUMNS` and
  `EXCLUDED_TABLE_ROWS` are skipped by the value scan (documented policy; excluded rows are emptied
  at archive time — target `sessions` count 0 in TEST 12; allow-listed `task_leases.fencing_token`
  skipped).
- Fixed caps fail closed on legitimate large inputs; historical pre-change reports without
  `restoredState.credentialScan` are refused fail-closed; reject is the only response (no scrub mode).
- New in this audit: W637-F1..F7 above.

## 6. Verification (targeted, keychain-free only)

```bash
# new independent file — 13 tests, 13 pass, 0 fail, 0 skipped
node --test apps/local-runtime/test/v10-r02-w581-f3-independent-validation.test.js

# worker's 16-file targeted list reproduced at base 65605ea0 — 58 pass, 0 fail, 0 skipped
# (three opt-in files run with their own env flags; evidence redirected to /tmp so no tracked payload changed)
node --test apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-value-scan.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js \
  apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js \
  apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js \
  apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js \
  apps/local-runtime/test/v10-r02-account-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-account-security-model.test.js \
  apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js
# plus, with env flags and evidence redirected to /tmp:
SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 ... node --test apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 ...      node --test apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js
SHALL_V10_R02_BACKUP_DRILL=1 ...               node --test apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js
```

| Measurement | Result |
|---|---|
| New independent file | **13 tests · 13 pass · 0 fail · 0 skipped** |
| Worker's 58-test targeted set (16 files) | **58 pass · 0 fail · 0 skipped** (reproduced) |
| Total run | **71 pass · 0 fail · 0 skipped** |
| Formatting | `git diff --check` clean |
| Full `npm test` / Keychain / SecureStore | **not run** |

Note: the opt-in restore-drill evidence env var is joined with the test cwd, so it wrote an
untracked `tmp/w637-restore-drill-real-receipts.json` in the worktree; that file was removed after
verification and no tracked evidence payload changed (`git status` showed only the new test file
before this doc was added).

## 7. Handoff

- **W581-F3: FIXED** for the declared vector (independent, evidence-level, targeted only).
- **Verdict: PASS_WITH_FINDINGS** — W637-F1..F7 (all Low) recorded above; none reopens W581-F3's
  declared vector. Next owner may choose to harden F1 (scan token-shaped JSON keys), F2, F3 and F7,
  and to re-word F4/F6 as documented heuristic limits.
- **W581-F2 and W581-F4 remain OPEN**; this audit did not touch them.
- **No GO.** No R02/C4 acceptance or qualification is claimed. No merge/push.

## Addendum — w639 (R02-W581-F3-FIXES): W637-F1..F7 are fixed

> **Added:** 2026-12-23 23:05 +04 (Asia/Dubai) by `w639-r02-value-scan-fixes` · branch `swarm/v10-r02-w581-f3-fixes` · base `1e03d73beaab8fc4d1e7db1a1f3771caf7be88c1` · worktree `.worktrees/worker-639-r02-value-scan-fixes`. **The historical validation findings in §4 above are retained as written and are not rewritten.** This addendum records their resolution; full detail is in `docs/implementation/workstreams/v10-r02-w581-f3-fixes.md`.

All seven Low findings from §4 were fixed locally (no push/PR/merge/remote call; no ledger/CP/README/R01 or existing evidence payload edited):

| Finding | Resolution (targeted, keychain-free evidence) |
|---|---|
| **W637-F1** | JSON object keys are now shape-scanned; a token-shaped key (including escaped/prefixed keys) yields a finding at the fixed `[<redacted-key>]` path and is never echoed. The exact `{"ghp_…":"placeholder-only"}` input now gives `credentialScan.ok:false`, preview `restore/credential-shaped-value` 409 with no `previewDigest`, direct `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`, no target. |
| **W637-F2** | A duplicate-preserving bounded JSON parser walks every duplicate key occurrence regardless of order (incl. escaped key aliases, nested objects and JSON-in-string duplicates), so the shadowed credential is found; placeholder-only duplicates stay clean. |
| **W637-F3** | JSON string scalars and double/triple-encoded JSON objects are recursed; each encoded layer consumes one `maxJsonDepth` unit, and excessive encoded/raw nesting fails closed with `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED` (`limit: maxJsonDepth`). |
| **W637-F4** | Bare `tokens` array/object is a strong secret-like container; qualified plurals and `maxTokens`/`promptTokens`/`tokenPolicy`/counter/metadata handling remain as documented (counters/policy clean). |
| **W637-F5** | `authorization`/`cookie`/`cookies` are contextual: `{"authorization":"required"}` and `{"cookies":"sameSite=lax"}` now stay clean, while credential values/shapes (Bearer/Basic scheme, opaque value, session cookie pair, token shape) under those keys still fail closed. |
| **W637-F6** | Trailing numeric/version suffixes and qualified plurals are normalised: `apiKey2`, `api_key_v2`, `password1`, `clientSecret2`, `token2`, `apiKeys`, `tokens_v2`, `password_hash_v2`, `accessKey_1`, `refreshToken2` etc. now match. |
| **W637-F7** | `assertCredentialScanSafe` accepts only an object scan with `ok === true`; missing, non-object, `ok:false` or truthy non-boolean `ok` scans fail closed in both preview and apply via the coordinator service seam (409 `restore/credential-shaped-value`, no `previewDigest`, no target). Not reachable with the shipped service. |

**Test pins updated in place (this audit file is history; its test file follows the fixed behavior):** tests 9, 10 (now split into four W639 tests) and 13 now assert the fixed fail-closed behaviour with added duplicate/scalar/suffix/contextual/seam regression cases; the file is **16 tests, 16 pass**. New `apps/local-runtime/test/v10-r02-w581-f3-fixes.test.js` adds **5 pass** scanner-regression tests.

**w639 verification:** 15-file default targeted set **76 pass · 0 fail · 0 skipped**; 3-file opt-in restore validation set with evidence redirected to `/tmp` **3 pass · 0 fail · 0 skipped**; total **18 files, 79 pass**. Existing w636 tests pass unchanged; caps unchanged. **W581-F2 and W581-F4 remain OPEN**; no R02/C4 acceptance, qualification, DLP guarantee or release GO is claimed.
