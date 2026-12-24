# V10 R02 — W581-F3 round 133 independent re-validation of the w641 fixes for W639-R1/R2

> **Status:** `PASS` — **W639-R1 and W639-R2 re-verified FIXED**; **W637-F1..F7 still hold**; benign `authorization`/`cookies` policy negative controls still clean; **no new finding**. Residual limits unchanged (documented below). **AI independent re-validation — NOT R02/C4 acceptance or qualification; NOT a release GO.** W581-F2 and W581-F4 remain OPEN. 18/18 new round-133 tests pass; w641's 17-file/99-test targeted set reproduced 99/99; opt-in 3/3.
> **Task:** `R02-W581-F3-R12-REVALIDATION` · **Worker:** `w637-r02-value-scan-r12-reaudit`
> **Branch:** `swarm/v10-r02-w581-f3-r12-reaudit` · **Worktree:** `.worktrees/worker-637-r02-value-scan-r12-reaudit`
> **Subject (read-only):** `1ce3cfe5d9bf5fa07c36053d5e64c847ea9c6ae8` — w641 "fix(v10-r02): close W639-R1/R2 value-scan regressions (R12)" (parent `84ffc3347ab854fdebd2c575ea5952ce4ce7f105`; chain includes `65605ea0` w636, `1e03d73b` w637 audit, `f2f00631` w639, `84ffc334` w637 re-validation).
> **Timeline:** parent tree `tree-5b69afa374319480` · task `R02-W581-F3-R12-REVALIDATION` · **As of:** 2026-12-23 23:25 +04 (Asia/Dubai) · Node v24.15.0 · macOS arm64.

## 0. What this is and is not

Local, independent re-test of the w641 fixes for W639-R1 (strong-inherited contextual downgrade)
and W639-R2 (suffix-qualified `authorization`/`cookie`/`cookies` keys), plus a re-run of
W637-F1..F7 and the benign policy negative controls. All work was local in this worktree: no
push, PR, merge, Actions trigger, Kiorly access, real credential/account/device/network/deploy/
spend, no Keychain/SecureStore test, no full `npm test`. Temporary synthetic SQLite DBs and
archives only; token-shaped literals assembled from fragments at runtime.

This is **not** R02/C4 acceptance, qualification, a DLP guarantee or a release GO. No source,
w641 test/doc, w639 test/doc or prior audit/evidence file was edited.

## 1. Scope — three NEW files, zero edits to existing files

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r02-w581-f3-r12-revalidation.test.js` | **NEW** — 18 independent `node:test` cases (1,074 lines), sha256 `091a8d0ea36ba8456492047b37b144dace936b8064e3d3a2bb1726fc0026c435` |
| `docs/implementation/workstreams/v10-r02-w581-f3-r12-revalidation.md` | **NEW** — this record |
| `reports/evidence/v10-r02-w581-f3-r12-revalidation-2026-12-23.json` | **NEW** — machine-readable evidence; sha256 `5a2d3dba8fd395b908c72ab88211d995edab7c4d119f8a64992fc0a35da84d1b` |

Not edited: any `src/` file, `v10-r02-w581-f3-r12-fixes.test.js`, the w641-updated
`v10-r02-w581-f3-revalidation.test.js`, the w639 fixes test, the w636/w637 tests/docs, the w641
docs/evidence, ledger/CP/README/R01 or any existing evidence payload. Subject source hashes:
`isolatedRestoreService.js` `1c659d4997df95bf3db774748ed98a0aa2c7f9b4bdbf68d4dafc69cd2e42947e`,
`v7RestoreWiring.js` `a2aa7ef4d56f64181e578b19f684c7fde8eb463b4fdb97666bcc8937d08a255e`
(unchanged from w639 — w641 did not touch wiring).

w641 diff scope (source only, `isolatedRestoreService.js`): in
`combineCredentialJsonSecretKinds`, strong now dominates
(`if (inheritedKind === 'strong' || keyKind === 'strong') return 'strong';`); the
value/hash/json/data/string/pem suffix branch now returns strong when the prefix contains an
`authorization`/`cookie`/`cookies` contextual noun; comments + scan heuristic text updated.
No cap, wiring, migration or evidence-schema change.

## 2. Result in one page

| Finding | Round-133 result | Independent evidence (new test) |
|---|---|---|
| **W639-R1** contextual child key inside strong container downgraded strong | **FIXED** | TEST 1: `{"credentials":{"authorization":"hunter2-prod"}}` → `ok:false`, count 1, `$.credentials.authorization`; `credentials.cookies` `sameSite=lax`, `password.cookie` `s3cr3t`, nested object, array, neutral nesting (`secret.headers.cookie`, `api_key.nested.authorization`) and JSON-in-string all flag; placeholders under `credentials.authorization` stay clean; bare policy controls clean. TEST 2 end-to-end: verify `credentialScan.ok:false` → preview 409 no `previewDigest` → direct `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`; no target, no echo, live unchanged |
| **W639-R2** suffix-qualified authorization/cookie keys unclassified | **FIXED** | TEST 3: 18 suffix-qualified keys (`authorizationValue`, `authorization_value`, `cookieValue`, `cookiesValue`, `cookiesJson`, `authorizationHash`, `cookieData`, `cookiesString`, `authorizationPem`, `cookiesHash`, `authorizationText`, `cookiesDigest`, `cookieRaw`, `authorizationValues`, `cookies_hash_v2`, `API_COOKIES_JSON`, `authorizationValueHash`, `cookiesValueV2`) flag `hunter2-prod` at `$.key`; short unshaped Bearer under `authorizationValue` and session pair under `cookieValue` flag; placeholders clean; exact `authorization`/`cookie`/`cookies` policy stays clean; lookalike `authorizationPolicy`/`cookieConsent`/`cookiesCount`/`authorizationMode`/`tokenPolicy` clean. TEST 4 end-to-end refusal |
| **W637-F1** token-shaped JSON object key | still **FIXED** | TEST 5 direct matrix + e2e refusal (no digest/target/echo) |
| **W637-F2** duplicate JSON keys | still **FIXED** | TEST 6 both orders, shadowed shapes, nested JSON-in-string dup, escaped alias; placeholder-only clean |
| **W637-F3** JSON scalar/double-encoded + depth | still **FIXED** | TEST 7 single/double/triple, array scalar; encoded+object depth 21 wrappers + 10 layers allowed / 22 refused; raw 32/33; deep raw JSON → `maxJsonDepth`; valid JSON whitespace/unicode/number matrix walked |
| **W637-F4/F6** bare tokens + suffixed keys | still **FIXED** | TEST 8 bare `tokens` array/object, `accessTokens`, `auth_tokens`, `apiKeys2`, `apiKey2`, `api_key_v2`, `API_KEY_V2`, `password1`, `clientSecret2`, `token2`, `refreshToken2`, `tokens_v2`, `password_hash_v2`, `accessKey_1` flag; counters/`tokenPolicy`/metadata clean |
| **W637-F5** benign authorization/cookie policy | still **FIXED** | TEST 9 12 benign exact-contextual values clean; Bearer/Basic scheme, opaque, session pair, cookie shape, JSON-string token, plural authorizations flag; no echo |
| **W637-F7** wiring missing-scan guard | still **FIXED** | TEST 10 missing/non-object/`ok:false`/truthy-non-boolean seam → preview 409 no `previewDigest`, apply after clean preview 409, no target |
| **New finding this round** | **none** | — |

Predicate check (scratch): comparing the w636 predicate with the w641 predicate over a generated
key corpus shows **0** keys that were strong before and are null now; the only old-strong →
new-`contextual` keys are exact last-part `authorization`/`cookie`/`cookies` (the intended F5
change); new strong matches are the intended w639/w641 additions (bare `tokens`, suffix
normalisation, suffix-qualified contextual keys).

## 3. Re-run of the earlier controls (all still green)

| Control | Round-133 result |
|---|---|
| Original W581-F3 vector (`workforce_settings.value_json` `api_key` + plain-text token) | verify `credentialScan.ok:false` (2 findings), preview 409 `restore/credential-shaped-value` no `previewDigest`, direct `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`; no target; live unchanged; clean retry restores; TEST 11 |
| Negative controls | placeholders/templates (`<…>`, `{{…}}`, `${…}`, `%…%`), `env:`/`keychain:`/`vault:`/`op:`/`ref:`, masks, `example-`/`test-only`, URLs, SHA-256 hex, prose, `secretExposure`/`maxTokens`/`promptTokens`/`tokenCount`/`tokenType`/`accessTokenExpiresAt`/`secretName`, numeric token → clean, restored verbatim; TEST 11 |
| No echo / redaction | scan JSON, verify result, preview message/extra, service error message/details, report, receipts, manifest free of the synthetic values; findings only `table/column/rowRef/path/kind/matchLength`; TEST 2, 4, 5, 11 |
| Evidence | report / epoch-2 receipts / sealed manifest `credentialScan.ok:true`, `findingCount:0`, `scanned.textValues > 0`, `jsonDocuments >= 2`, limits equal, content-aware heuristic; `verifyRestoreAuditChain` and `verifyRestoreRuntimeManifest` ok; TEST 11, 17 |
| Caps boundary | maxTables 1024/1025, maxColumnsPerTable 512/513, maxRowsPerTable 200000/200001, maxFieldChars 1048576/1048577, maxTotalChars 67108864/68157440, depth 32/33; over-limit `ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED` with `details.limit`; maxFindings 105 → stored 100, `findingCount` 105, `findingsTruncated:true`; TEST 7, 12, 13 |
| Post-migration scan / rollback | clean archive + migration inserts `{api_key}` → `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED` inside hardening; target removed; live source unchanged; clean retry succeeds; TEST 14 |
| Apply re-verify | clean `previewDigest` cannot apply a credential archive swapped in at the same path → 409, no target; TEST 15 |
| Ordering | credential archive + pre-existing target → credential error (not `TARGET_EXISTS`), sentinel untouched; fresh parent gains no entries; TEST 16 |
| Exclusions / malformed | `sessions` token emptied by backup policy (target count 0); allow-listed `task_leases.fencing_token` skipped; malformed JSON token shape found by raw scan; unprefixed malformed residual still missed (documented); TEST 18 |
| Manifest verifier | re-sealed wrong `scanned.textValues` → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` "credential value scan no longer matches"; re-sealed missing `credentialScan` → tampered "does not declare a completed zero-finding credential value scan"; TEST 17 |

Additional scratch probes (not committed): deep arrays through strong→contextual flag; strong
JSON-in-string nested contextual flags; contextual child arrays/strings flag; placeholder arrays
clean; suffix object values flag; escaped suffix keys flag.

## 4. Residual limits (accepted / documented; not new findings)

- Heuristic content gate, **not DLP/entropy**: unprefixed low-entropy secrets in secret-free key
  names, base64/compressed/encrypted/hex-without-prefix payloads, BLOB values and profile files
  are not scanned.
- Exact `authorization`/`cookie`/`cookies` keys keep the accepted w639 contextual predicate: a
  short unshaped opaque value under an exact key (or a neutral child such as `{value: …}`) can
  escape; a long mixed-alphanumeric or multi-pair cookie-like policy string can fail closed.
  Suffix-qualified variants are strong again (any non-placeholder value fails closed, including
  policy-looking values) — restored w636 behavior.
- Malformed JSON is shape-scanned only; placeholder/test-label exemptions are heuristic;
  scrub/allow-list/excluded columns are skipped; fixed caps fail closed; reject is the only
  mode; suffix stripping covers digits / `v|ver|version|rev`+digits only.
- F1 residual: token-shaped keys are redacted to a fixed `[<redacted-key>]` path; same-kind
  token-shaped keys in one object dedupe into one finding; an unprefixed opaque credential used
  purely as an object key name is not shape-detected.
- Bare `tokens` with non-numeric string metadata fails closed (documented tradeoff).
- **W581-F2 and W581-F4 remain OPEN**; not addressed here. **No GO.**

## 5. Verification (targeted, keychain-free only)

```bash
# new round-133 re-validation file — 18 tests, 18 pass, 0 fail, 0 skipped
node --test apps/local-runtime/test/v10-r02-w581-f3-r12-revalidation.test.js

# w641 17-file default targeted set reproduced at 1ce3cfe5 — 99 pass
# combined with the new file (18 files) — 117 pass, 0 fail, 0 skipped
node --test \
  apps/local-runtime/test/v10-r02-w581-f3-r12-revalidation.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-r12-fixes.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-revalidation.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-fixes.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-independent-validation.test.js \
  apps/local-runtime/test/v10-r02-w581-f3-value-scan.test.js \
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
# plus the 3 opt-in files with env flags, evidence redirected to .w637r12-tmp/ (removed) — 3 pass
```

| Measurement | Result |
|---|---|
| New round-133 re-validation file | **18 tests · 18 pass · 0 fail · 0 skipped** |
| w641 17-file default targeted set | **99 pass · 0 fail · 0 skipped** (reproduced) |
| Combined default set + new file | **117 pass · 0 fail · 0 skipped** |
| Opt-in 3-file set (env flags, evidence worktree temp) | **3 pass · 0 fail · 0 skipped** |
| Total distinct targeted tests run | **120 pass · 0 fail · 0 skipped** |
| Formatting / secret scan | `git diff --check` clean; `node scripts/secret-scan.mjs` clean (see §6) |
| Full `npm test` / Keychain / SecureStore | **not run** |

The opt-in evidence went to a worktree temp directory (`.w637r12-tmp/`, removed after the run);
no tracked evidence payload changed (`git status` shows only the three new files before commit).

## 6. Handoff

- **W639-R1 and W639-R2: FIXED (re-verified, evidence-level, targeted).**
- **W637-F1..F7: still FIXED.** Benign authorization/cookie policy negative controls still clean.
- **Verdict: PASS.** No new finding this round. Residual limits are the documented heuristic
  limits of §4.
- **W581-F2 and W581-F4 remain OPEN.**
- **No GO / no R02-C4 acceptance or qualification.** No merge/push.
