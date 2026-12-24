# V10 QA-01 / SW-357-F2 — W646-O1 fix: duplicate-member rejection for `v7.qualification.dossier.v1`

> **Status:** **FIXED_LOCALLY · FIXTURE_TESTED** — W646-O1 (Low) fixed; **109/109 targeted keychain-free tests pass** (new focused 5 + dossier wiring 7 + independent audit 13 + w564/w625 14 + pure dossier 16 + qualification runtime 37 + ledger 17). **Local commit only** — no push / PR / merge / remote / Kiorly. **Not a release qualification; no QA-01/R02/C4/R04/R05/R07 acceptance; 3/5 cores; no GO.**
> **Task:** `QA01-DOSSIER-O1-FIX` (w647) · **Branch:** `swarm/v10-qa01-dossier-o1-fix` · **Base:** `c21bfa815f83aa37f157048f69006c084ba719b6` · **Worktree:** `.worktrees/worker-647-dossier-o1-fix` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24 · macOS
> **W646-O2 is NOT fixed here** (pre-existing UI copy in `apps/local-runtime/src/v3-client.js`) and remains a separate follow-up.

---

## 1. Files changed (all inside the owned scope)

| File | Change |
|---|---|
| `apps/local-runtime/src/v7QualificationWiring.js` | **EDIT** — adds the exported bounded `scanV7QualificationDossierInputJson(text)` scanner; calls it on the exact persisted `row.value_json` before `JSON.parse`; new fixed corruption reason `input_duplicate_member`; header comment + one limitation line mention the raw duplicate-member rejection. No schema/digest/pure-core logic changed. |
| `apps/local-runtime/test/v10-qa01-dossier-o1-fix.test.js` | **NEW** — 5 focused `node:test` cases pinning scanner acceptance/rejection, malformed separation, reader fail-closed behaviour, no echo/repair/pollution and the static scan-before-parse order. |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **EDIT** — T5 rewritten from the W646-O1 "last-wins accepted" characterization to the fixed blocked behaviour (escaped, nested, array-element, `__proto__` duplicates included); T4 duplicate-digest case now expects `input_duplicate_member`; corruption-reason allow-list/mapping adds `input_duplicate_member`. Other cases unchanged. |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js` | **EDIT** — the existing corrupt-input matrix gains 4 raw duplicate-member subcases (top-level, escaped name, nested member, malformed+duplicate ⇒ `input_parse`); still 7 tests. |
| `docs/implementation/workstreams/v10-qa01-dossier-o1-fix.md` | **NEW** — this record. |
| `docs/implementation/workstreams/v10-qa01-verification-dossier-wiring-independent-audit.md` | **EDIT (addendum only)** — §8 records that W646-O1 is fixed and points at this file; the original audit text is left as the historical w646 record. |
| `reports/evidence/v10-qa01-dossier-o1-fix-2026-12-24.json` | **NEW** — machine-readable evidence/verification record. |

Not edited: `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`, `packages/shall-product/src/verificationDossier.js`, any ledger / CP / README / R01 manifest, the w564/w625 test file, the w645 doc. No dependency, worktree or branch change; no merge/rebase/fetch/push.

---

## 2. The defect (W646-O1) and the fix

W646-O1 found that `JSON.parse(row.value_json)` silently kept the **last** of duplicate raw JSON object member names (top level, nested objects, array-element objects, escaped spellings) and then ran schema / digest / pure evaluation on that one last-wins decoded object. The input was ambiguous raw text and the shadowed bytes were not covered by the digest.

**Fix:** before `JSON.parse`, the reader runs a one-pass duplicate-member scanner on the exact `row.value_json` string:

```js
if (scanV7QualificationDossierInputJson(row.value_json) === 'duplicate') {
  return blocked(present, 'input_duplicate_member', 'verification_dossier_unreadable');
}
try { bundle = JSON.parse(row.value_json); } catch {
  return blocked(present, 'input_parse', 'verification_dossier_unreadable');
}
```

- `'duplicate'` ⇒ **blocked**, `wired:false`, `report:null`, `reportStatus:null`, `verdict:null`, `inputDigest:null`, `inputIntegrityVerified:false`, `evaluationErrorCode:null`, `statusReasons:['verification_dossier_unreadable']`, `corruptionReason:'input_duplicate_member'`, in the `verificationDossier` section and in `cores[verificationDossier]`; top-level status becomes `blocked`; the row is left byte-identical; repeated reads are identical.
- `'malformed'` is **not** trusted to reject anything by itself: the code falls through to `JSON.parse`, whose throw keeps the existing **`input_parse`** reason. Malformed text wins over duplicate-looking content (e.g. `{"a":1,"a":2,}` ⇒ `input_parse`). This also means an unforeseen valid-JSON form is never refused just because the scanner fell short.
- `'ok'` ⇒ normal schema → stated digest → canonical digest verification → sealed-plan validation → pure evaluation path, unchanged.
- Neither the raw text, the decoded duplicate member names, their values, nor any error text is echoed. The reason is a fixed safe token (`/^[a-z0-9_]{1,40}$/`), never raw content.

### Scanner contract — `scanV7QualificationDossierInputJson(text)`

| Property | Behaviour |
|---|---|
| Return values | Only `'ok'` (well-formed JSON, no duplicate member name), `'duplicate'` (well-formed JSON with ≥1 repeated object member name at any nesting depth), `'malformed'` (not JSON / non-string input). |
| Bounded | Single linear pass over the text, explicit stack (no recursion, so deep nesting cannot blow the JS stack), no regex backtracking, no `JSON.parse`/value building, no object-key assignment. |
| Duplicate scope | Every object at every nesting depth, including objects inside arrays. Handles the whole JSON grammar (strings with `\"`, `\\`, `\/`, `\b\f\n\r\t`, `\uXXXX`; numbers; `true/false/null`; whitespace; arrays). |
| Escaped / equivalent names | Member names are JSON-string-decoded before comparison, so `"\u0070lan"` and `"plan"` collide; `"a\nb"` and `"a\u000ab"` collide; literal `😀` and `"\ud83d\ude00"` collide. A single escaped, non-duplicated name stays valid and evaluates normally. |
| `__proto__` / pollution | Names live only in per-object `Set` values; nothing is assigned onto an object, so `"__proto__"` (even repeated) is just a name. `Object.prototype.polluted` stays `undefined` in every test case. |
| Data vs member names | Duplicate-looking syntax inside a JSON **string value** (e.g. `{"a":"{\"a\":1,\"a\":2}"}`) is data, not a duplicate member. |
| Valid JSON | Never rejected by the scan: 2000 deterministic generated `JSON.stringify` documents plus hand cases (deep containers, escapes, numbers, literals) all scan `'ok'`; the valid sealed GO control still evaluates `wired:true / pass` through the reader. |

---

## 3. Tests and verification (all from this worktree, targeted + keychain-free)

| Command (from `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-qa01-dossier-o1-fix.test.js` | **5 tests · 5 pass · 0 fail** (NEW focused suite) |
| `node --test test/v10-qa01-verification-dossier-wiring.test.js` | **7 tests · 7 pass · 0 fail** (w645 suite, 4 duplicate subcases added) |
| `node --test test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **13 tests · 13 pass · 0 fail** (w646 audit, T5 now pins the fixed behaviour) |
| `node --test test/v10-qa01-qualification-evidence-wiring.test.js` | **14 tests · 14 pass · 0 fail** (w564/w625 suite) |
| `node --test ../../packages/shall-product/test/verificationDossier.test.js` | **16 tests · 16 pass · 0 fail** (pure core) |
| `node --test test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js test/v7-p012-qualification-ui.test.js` | **37 tests · 37 pass · 0 fail** |
| `node --test test/v10-high-findings-ledger.test.js test/v10-high-findings-ledger-validation.test.js` | **17 tests · 17 pass · 0 fail** |
| **Total targeted** | **109 tests · 109 pass · 0 fail · 0 skipped** |

No full `npm test`; no Keychain/SecureStore/credentials test; no external network (the w646 suite's gated loopback test IdP is the only socket, as before); no browser.

The 5 new focused tests:

1. `W647-O1 scanner: valid JSON of every shape stays ok — escaped member names, nested containers, JSON-looking strings and deterministic generated values`
2. `W647-O1 scanner: duplicate member names at any depth, escaped/unicode-equivalent names and __proto__ are duplicate; invalid JSON stays malformed`
3. `W647-O1 reader: duplicate raw member names anywhere fail closed as blocked/unwired/report:null with fixed input_duplicate_member and no echo, repair or prototype pollution`
4. `W647-O1 reader: malformed JSON (even with duplicate-looking members) stays input_parse, while duplicate-free escaped member names and JSON-looking string values still evaluate`
5. `W647-O1 static contract: the duplicate-member scan runs on the exact row text before JSON.parse and only fixed safe tokens reach corruptionReason`

Independent-audit T5 (renamed) now reads: `W646-O1 fixed: duplicate raw JSON member names at any depth are rejected before digest/evaluation with input_duplicate_member, never last-wins, and cannot bypass the digest, plan or verdict checks`. Its 13-test count and every other case remain.

---

## 4. Observed fail-closed result shape (duplicate-member bundle)

`verificationDossier`: `{ wired:false, status:'blocked', statusReasons:['verification_dossier_unreadable'], source:{ key:'v7.qualification.dossier.v1', schema:'shall.v7QualificationDossierInput.v1', statePresent:true, inputDigest:null, inputIntegrityVerified:false }, corruptionReason:'input_duplicate_member', evaluationErrorCode:null, reportStatus:null, verdict:null, report:null }`; `cores[verificationDossier]` carries the same `wired/status/corruptionReason`, `reportDigest:null`, `verdict:null`. Top-level `status:'blocked'`; the row is unchanged; response is deterministic and content-free.

Not changed: the stated-digest and canonical-digest logic, plan validation, pure evaluation, status aggregation (still requires all three wired cores evaluated and passing), route auth/method/no-request-input rules, and every `wired:false`/`input_digest_mismatch`/`plan_invalid`/`evaluate_failed` mapping.

---

## 5. Remaining limits and follow-ups (not claimed by this fix)

| Item | State |
|---|---|
| Dossier input producer | Still **none** — no write route, UI, scheduler or CLI seeds `v7.qualification.dossier.v1`; absent stays `not_run`. |
| Digest / signature | Still **unkeyed SHA-256** over canonical JSON of the decoded object; this fix makes the raw bytes unambiguous before decoding but does **not** detect a local writer who rewrites the row and recomputes the digest. |
| Core coverage | Still **3/5** cores wired (evidenceGate, ownerReadinessReport, verificationDossier); permissionRehearsal and faultLab stay `wired:false / not_run`. |
| Overall `pass` | Still **unreachable** via current wiring (ownerReadinessReport remains NO-GO) — unchanged by w647. |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; 0 real qualification days; **no GO**; not a release qualification. |
| **W646-O2 (UI copy)** | **Explicitly NOT fixed** — `apps/local-runtime/src/v3-client.js` still says “Passed — lifecycle evidence gate only” / panel intro names only lifecycle + qualification state. Separate UI-copy follow-up, owned elsewhere; not in this branch. |
| Full suite / R01 | Full `npm test` not run; R01 manifest / ledger / CP / README intentionally untouched. |

---

## 6. W646-O2 follow-up note (documented, untouched)

W646-O2 (pre-existing, not introduced by w645/w646): `apps/local-runtime/src/v3-client.js` around `:18347` returns `'Passed — lifecycle evidence gate only'` for top-level `pass` and the panel intro (~`:18440`) names only persisted lifecycle runs and qualification state. Now that the dossier is one of three wired cores (and with W646-O1 fixed), the copy should describe the three-core qualification-evidence surface instead. Latent today because overall `pass` is unreachable, but unfixed here by instruction. Recorded in the audit addendum (§8) as the open adjacent Low.
