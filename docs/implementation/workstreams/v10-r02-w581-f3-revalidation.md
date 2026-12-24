# V10 R02 — W581-F3 independent re-validation of the w639 fixes for W637-F1..F7

> **Status:** `PASS_WITH_FINDINGS` — **W637-F1..F7 re-verified FIXED** (evidence-level, targeted, keychain-free), but the w639 contextual `authorization`/`cookie` change introduced **two NEW Low regressions**: **W639-R1** (contextual key inside a strong secret container downgrades strong classification) and **W639-R2** (suffix-qualified `authorizationValue`/`cookieValue`/… keys lost classification). **AI independent re-validation — NOT R02/C4 acceptance or qualification; NOT a release GO.** W581-F2 and W581-F4 remain OPEN. 17/17 new re-validation tests pass; w639's 76-test default set reproduced 76/76; opt-in 3/3.
> **Task:** `R02-W581-F3-REVALIDATION` · **Worker:** `w637-r02-value-scan-reaudit`
> **Branch:** `swarm/v10-r02-w581-f3-reaudit` · **Worktree:** `.worktrees/worker-637-r02-value-scan-reaudit`
> **Subject (read-only):** `f2f00631807617079b9c5691ec386e8afe95c7af` — w639 "fix(v10-r02): close W637-F1..F7 value-scan and wiring-guard gaps" (parent `1e03d73beaab8fc4d1e7db1a1f3771caf7be88c1`; also contains w636 `65605ea0` and the w637 audit).
> **Timeline:** parent tree `tree-5b69afa374319480` · task `R02-W581-F3-REVALIDATION` · **As of:** 2026-12-23 23:12 +04 (Asia/Dubai) · Node v24.15.0 · macOS arm64.

## 0. What this is and is not

A local, independent re-test of the seven Low findings W637-F1..F7 against the w639
implementation, plus a re-run of the original W581-F3 refusal/negative-control/caps/rollback
evidence. All work was local in this worktree: no push, PR, merge, Actions trigger, Kiorly
access, real credential/account/device/network/deploy/spend, no Keychain/SecureStore test, no
full `npm test`. Temporary synthetic SQLite DBs/archives only; token-shaped literals are
assembled from fragments at runtime.

This is **not** R02/C4 acceptance, qualification, a DLP guarantee or a release GO. No w639 or
existing audit file was edited. W637-F1..F7 are reported **FIXED**; the two new findings are
Low regressions in the w639 F5 contextual change and are reported for a follow-up — they do
not reopen the declared W581-F3 vector.

## 1. Scope — three NEW files, zero edits to existing files

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r02-w581-f3-revalidation.test.js` | **NEW** — 17 independent `node:test` cases (1,166 lines), sha256 `2a48023336b50618bbf3c48b6987d9a82afc3c4ee08aaf3110c329634a6d682d` |
| `docs/implementation/workstreams/v10-r02-w581-f3-revalidation.md` | **NEW** — this record |
| `reports/evidence/v10-r02-w581-f3-revalidation-2026-12-23.json` | **NEW** — machine-readable evidence; sha256 `ee38d07b4aaa9102707945cb9cbdc07a28104e3d68dea997f43b07ac6d0b3387` |

Not edited: any `src/` file, the w639 `v10-r02-w581-f3-fixes.test.js`, the w639-updated
`v10-r02-w581-f3-independent-validation.test.js`, the w636 test/doc, any other test, ledger/CP/
README/R01 or existing evidence payload. Subject source hashes:
`isolatedRestoreService.js` `214b88afc6dabec0331afb0851e28bc1bee5225ebb844d85ed16e9e40c3f7f3e`,
`v7RestoreWiring.js` `a2aa7ef4d56f64181e578b19f684c7fde8eb463b4fdb97666bcc8937d08a255e`.

## 2. Result in one page

| W637 finding | Re-validation result | Independent evidence (new test) |
|---|---|---|
| **F1** token-shaped JSON object key | **FIXED** | TEST 1: plain/nested/array/escaped/prefixed token keys → finding at `$[<redacted-key>]`, key never echoed. TEST 2 end-to-end: verify `credentialScan.ok:false` → preview 409 no `previewDigest` → direct `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`, no target, live unchanged |
| **F2** duplicate JSON key order | **FIXED** | TEST 3: both orders, shadowed shape, nested JSON-in-string duplicate, escaped alias, duplicate object value all walked; placeholder-only duplicates clean |
| **F3** top-level / double-encoded JSON scalar | **FIXED** | TEST 4: single/double/triple scalar recursion (paths `$.password`, `$[0].token`, `$.wrapper.password`); encoded+object depth boundary 21 wrappers + 10 layers allowed / 22 refused; raw depth 32/33 preserved; deep raw JSON → `maxJsonDepth` fail-closed; valid-JSON whitespace/escape/unicode matrix walked |
| **F4** bare `tokens` container | **FIXED** | TEST 5: `tokens` array/object, `accessTokens`, `auth_tokens`, `apiKeys` flagged; counters/metadata/`tokenPolicy` clean |
| **F5** `authorization`/`cookies` benign values | **FIXED**, with new regressions R1/R2 | TEST 6: benign enum/policy matrix clean; Bearer/Basic scheme, opaque, session cookie pair, cookie shape, nested token flagged, no echo. TEST 7 + TEST 17 new regressions |
| **F6** suffixed key variants | **FIXED** | TEST 5: `apiKey2`, `api_key_v2`, `API_KEY_V2`, `password1`, `clientSecret2`, `token2`, `refreshToken2`, `tokens_v2`, `password_hash_v2`, `accessKey_1`, `apiKeys2` flagged |
| **F7** wiring missing-scan guard | **FIXED** | TEST 8: missing, non-object, `ok:false`, truthy non-boolean `ok` → preview 409 no `previewDigest`; apply after clean seam preview also 409, no target; shipped service path unchanged |

**New findings (Low, OPEN):**

| ID | Where | Actual vs expected |
|---|---|---|
| **W639-R1** | `apps/local-runtime/src/isolatedRestoreService.js:1517-1521` (`combineCredentialJsonSecretKinds` returns `'contextual'` for a contextual key even when `inheritedKind` is `'strong'`), walker branch `:1532-1536`, call sites `:1565`/`:1578` | **Actual:** `{"credentials":{"authorization":"hunter2-prod"}}` → `scan.ok:true`, `findingCount:0`; `{"credentials":{"cookies":"sameSite=lax"}}` and `{"password":{"cookie":"s3cr3t"}}` clean; end-to-end verify `credentialScan.ok:true`, restore succeeds and the value is in the target DB. **Expected:** w636 rule "a secret-like container propagates to its string leaves" — `credentials` is strong, so a short opaque value under `credentials.authorization` should still be flagged (strong must dominate contextual). w639 doc §4 acknowledges the downgrade as a tradeoff; it is still a regression against w636. Fix: `if (inheritedKind === 'strong') return 'strong'` first. |
| **W639-R2** | `isolatedRestoreService.js:1218-1224` (`CREDENTIAL_JSON_SECRET_NOUNS` no longer contains `authorization`/`cookie`/`cookies`), suffix branch `:1291-1294` (prefix checked against strong nouns), contextual check only for the final part `:1295` | **Actual:** `authorizationValue`, `authorization_value`, `cookieValue`, `cookiesValue`, `cookiesJson`, `authorizationHash`, `cookieData`, `cookiesString`, `authorizationPem`, `cookiesHash` with `hunter2-prod` → `ok:true`; `authorizationValue` with a short unshaped Bearer and `cookieValue` with a session pair also clean; end-to-end restore succeeds. **Expected:** under w636 these suffix-qualified keys matched "secret noun + value/hash suffix" and any non-placeholder value was flagged; w639 dropped the strong nouns without a contextual suffix path, leaving the keys unclassified. Fix: carry contextual qualification through the suffix branch. |

A systematic old-vs-new key-predicate comparison (scratch probe) found **540** key shapes
where the old predicate was strong and the new one is null; **all** contain `authorization`/
`cookie`/`cookies` in the prefix and are the W639-R2 suffix-qualified family. No other
classification loss was found; bare contextual last-part keys are the intended F5 change.

## 3. Re-run of the earlier controls (all still green)

| Control | Re-validation result |
|---|---|
| Original W581-F3 vector (`workforce_settings.value_json` `api_key` + plain-text token) | verify `credentialScan.ok:false` (2 findings), preview `restore/credential-shaped-value` 409 with no `previewDigest`, direct `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`; no target; live fingerprint unchanged; clean retry restores; TEST 9 |
| Negative controls | placeholders/templates (`<…>`, `{{…}}`, `${…}`, `%…%`), `env:`/`keychain:`/`vault:`/`op:`/`ref:`, masks, `example-`/`test-only`, URLs, SHA-256 hex, prose, `secretExposure`/`maxTokens`/`promptTokens`/`tokenCount`/`tokenType`/`accessTokenExpiresAt`/`secretName`, numeric token → clean, restored verbatim; TEST 9 |
| Redaction / no echo | scan JSON, verify result, preview message/extra, service error message/details, report, receipts, manifest free of the synthetic values; findings carry only `table/column/rowRef/path/kind/matchLength`; TEST 2 + 9 |
| Evidence | report / epoch-2 receipts / sealed manifest `credentialScan.ok:true`, `findingCount:0`, scanned.textValues > 0, limits equal, content-aware heuristic; `verifyRestoreAuditChain` and `verifyRestoreRuntimeManifest` ok; TEST 9, 16 |
| Caps boundary | maxTables 1024/1025, maxColumnsPerTable 512/513, maxRowsPerTable 200000/200001, maxFieldChars 1048576/1048577, maxTotalChars 67108864/68157440, JSON depth 32/33; at-limit complete, over-limit `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED` with `details.limit`; maxFindings 105 → stored 100, `findingCount` 105, `findingsTruncated:true`; TEST 4, 10, 11 |
| Post-migration scan / rollback | clean archive + migration inserts `{api_key}` → `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED` inside hardening; target removed; live source unchanged; clean retry succeeds; TEST 12 |
| Apply re-verify | clean `previewDigest` cannot apply a credential archive swapped in at the same path → 409, no target; TEST 13 |
| Ordering | credential archive + pre-existing target → credential error (not `TARGET_EXISTS`), sentinel untouched; fresh parent gains no entries; TEST 14 |
| Exclusions / malformed | `sessions` token emptied by backup policy, target count 0; allow-listed `task_leases.fencing_token` skipped; malformed JSON token shape found by raw scan; unprefixed malformed residual still missed (documented); TEST 15 |
| Manifest verifier | re-sealed wrong `scanned.textValues` → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` "credential value scan no longer matches"; re-sealed missing `credentialScan` → tampered "does not declare a completed zero-finding credential value scan"; TEST 16 |

Scratch probes (not committed): deterministic valid-JSON fuzz of 1,200 generated docs with an
`api_key` secret — 0 missed; 1,000 nested/duplicate-placement docs — 0 missed, 0 throws
(the duplicate-preserving hand parser did not silently fall back); deep raw JSON (20k–50k
nesting) → `maxJsonDepth` limit error, not a crash.

## 4. Residual limits (confirmed; not defects in themselves)

- Heuristic content gate, **not DLP/entropy**: unprefixed low-entropy secrets in secret-free key
  names, base64/compressed/encrypted/hex-without-prefix payloads, BLOB values and profile files
  are not scanned.
- Malformed JSON is shape-scanned only; placeholder/test-label exemptions are heuristic;
  scrub/allow-list/excluded columns are skipped; fixed caps fail closed; reject is the only mode.
- w639 new documented tradeoffs: bare `tokens` with non-numeric string metadata fails closed
  (e.g. `{"tokens":{"unit":"words"}}`); suffix stripping covers digits/`v|ver|version|rev`+digits
  only; contextual detection is heuristic (a short unshaped opaque value under `authorization`/
  `cookies` can escape; a long mixed-alphanumeric or multi-pair cookie-like policy string can
  fail closed).
- F1 residual: token-shaped keys are redacted to a fixed `[<redacted-key>]` path; two same-kind
  token-shaped keys in one object share the path and dedupe into one finding; an unprefixed
  opaque credential used purely as an object key name is not shape-detected.
- New: W639-R1 and W639-R2 above.
- **W581-F2 and W581-F4 remain OPEN**; not addressed here. No GO.

## 5. Verification (targeted, keychain-free only)

```bash
# new re-validation file — 17 tests, 17 pass, 0 fail, 0 skipped
node --test apps/local-runtime/test/v10-r02-w581-f3-revalidation.test.js

# w639 15-file default targeted set reproduced at f2f00631 — 76 pass; combined with the
# new file (16 files) — 93 pass, 0 fail, 0 skipped
node --test apps/local-runtime/test/v10-r02-w581-f3-revalidation.test.js \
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
# plus the 3 opt-in files with env flags, evidence redirected to /tmp — 3 pass
```

| Measurement | Result |
|---|---|
| New independent re-validation file | **17 tests · 17 pass · 0 fail · 0 skipped** |
| w639 15-file default targeted set | **76 pass · 0 fail · 0 skipped** (reproduced) |
| Combined default set + new file | **93 pass · 0 fail · 0 skipped** |
| Opt-in 3-file set (env flags, evidence `/tmp`) | **3 pass · 0 fail · 0 skipped** |
| Total distinct targeted tests run | **96 pass · 0 fail · 0 skipped** |
| Formatting / secret scan | `git diff --check` clean; `node scripts/secret-scan.mjs` see §6 |
| Full `npm test` / Keychain / SecureStore | **not run** |

The opt-in restore-drill evidence var is joined with the test cwd, so it wrote an untracked
`tmp/w637r-restore-drill-real-receipts.json` inside the worktree; it was removed after the run
and no tracked payload changed.

## 6. Handoff

- **W637-F1..F7: FIXED (re-verified, evidence-level, targeted, keychain-free).**
- **Verdict: PASS_WITH_FINDINGS.** Two new Low regressions, **W639-R1** and **W639-R2**, in the
  w639 F5 contextual change; both require a follow-up (strong-container inheritance and
  suffix-qualified contextual keys). They do not reopen the declared W581-F3 vector.
- **W581-F2 and W581-F4 remain OPEN.**
- **No GO.** No R02/C4 acceptance or qualification is claimed. No merge/push.

---

## Addendum (2026-12-23 23:17 +04) — R02-W581-F3-R12-FIXES follow-up: W639-R1 and W639-R2 FIXED

> **Status:** `W639-R1` and `W639-R2` **FIXED** (evidence-level, targeted, keychain-free). This addendum supersedes only the OPEN status of those two findings in §2/§4 above; the original re-validation record is preserved as written. W581-F2/W581-F4 remain OPEN. No GO.

Follow-up task `R02-W581-F3-R12-FIXES` (worker `w641-r02-r12-fixes`, branch `swarm/v10-r02-w581-f3-r12-fixes`, worktree `.worktrees/worker-641-r02-value-scan-r12`, base `84ffc3347ab854fdebd2c575ea5952ce4ce7f105`):

- **W639-R1 fix** in `isolatedRestoreService.js` — `combineCredentialJsonSecretKinds` now lets strong dominate: `if (inheritedKind === 'strong' || keyKind === 'strong') return 'strong';`. `{"credentials":{"authorization":"hunter2-prod"}}` → `ok:false`, finding at `$.credentials.authorization`; `credentials.cookies` / `password.cookie` also flag; placeholders stay clean.
- **W639-R2 fix** in `isolatedRestoreService.js` — the value/hash/json/data/string/pem suffix branch now returns `'strong'` when any prefix part is a contextual noun (`authorization`, `authorizations`, `cookie`, `cookies`). All reported suffix variants (`authorizationValue`, `cookieValue`, `cookiesJson`, `authorizationHash`, `cookieData`, `cookiesString`, `authorizationPem`, `cookiesHash`, …) flag a non-placeholder opaque value, a short Bearer value and a session pair again.
- **Both directions kept:** exact `authorization`/`cookies` keys keep the contextual predicate and benign policy values (`required`, `sameSite=lax`, …) stay clean and restore verbatim.
- **Re-pinned in place:** TEST 7 (R1) and TEST 17 (R2) in `apps/local-runtime/test/v10-r02-w581-f3-revalidation.test.js` now assert fixed behavior and end-to-end refusal (verify `credentialScan.ok:false` → preview 409 no `previewDigest` → direct restore refused, no target, live unchanged, no echo). File still 17 tests, 17 pass.
- **New focused file:** `apps/local-runtime/test/v10-r02-w581-f3-r12-fixes.test.js` — 6 tests (R1 container matrix, R2 full suffix matrix, R1 e2e, R2 e2e, benign policy verify+restore verbatim, `maxFindings` cap 100 stored / `findingCount` 105).
- **New records:** `docs/implementation/workstreams/v10-r02-w581-f3-r12-fixes.md`, `reports/evidence/v10-r02-w581-f3-r12-fixes-2026-12-23.json`; source diff also refreshes the scan `heuristic` text. `v7RestoreWiring.js`, ledger/CP/README/R01, w636/w639 docs and existing evidence are untouched.
- **Verification:** 17-file targeted default set **99 pass · 0 fail · 0 skipped** (w639 default 76 + re-validation 17 + new 6); opt-in 3-file set **3/3** (evidence in a worktree temp dir, removed); total **102 pass**; secret scan + `git diff --check` clean. No full `npm test`; no Keychain/SecureStore; local commit only, no push/PR/merge.
