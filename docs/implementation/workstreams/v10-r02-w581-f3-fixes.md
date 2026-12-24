# V10 R02 — W581-F3 fixes for W637-F1..F7 (content-aware value scan hardening)

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — closes **all seven Low findings** W637-F1..F7 recorded by the independent w637 validation. **Local only; not merged, not pushed, not a release qualification or GO.** No Keychain/SecureStore/credentials test, no real secret/account/device/network/deployment/spend, no full `npm test`.
> **Task:** `R02-W581-F3-FIXES` · **Worker:** `w639-r02-value-scan-fixes`
> **Branch:** `swarm/v10-r02-w581-f3-fixes` · **Base:** `1e03d73beaab8fc4d1e7db1a1f3771caf7be88c1` (includes w636 value scan + w637 independent audit)
> **Worktree:** `.worktrees/worker-639-r02-value-scan-fixes` · **As of:** 2026-12-23 23:05 +04 (Asia/Dubai) · Node v24.15.0 · macOS arm64.
> **Historical record:** `docs/implementation/workstreams/v10-r02-w581-f3-independent-validation.md` §4 is unchanged as written; a w639 addendum at its end records that F1–F7 are fixed here. W581-F2 and W581-F4 remain OPEN and are not addressed.

## 1. Result in one page

The w637 audit found seven Low residual gaps/false-positive risks in the content-aware
credential value scan (six heuristic gaps in `isolatedRestoreService.js` plus one
defense-in-depth wiring seam). w639 fixes all seven while preserving the accepted w636 scan
contract and every fixed cap:

| Finding | Fix (same input that was observed by w637 now fails closed) | Regression evidence |
|---|---|---|
| **W637-F1** — token-shaped JSON object key bypassed the scan | `walkCredentialJsonValue` runs `scanCredentialShapes` over every decoded object key too. A shape key is a finding (`github-token`, etc.) at a fixed `[<redacted-key>]` path segment; the key itself is never written to the finding, path, message or serialized scan. Escaped keys are decoded first. | w637 test 10a (`W639-F1 fixed`, end-to-end archive → verify `ok:false` → preview 409 no `previewDigest` → direct restore `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`, no target, live source unchanged, no echo); new fixes test 1 (nested/array/escaped/prefixed key shapes) |
| **W637-F2** — duplicate JSON keys were last-key-wins, hiding the earlier value | Replaced `JSON.parse`-only container handling with a bounded, duplicate-preserving JSON parser (`parseCredentialJsonDocument` → `CredentialJsonObject` entries). Every duplicate entry is walked, in stable sorted-key order, so both orders flag; escaped key aliases decode to the same key; JSON-in-string duplicates are preserved by recursion; duplicate object values and shadowed token shapes are walked too. Placeholder-only duplicates stay clean (no credential material). | w637 test 10b; new fixes test 2 (both orders, shadowed shape, nested object value, nested JSON-in-string, escaped alias, placeholder-only clean, ordinary path regression) |
| **W637-F3** — top-level JSON string scalar / double-encoded object not recursed | `tryParseJsonContainer` now accepts JSON string scalars (`"..."`) and returns the decoded string; the walker recurses through each encoded string layer (and arrays/objects inside), consuming one `maxJsonDepth` unit per layer. Excessive encoded or raw nesting fails closed with `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED` (`details.limit: maxJsonDepth`); an engine `RangeError` on deeply nested JSON is treated as depth overflow, not harmless malformed JSON. | w637 test 9 (single, double, nested-scalar; boundary 32 allowed / 33 refused via encoded+object layers); new fixes test 3 (triple, array/nested-object scalar; primitives clean; exact boundary; raw cap preserved) |
| **W637-F4** — bare `tokens` array/object was not flagged while `accessTokens` was | `classifyCredentialJsonSecretKey` treats a bare `tokens` array/object as a strong secret-like container, and qualified plurals (`accessTokens`, `authTokens`) as before. Qualified `keys`/`key` plural variants are matched; `maxTokens`, `promptTokens`, `tokenCount`, `tokenType`, `tokenPolicy` and other counter/policy/metadata keys stay clean. | w637 test 10c; new fixes test 4 (`tokens` array/object, `accessTokens`, `auth_tokens`, counters and `tokenPolicy` clean) |
| **W637-F5** — `authorization`/`cookies` nouns false-flagged benign policy values | `authorization`/`cookie`/`cookies` moved from the unconditional noun set to a **contextual** key class (`CREDENTIAL_JSON_CONTEXTUAL_SECRET_NOUNS`). Contextual values are flagged only when credential-looking: high-confidence shape, auth scheme + value (`Bearer ...`, `Basic ...`), a cookie/session `name=value` pair (sensitive name or multiple pairs), or a long opaque token. Benign `{"authorization":"required"}`, `{"cookies":"sameSite=lax"}` and nested policy metadata stay clean; credential values/shapes under these keys still fail closed. | w637 test 10d; new fixes test 5 (benign enum/policy matrix incl. nested metadata, and Bearer/Basic/opaque/session-cookie/shape/nested-token positives, no echo) |
| **W637-F6** — suffixed keys `apiKey2`, `api_key_v2`, `password1` etc missed | Key parts are normalised before the predicate: trailing pure-digit or `v/ver/version/rev`+digit suffixes are stripped per part and version-only trailing parts are dropped, then the existing word-position predicate applies (`apiKey2`, `api_key_v2`, `password1`, `clientSecret2`, `token2`, `client_secret_v10`, `password_hash_v2`, `accessKey_1`, `refreshToken2`, `API_KEY_V2`, `apiKeys`, `apiKeys2`, `tokens_v2` all match; case handling from existing camel/snake lowering). | w637 test 10c; new fixes test 4 (full variant matrix + counter/policy negatives) |
| **W637-F7** — wiring guard treated missing `credentialScan` as safe | `assertCredentialScanSafe` returns only when `scan !== null && scan.ok === true`. Missing, non-object, `ok:false`, and truthy-non-boolean `ok` scans all throw `restore/credential-shaped-value` 409 with a blocker and a safe `credentialScan` summary (`ok:false`), before any digest/apply work. The same guard is called by both `preview` and `apply`. Not reachable with the shipped service; closes the coordinator service seam. | w637 test 13 (`W639-F7 fixed`): loops missing/non-object/not-ok/truthy-non-boolean for preview; then a seam returns clean scan on the preview call (digest issued) and each invalid scan on the apply call → apply refuses 409 before any restore, no target. |

No secret value is ever echoed: findings keep only `table/column/rowRef/path/kind/matchLength`
(plus the fixed redacted key segment). Truncation remains honest (`maxFindings` unchanged).
The heuristic description in the scan result and report/receipt/manifest was updated to
describe duplicate-key, key-name and scalar/encoded handling; existing tests that match
`content-aware value scan` still pass.

## 2. Files owned/changed

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | JSON key shape scan + fixed redacted key path (F1); duplicate-preserving bounded JSON parser and walker (F2); JSON string-scalar recursion + depth fail-closed (F3); bare `tokens`/qualified plural key predicate (F4/F6); contextual `authorization`/`cookie(s)` predicate (F5); suffix normalisation (F6); updated comments/heuristic text. Caps unchanged. |
| `apps/local-runtime/src/v7RestoreWiring.js` | `assertCredentialScanSafe` fails closed unless the scan is an object with `ok === true` (F7); safe messages/summary for missing/incomplete scan; preview and apply already share the guard. |
| `apps/local-runtime/test/v10-r02-w581-f3-independent-validation.test.js` | Updated in place: old F1–F6 gap-characterisation test 10 and F7 characterisation test 13 now assert the fixed fail-closed behaviour; test 9 now asserts scalar/double-encoded recursion; added duplicate-key/nested/matrix regression cases. 13 → 16 tests, all pass. Historical findings remain in the independent-validation doc §4 (not rewritten). |
| `apps/local-runtime/test/v10-r02-w581-f3-fixes.test.js` | **NEW** — 5 focused scanner-regression tests (F1 key shapes/redaction, F2 duplicates, F3 encoded recursion/depth, F4/F6 predicate matrix, F5 contextual matrix). |
| `docs/implementation/workstreams/v10-r02-w581-f3-independent-validation.md` | Appended a **w639 addendum** only (F1–F7 fixed; historical findings preserved). |
| `docs/implementation/workstreams/v10-r02-w581-f3-fixes.md` | **NEW** — this record. |
| `reports/evidence/v10-r02-w581-f3-fixes-2026-12-23.json` | **NEW** — optional machine-readable local evidence summary (new file, no existing payload edited). |

**Not touched:** ledger/CP/README/R01, any existing evidence payload, w636 workstream doc, any
other source file, migrations, dependencies, Help, UI. No merge/rebase/push/PR; no remote
GitHub/Kiorly call; no direct main.

## 3. Accepted behavior and caps preserved

- Every existing negative control (placeholders/templates/env refs, URLs, SHA-256 hex, prose,
  `secretExposure`, `maxTokens`, `promptTokens`, `tokenCount`, `tokenType`, `accessTokenExpiresAt`,
  `secretName`) still restores verbatim with a zero-finding scan; existing w636 tests pass unchanged.
- Clean restore still produces `valueScan.ok:true`, `findingCount:0`, sealed manifest/receipts,
  and `verifyRestoreAuditChain`/`verifyRestoreRuntimeManifest` `ok:true`.
- `RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS` is unchanged (tables 1024, columns 512/table, rows 200000/table,
  field chars 1048576, total chars 64 MiB, maxFindings 100, maxJsonDepth 32). The caps boundary tests
  (w636/w637) still pass. Deep encoded layers now count toward the same `maxJsonDepth` cap.
- The shipped-service fail-closed order is unchanged (archive scan before target preflight; post-migration
  in-transaction scan with rollback/target cleanup; wiring preview/apply 409 without `previewDigest`).
- The `expired`/`w582` hardening pin and all restore wiring/manifest/receipt/rehearsal tests pass unchanged.

## 4. Residual limits (honest, after F1–F7)

- Heuristic content gate, **not DLP/entropy**: unprefixed low-entropy secrets in non-secret-named JSON
  keys, base64/compressed/encrypted/hex-without-prefix payloads, BLOB values and profile files remain
  unscanned. Malformed JSON is still shape-scanned only (unprefixed secret under a secret-like key in
  malformed JSON can be missed; documented w636 residual).
- **F1 residual:** object-key credential detection covers high-confidence token shapes (and decoded
  escaped keys). An unprefixed low-entropy opaque credential used purely as an object key name is not
  detected by shape matching. A token-shaped key is redacted to the fixed `[<redacted-key>]` path; two
  distinct token-shaped keys of the same kind in the same object share that path and are deduped by the
  existing finding key (fail-closed `ok:false` is unaffected; `findingCount` counts findings, not raw
  key occurrences).
- **F2 residual:** duplicates are *all walked*, not rejected merely for existing. Duplicate fields
  whose every occurrence is a placeholder (or otherwise non-credential) stay clean. A credential in a
  duplicate value that is hidden from the parsed view is still found because every occurrence is
  walked; a duplicate value that is malformed JSON is handled by the existing raw shape-scan residual.
- **F3 residual:** encoded JSON string layers consume `maxJsonDepth` (32), so excessive encoded nesting
  fails closed; within the fixed `maxFieldChars` cap pure stringified layers are constrained by their
  escaped size (roughly ≤17 layers for a small object), while combined encoded + object layers can
  reach and exceed the cap (tested at 32/33). JSON string scalars that are not JSON documents are
  shape-scanned after decode.
- **F4/F6 residual:** bare `tokens` is now strong: non-numeric string metadata under a bare `tokens`
  key (for example `{"tokens":{"unit":"words"}}`) will fail closed — a deliberate fail-closed tradeoff.
  Numeric counters, `maxTokens`, `promptTokens`, `tokenCount`, `tokenType` and `tokenPolicy` stay clean.
  Word-position heuristics remain: ambiguous non-qualifier plural names such as `userTokens`,
  `legacyTokens`, `maxTokens` (string values) are not treated as token collections; suffix stripping
  only covers trailing digits and `v/ver/version/rev`+digits, not arbitrary suffixes or other languages.
- **F5 residual:** contextual detection is heuristic. Benign enum/policy values are no longer flagged,
  but a short unshapen opaque value under `authorization`/`cookies` (e.g. a short token with no scheme,
  no `=` pair, no shape and no long-opaque shape) can still escape; conversely a long mixed-alphanumeric
  policy value, or a multi-pair cookie-like string, can fail closed. Single `name=value` values are
  flagged only for sensitive cookie names; two or more pairs are treated as a cookie header.
  A contextual key inside a strong secret container is evaluated contextually; strong keys still
  propagate through containers.
- Placeholder/test-label exemptions are heuristic (deliberately mislabelled unprefixed secret can escape;
  high-confidence token shapes remain separately scanned except obvious synthetic labels).
- Columns scrubbed to NULL or explicitly allow-listed as non-credential by hardening
  (`HARDENING_SCRUB_COLUMNS`, `HARDENING_NON_CREDENTIAL_SECRET_LIKE_COLUMNS`, `EXCLUDED_TABLE_ROWS`)
  stay skipped by the value scan as documented; fixed caps fail closed on legitimately large inputs.
- No claim of DLP/R02/C4 acceptance, qualification or release GO. No real restore/service/Keychain/
  SecureStore/network/deploy/spend test.

## 5. Verification (targeted, keychain-free only)

Default targeted set (15 files, includes the updated w637 file and the new w639 file):

```bash
node --test \
  apps/local-runtime/test/v10-r02-w581-f3-fixes.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-value-scan.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-independent-validation.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js \
  apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js \
  apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js \
  apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js \
  apps/local-runtime/test/v10-r02-account-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-account-security-model.test.js \
  apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js
# result: tests 76 · pass 76 · fail 0 · skipped 0
```

Opt-in restore validation set (3 files; evidence redirected to `/tmp`; the restore-drill test's
joined cwd evidence file under `tmp/` was removed after the run — no tracked payload changed):

```bash
SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION_EVIDENCE=/tmp/w639-runtime-manifest-validation.json \
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 SHALL_V10_R02_RESTORE_DRILL_RECEIPTS_EVIDENCE=/tmp/w639-restore-drill-real-receipts.json \
SHALL_V10_R02_BACKUP_DRILL=1 SHALL_V10_R02_BACKUP_DRILL_EVIDENCE=/tmp/w639-backup-restore-runtime.json \
node --test \
  apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js \
  apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js \
  apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js
# result: tests 3 · pass 3 · fail 0 · skipped 0
```

| Measurement | Result |
|---|---|
| Total distinct targeted files | **18** |
| Total targeted tests | **79 pass · 0 fail · 0 skipped** |
| Default 15-file set | **76 pass · 0 fail · 0 skipped** |
| Opt-in 3-file set (env flags, evidence `/tmp`) | **3 pass · 0 fail · 0 skipped** |
| New w639 scanner regression file | **5 pass** |
| Updated w637 independent validation file | **16 pass** (was 13; F1–F7 pins now fixed-behaviour) |
| w636 value-scan file | **4 pass** (unchanged) |
| w581 wiring validation pin | **6 pass** (unchanged) |
| w582 restore durable jobs hardening | **3 pass** (unchanged) |
| Formatting | `git diff --check` clean |
| Full `npm test` / Keychain / SecureStore | **not run** |

## 6. Handoff

- **W637-F1..F7: FIXED (evidence-level, targeted, keychain-free)**; independent-validation doc §4
  historical statements are kept and the appended addendum records this.
- **Not claimed:** R02/C4 acceptance, qualification, release GO, DLP guarantee.
- **Still open:** W581-F2, W581-F4 (unchanged; not re-audited here).
- Local commit only; report SHA in the worker handoff. No push/PR/merge/remote call.
