# V10 QA-01 / SW-357-F2 — independent audit of the w645 verificationDossier wiring

> **Status:** **INDEPENDENT_VALIDATED_WITH_FINDINGS · FIXTURE_TESTED** — **PASS_WITH_FINDINGS** (no blocking defect found; one Low accepted-behaviour observation **W646-O1**, one adjacent pre-existing UI-copy note **W646-O2**). New audit suite **13/13 pass**; w645 suite **7/7**, w564/w625 suite **14/14**, pure dossier core **16/16**, qualification runtime/fixes/independent/UI **37/37**, ledger + validation **17/17** — **104/104 targeted, keychain-free tests pass**. **Not a release qualification; no QA-01/R02/C4/R04/R05/R07 acceptance; 0 real qualification days; NO GO.**
> **Task:** `QA01-DOSSIER-INDEPENDENT-AUDIT` (w646) · **Branch:** `swarm/v10-qa01-dossier-audit` · **Base / HEAD:** `9de5fe03bfeefaa66432d897538f6b1de02c0e8a` (w645) · **Worktree:** `.worktrees/worker-646-dossier-wiring-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS
> **Under test (read-only, byte-identical):** `apps/local-runtime/src/v7QualificationWiring.js` (57,855 B / 1,241 lines / SHA-256 `110e61c951f0139924e05b88f1a67078a10fc0edf4030746e572ddc05856ba91`), the existing route registration in `apps/local-runtime/src/app.js` (1,003,917 B / 16,284 lines / SHA-256 `bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51`), and the pure `packages/shall-product/src/verificationDossier.js` (67,953 B / 1,691 lines / SHA-256 `6e03afe55c12bbe2e70fd0e3046e5b1da906722f0bf47cfc171593416a2e39d2`). No product, existing test, ledger, R01 manifest or UI file was edited.
> **Scope rule obeyed:** local-only; no push / PR / merge / remote / Kiorly; no network beyond the gated loopback test identity provider already used by w564; no Keychain / SecureStore / credentials / real data; no full `npm test`.

---

## 1. New files only (3) — zero edits to product or existing tests

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **NEW** — 13 independent `node:test` cases (106,421 B / 1,996 lines). Own fixtures, own clock, own sentinels, own invariant checker; imports the production wiring + pure core unmodified. |
| `docs/implementation/workstreams/v10-qa01-verification-dossier-wiring-independent-audit.md` | **NEW** — this audit record. |
| `reports/evidence/v10-qa01-verification-dossier-wiring-independent-audit-2026-12-24.json` | **NEW** — machine-readable verdict, hashes, checks, findings, verification and limits. |

Not edited: `apps/local-runtime/src/v7QualificationWiring.js`, `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`, `packages/shall-product/src/verificationDossier.js`, `apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js`, `apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js`, the w645 doc, ledger/CP/README/R01. No dependency, worktree or branch change; no merge/rebase/push; commit is local only.

---

## 2. Method — independent fixtures and an invariant checker

The audit does **not** import or reuse any w645 fixture/helper/constant. Its own synthetic clock is `2026-12-23T09:00:00.000Z` with `predeclaredAt` `08:30Z`, candidate `builtAt` `08:35Z`, evidence `08:40Z`, attestation `08:45Z`. Its own sentinels carry the `W646_*_SENTINEL` prefix plus secret-shaped values (`sk-…`, `ghp_…`, `AKIA…`, `-----BEGIN W646-PRIVATE KEY-----…`, `Bearer …`) planted in candidate/evidence/attestation/defect/finding/gate prose and scope/ids. Its own scope id, candidate, build, plan and candidate/evidence/attestation records are built through the pure `predeclareVerificationDossierPlan` / `evaluateVerificationDossier` APIs only.

Every state is checked by one `assertBundleInvariants(...)` helper that independently re-derives:

- top-level key set; `readOnly:true` / `autoApply:false` / scope; status enum; sorted-unique known `statusReasons`;
- lifecycle `summary` arithmetic, per-run verdict enums, evidenceGate status from the run verdicts and omission rule;
- exact pure-core `sizes` for all five cores (10 evidenceGate domains / 7 binding fields / 2 verdicts; 10 dossier areas / 3 verdicts; owner capabilities + default 14 days + 3 verdicts; 68 permissionRehearsal scenarios; 9 faultLab scenarios / 9 invariants / 31 critical criteria computed from `getFaultLabCatalog()`);
- the `verificationDossier` section ↔ `cores[verificationDossier]` equality (wired/status/statusReasons/reportStatus/verdict/inputDigest/planDigest/reportDigest/blockerCount/pendingCount/counts/corruptionReason/evaluationErrorCode);
- dossier status mapping: `not_run` ⇒ unwired+null report+`no_verification_dossier_input`; embedded report ⇒ wired+verified report summary; `pass` iff report `status:'verified'` + `verdict:'GO'` + zero blockers/pending + all scopes verified/GO + all areas verified; LIMITED/pending/blocked map to `blocked` with the fixed reason; corrupt input ⇒ blocked+unwired+report null+fixed `corruptionReason`+single fixed reason; digest-matched-but-plan/record-invalid keeps `inputIntegrityVerified:true`;
- compact report exact key set, safe code regex/sort, all 23 counts integers, `kiorlyAccessAuthorized:false`, `reportVerified:true`, report `evaluatedAt` equal to the injected clock;
- the `ownerReadiness` section ↔ `cores[ownerReadinessReport]` equality and verdict↔status↔reason mapping;
- aggregate status recomputed independently from the three wired cores (`not_run` only when none evaluated; `pass` only when all three evaluated and pass; otherwise `blocked`), and top-level `statusReasons` equal to the sorted union of the three core reason lists (with `wired_cores_incomplete` only if empty);
- exact `provenance` (including `requestReads:[]`, `maxRuns:50`, dossier key/schema/digest marker, injected clock), `limitations` deep-equal to the exported list + content checks (three wired cores, two unwired cores, no producer, unkeyed SHA-256), and five `gaps` entries.

Techniques: in-memory + temp-file SQLite, real `createV7QualificationEvidenceReader`, real framework-free route handler, real `createApp` with the gated loopback IdP; String JSON surgery for duplicate-key/`__proto__` raw text; a `Proxy` request that throws if any field beyond `method`/`authContext` is read; a `prepare()`-recording db proxy (every statement must start with `SELECT`); a dossier-SELECT that throws (contained `state_unreadable`); table-diff around a real HTTP GET; deterministic 400-iteration mutation fuzz in the exploratory pass (no crash, no bad pass). No wall clock, randomness or network input is used.

---

## 3. Assigned checks → independent result

| # | Assigned check | Result | Audit test |
|---|---|---|---|
| V1 | Persisted `v7.qualification.dossier.v1` input schema + digest validation | **PASS** — exact 10-key whitelist; required-key/type/schema/version checks; sha256 lowercase hex format; independent `sha256(canonicalJson(payload without digest))` recomputation matches; order-independent; digest field excluded from its own input; every edit changes the digest. | T1/T2/T3/T4 |
| V2 | Absent → `not_run` / `wired:false` | **PASS** — `verificationDossier{status:'not_run',wired:false,report:null,reportStatus:null,verdict:null,corruptionReason:null}`, `statePresent:false`, top-level `not_run` with the three honest reasons; lookalike keys (`v7.qualification.dossier.v10`, `v7.qualification.dossier.v1.backup`) ignored; no row seeded/repaired; repeated reads identical; reader arguments ignored. | T1 |
| V3 | Corrupt → blocked / no repair | **PASS** — 50+ tamper/corruption cases all `blocked`+`wired:false`+`report:null`+fixed `corruptionReason`; row byte-identical after two reads; deterministic; raw bundle text/error messages/unknown content never echoed; no global prototype pollution; `state_unreadable` contained to the dossier core without taking down the other cores. | T4/T9/T7 |
| V4 | Valid sealed synthetic bundle → pure evaluate + sanitized response | **PASS** — pure `evaluateVerificationDossier({...},{now:T_NOW})` = `verified`/`GO`; reader = wired true / `pass` / reportStatus verified / verdict GO; wiring compact report deep-equals the independent pure-report projection and its digest; `reportVerified:true`; `kiorlyAccessAuthorized:false`; no candidate/evidence/attestation/defect/finding/gate/scope/dossier prose or secret-shaped sentinel in the serialized response; report has exactly 14 documented keys and counts exactly 23 documented keys. | T2/T6 |
| V5 | Overall pass requires all three wired cores pass/evaluated | **PASS (static + invariant + combinations)** — valid GO dossier alone ⇒ overall `blocked` with `['no_lifecycle_runs','no_qualification_plans']`; with lifecycle run + qualification plan, all three cores `wired:true` (evidenceGate blocked, ownerReadiness blocked NO-GO, dossier pass) and overall stays blocked with `['lifecycle_evidence_blocked','owner_readiness_no_go']`; switching the dossier to LIMITED adds its reason and stays blocked. Source check confirms the pass return is the conjunction of three `evaluated && status==='pass'` clauses. **Limitation L3 below: the pass branch is unreachable via the current wiring because ownerReadinessReport is always NO-GO.** | T2/T8/T11/T12 |
| V6 | No request inputs | **PASS** — handler `Proxy` records only `authContext` and `method` reads (all other fields would throw); `readEvidence` called with `arguments.length===0`; query/header/body spoof on the real route returns the identical evidence bundle and cannot change status/verdict/digest/clock; signed-in owner GET only; reader ignores arguments. | T10/T11 |
| V7 | Owner-only 401/403/405 | **PASS** — handler: null/undefined/invalid/api/session-mismatch/revoked contexts → 401; verified non-owner GET and POST → 403 before the method branch; owner GET → 200; owner POST/PUT/PATCH/DELETE/OPTIONS/HEAD/TRACE → 405 with `allow: GET` + `cache-control: no-store`; no reader call before owner+GET. Real app: anonymous 401, second-account 403 for GET and POST, owner POST 405, `?_method=GET` + `x-http-method-override: GET` POST still 405, owner HEAD 405; self-asserted identity headers rejected 400 by the existing guard. | T10/T11 |
| V8 | Read-only no DB writes | **PASS for qualification state** — every reader SQL starts with `SELECT`; no `INSERT/UPDATE/DELETE/REPLACE/CREATE/ALTER/DROP/PRAGMA/ATTACH/VACUUM`; `workforce_settings` byte-identical across absent/GO/corrupt states and across HTTP GET/405; direct reader `total_changes()` delta 0. Real HTTP GET observed the **existing auth middleware touch** of `shall_account_sessions.last_seen_at`/`idle_expires_at` (one row); every other table byte-identical. See O4. | T1/T2/T4/T8/T11/T12 |
| V9 | Sanitized report excludes prose/sentinels | **PASS** — all 30 planted sentinels (covering 5 secret-shaped fragments) absent from GO/limited/pending/blocked/corrupt responses and from duplicate-key responses; report key set exact; only sorted unique regex-safe blocker/pending codes and integer counts/digests/enums escape; no `dossierId`, candidate, scopes, evidence, attestations, defects, prior records, kiorly block or boundary. | T2/T5/T6 |
| V10 | Bypasses/tamper — digest recompute with malformed plan, mixed digest/plan swaps, duplicate keys/malformed JSON, extra keys/prototype pollution | **PASS with observation O1** — resealed malformed plan ⇒ `plan_invalid` + pure error code; resealed plan-digest tamper ⇒ `plan_invalid`; mixed valid plan without reseal ⇒ `input_digest_mismatch`; resealed plan with unknown-scope records ⇒ `evaluate_failed` + `unknown-scope`; duplicate evidence ids ⇒ `duplicate-id`; future plan/candidate; missing/extra/wrong-type top-level keys; every missing required key; malformed/absent/uppercase/numeric-object digest; top-level and nested `__proto__` keys rejected with no prototype pollution; nested unknown keys rejected after reseal (`plan_invalid` or `evaluate_failed`, `verificationDossier/invalid-input`). Duplicate raw JSON keys are accepted last-wins — **O1**, no digest/verdict bypass found. | T4/T5/T7 |
| V11 | Evidence with secret-shaped sentinels | **PASS** — secret-shaped values in evidence notes, attestation signature/notes, defect/gate/finding fields, scope/id/label fields; none appears in any response. | T2/T6 |
| V12 | Query/body/header spoof, non-owner POST | **PASS** — spoof query (`status`, `verdict`, `verificationDossier`, `dossierId`, encoded `dossierInput`, `now`, `maxRuns`), spoof headers (`x-verification-dossier-verdict`, `x-dossier-status`, `x-qualification-status`) and owner POST bodies cannot alter the response; non-owner POST 403 before 405; anonymous POST 401; owner POST 405. | T10/T11 |
| V13 | Crafted report that passes overall wrongly | **PASS** — 12 non-GO near-GO variants (missing attestation, critical/high open defect, prior NO-GO gate, unresolved high prior finding, failed evidence, binding mismatch, non-independent attestation, empty evidence, limited scope, mixed limited scope) all map to pure `status`/`verdict` and never to pass; wiring summary deep-equals the pure report projection each time; overall stays blocked in every one. | T6/T8 |
| V14 | Lifecycle + owner + dossier combinations | **PASS** — real lifecycle run + real v7.1 qualification plan + valid sealed synthetic dossier GO ⇒ three wired cores, statuses `blocked`/`blocked`/`pass`, overall blocked, sorted reasons `['lifecycle_evidence_blocked','owner_readiness_no_go']`; dossier LIMITED adds `verification_dossier_limited`; permissionRehearsal/faultLab stay `wired:false,status:'not_run'`. | T11 |
| V15 | Status reason consistency | **PASS** — top-level reasons equal the independently recomputed sorted union for absent/GO/limited/pending/blocked/corrupt and three-source combinations; `not_run` only when all three unevaluated; reasons sorted/unique/known; no `status:'pass'` with any non-pass or unevaluated wired core. | T8/T11 + all invariant checks |
| V16 | Provenance / limitations / core counts | **PASS** — exact provenance object (`store`, prefix, keys/schemas, unkeyed digest marker, injected clock, `requestReads:[]`, `maxRuns:50`, `evaluatedAt`); `limitations` deep-equals the 12-line exported constant and contains the three-core/two-unwired/no-producer/unkeyed statements; `gaps` = 5 fixed lines; core sizes equal the pure-core declarations (incl. 68 / 9 / 9 / 31 / 10 / 7 / 16 / 3 etc. computed from imports). | T8/T12 + all invariant checks |


---

## 4. Findings

### W646-O1 — **Low / observation (non-blocking): duplicate raw JSON member names are accepted last-wins; shadowed bytes are not covered by the digest**

- **Location:** `apps/local-runtime/src/v7QualificationWiring.js:554` — `bundle = JSON.parse(row.value_json)` (then `:560-580` key/type checks, `:582-592` digest). There is no duplicate-member-name rejection before or after `JSON.parse`.
- **Actual:** raw text such as `{"schema":"<wrong>","schema":"shall.v7QualificationDossierInput.v1", …}` or `{"plan":<malformed>, "plan":<valid sealed>, "<original digest>": …}` parses to the **last** value and is accepted (`status:'pass'` for the GO fixture). A digest field appearing twice also resolves last-wins: wrong-last ⇒ `input_digest_mismatch`; valid-last ⇒ accepted.
- **Expected (strictness claim):** the `strict` input contract could reject ambiguous JSON with duplicate member names before evaluating; the digest is over the decoded canonical object, so the first/shadowed member text is outside the integrity digest.
- **Why it is Low and not a bypass:** every check (schema, plan validation, digest, evaluation) runs on the same decoded last-wins object; there is no second parser to disagree with. Wrong-last digest, malformed-last plan, or a valid-plan-first/malformed-plan-last swap all fail (digest mismatch / plan invalid / no report); no verdict flip to `pass` was found. It is an acceptance-strictness/representation observation, not a security defect. Evidence: audit T5 (`W646 duplicate raw JSON keys …`).
- **Optional hardening:** parse with a duplicate-key-rejecting scanner (or a JSON reviver that detects repeated own names) before schema/digest; until then document that input strictness is on the decoded object, not the raw bytes.

### W646-O2 — **Low / adjacent, pre-existing (not introduced by w645): UI status label still says “lifecycle evidence gate only”**

- **Location:** `apps/local-runtime/src/v3-client.js:18347` (`if (status === 'pass') return 'Passed — lifecycle evidence gate only';`), rendered at `:18409`; the panel intro at `:18440` names only “persisted lifecycle runs and persisted qualification state” and not the dossier.
- **Actual vs expected:** after w645 the top-level `status` is the three-wired-core aggregate (`v7QualificationWiring.js:657-681`), so a future overall `pass` would paint “Passed — lifecycle evidence gate only”. Expected copy: a three-core / qualification-evidence label (or the per-core list already available in `cores[]`). Latent today because overall `pass` is unreachable (L3) and the w645 doc explicitly records that no dedicated dossier UI exists; `v3-client.js` was not changed by w645. Not counted as a w645 wiring defect; lead/UI follow-up only.

### Notes that are not defects (kept for the integrator)

- **O3 (shape nit):** `cores[evidenceGate]` has no `statusReasons` field while `cores[verificationDossier]` and `cores[ownerReadinessReport]` do. This is the unchanged w564 evidenceGate descriptor; top-level `statusReasons` is the correct sorted union and per-run blocker codes are present. Not a w645 regression.
- **O4 (read-only precision):** a real HTTP owner GET performs the existing auth middleware's `shall_account_sessions.last_seen_at`/`idle_expires_at` touch (one row). It never changes `workforce_settings`, lifecycle, qualification or dossier rows; a direct `createV7QualificationEvidenceReader()()` call has `total_changes()` delta 0 and every reader SQL is a `SELECT`. “No DB writes” here means no qualification/dossier writes.
- **L3 (unreachable pass branch):** `evaluateOwnerReadiness` (`v7QualificationWiring.js:292-418`) composes only `{reportId, asOf, elapsedQualificationDays, defects, limitations}` — the pure `composeOwnerReadinessReport` then marks build/tests/help/performance/scopeVerdicts/etc. missing and returns `NO-GO`. An executed combination (lifecycle run + real plan + GO dossier) proves the owner core is still `blocked`/`NO-GO`, so overall `pass` cannot be produced by the current wiring. This matches the w645 doc (“There are still no real persisted inputs that make all three pass today”); the three-pass condition is validated by source + invariant derivation, not by a live pass response.
- **Trust boundary:** the digest is **unkeyed** and the pure core verifies no signatures; a local writer who can rewrite `v7.qualification.dossier.v1` and recompute the SHA-256 is not detected. This is documented in the limitations and is not a new finding.

---

## 5. Remaining limits / explicitly NOT claimed

| Item | State |
|---|---|
| Dossier input producer | **None** — no write route, UI, scheduler or CLI seeds `v7.qualification.dossier.v1`; only tests seed temp/in-memory DBs. Absent default stays `not_run`. |
| Digest/signature | **Unkeyed SHA-256 canonical JSON** of the decoded object; no signature verification; a local writer who rewrites + recomputes is not detected. |
| `permissionRehearsal` / `faultLab` | **Not wired** — `wired:false,status:'not_run'`; 68 scenarios / 9 scenarios / 9 invariants / 31 critical criteria are only declared. |
| Core coverage | **3 of 5** pure cores wired (evidenceGate, ownerReadinessReport, verificationDossier). SW-357-F2 remains **PARTIAL**. |
| Overall `pass` | **Unreachable** through the current wiring because ownerReadinessReport is always `NO-GO` (L3). |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; **0 real qualification days**; **no GO**; nothing here is a release qualification. |
| Real data / device / Kiorly | None. Synthetic fixtures + injected clock only; Kiorly never authorized (`kiorlyAccessAuthorized:false`). |
| Dedicated dossier UI | None; panel renders the dossier core generically from `cores[]`; stale copy label (O2). |
| Full suite / R01 | Full `npm test` not run (Keychain stop); R01 manifest intentionally not refreshed; ledger/CP/README may still say 2/5 wired. Ledger + validation tests ran 17/17 pass at this base. |
| Duplicate JSON members | Accepted last-wins (O1); strictness is on the decoded object. |

---

## 6. Verification — targeted, keychain-free only

All commands were run from this worktree. No full `npm test`, no workspace-wide test, no Keychain/SecureStore/credentials test, no external network (only the loopback test IdP).

| Command (from `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **13 tests · 13 pass · 0 fail** |
| `node --test test/v10-qa01-verification-dossier-wiring.test.js` | **7 tests · 7 pass · 0 fail** (w645 suite) |
| `node --test test/v10-qa01-qualification-evidence-wiring.test.js` | **14 tests · 14 pass · 0 fail** (w564/w625 suite) |
| `node --test ../../packages/shall-product/test/verificationDossier.test.js` | **16 tests · 16 pass · 0 fail** (pure core) |
| `node --test test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js test/v7-p012-qualification-ui.test.js` | **37 tests · 37 pass · 0 fail** (9 + 5 + 17 + 6; w645's adjacent qualification set) |
| `node --test test/v10-high-findings-ledger.test.js test/v10-high-findings-ledger-validation.test.js` | **17 tests · 17 pass · 0 fail** (7 + 10) |
| **Total targeted** | **104 tests · 104 pass · 0 fail · 0 skipped** |

The 13 audit test names:

1. `W646 absent dossier row: not_run/unwired, report null, no row seeded, lookalike keys ignored, reader issues SELECT-only SQL`
2. `W646 valid sealed synthetic GO bundle: pure evaluate -> wired true/pass, compact verified report matches the pure projection, overall stays blocked; sanitized and read-only`
3. `W646 digestV7QualificationDossierInput equals an independent sha256(canonicalJson(payload)) without digest, is order-independent and changes on every content edit`
4. `W646 tamper/corruption matrix: malformed JSON, schema drift, missing keys/types, digest tamper, recomputed malformed plan, duplicate ids, unknown scope, future records and prototype keys are all blocked/unwired with a safe reason and no repair`
5. `W646 duplicate raw JSON keys are silently accepted last-wins (observation W646-O1) and cannot bypass the digest, plan or verdict checks`
6. `W646 mapping: LIMITED, pending, blocked and crafted near-GO bundles never map to pass; the wiring summary equals the pure report projection in every case`
7. `W646 strict nested keys: adding an unknown key to plan/candidate/evidence/check/attestation/defect/finding/gate after resealing still blocks with a safe pure error code`
8. `W646 status/reason/provenance/limitations/core-count consistency across absent, GO, limited, pending, blocked and corrupt dossier states`
9. `W646 dossier SELECT failure: contained to verificationDossier as blocked/unwired statePresent:false corruptionReason state_unreadable, other cores unaffected`
10. `W646 handler: missing/invalid/revoked auth is 401; verified non-owner GET and POST are 403; owner GET only; all other owner methods 405 + Allow GET; only method+authContext are read and readEvidence receives zero args`
11. `W646 real createApp route: anonymous 401, verified non-owner 403 (GET and POST), owner POST 405 Allow GET, spoofed query/header/body ignored, seeded GO dossier wired true/pass over HTTP, direct reader equality, no qualification DB writes (only the auth session touch)`
12. `W646 real createApp combinations: lifecycle run + qualification plan + dossier GO/limited => all three wired with expected statuses/reasons, overall stays blocked; the three-core pass branch is unreachable while owner readiness is NO-GO`
13. `W646 static contract: strict key list, aggregator requires three evaluated passes, dossier SQL is SELECT-only, no request-field reads, no write SQL/fetch/fs/child_process`

An exploratory deterministic mutation pass (400 structural mutations of a valid bundle; not committed) produced no crash and no `pass` without wired+verified+GO.

---

## 7. Verdict

**PASS_WITH_FINDINGS** — the w645 `verificationDossier` wiring correctly validates the single persisted `v7.qualification.dossier.v1` bundle (strict schema + sealed plan + canonical SHA-256 digest), maps absent/corrupt/limited/pending/blocked honestly, wires `wired:true` only for a verified pure report, keeps the route owner-only/GET-only/read-only/no-request-inputs, requires all three wired cores to pass for an overall pass, and sanitizes prose/sentinels out of the response. **No blocking or security defect was found.** Two Low observations: **W646-O1** (duplicate JSON member names accepted last-wins; strictness is on the decoded object; no bypass) and adjacent pre-existing **W646-O2** (UI “lifecycle evidence gate only” copy). All limitations in §5 remain; **no GO**.

---

## 8. Addendum (w647, 2026-12-24) — W646-O1 FIXED; W646-O2 still open

> **Status:** **W646-O1 FIXED_LOCALLY · FIXTURE_TESTED** · **Task:** `QA01-DOSSIER-O1-FIX` · **Branch:** `swarm/v10-qa01-dossier-o1-fix` · **Base:** `c21bfa815f83aa37f157048f69006c084ba719b6` · **Worktree:** `.worktrees/worker-647-dossier-o1-fix` · local commit only (no push/PR/merge). Full record: `docs/implementation/workstreams/v10-qa01-dossier-o1-fix.md`.

**This addendum supersedes only the W646-O1 finding text in §4 and the “Duplicate JSON members” row of §5**; the original w646 audit content above is kept as the historical record. **W646-O2 is untouched** (separate UI-copy follow-up in `apps/local-runtime/src/v3-client.js`).

### Change

- `apps/local-runtime/src/v7QualificationWiring.js`: new exported `scanV7QualificationDossierInputJson(text)` — a bounded one-pass, explicit-stack (no recursion) raw JSON scanner that decodes member names and reports `'ok' | 'duplicate' | 'malformed'`. The dossier reader calls it on the exact persisted `row.value_json` **before** `JSON.parse`:
  - `'duplicate'` ⇒ `blocked(present, 'input_duplicate_member', 'verification_dossier_unreadable')` — `wired:false`, `report:null`, `reportStatus:null`, `verdict:null`, `inputDigest:null`, `inputIntegrityVerified:false`, `evaluationErrorCode:null`, row untouched, no echo;
  - `'malformed'` is not trusted to reject: it falls through to `JSON.parse`, whose throw keeps the existing **`input_parse`** reason (malformed wins over duplicate-looking text);
  - `'ok'` ⇒ the unchanged schema → digest → sealed-plan → pure-evaluation path.
- Detection covers duplicate object member names at **any nesting depth** (including objects inside arrays and nested `plan.scopes` / `evidence[].checks` records), **escaped spellings** that decode to the same name (`"\u0070lan"` = `"plan"`, `"\ud83d\ude00"` = `😀`), and duplicates of `__proto__` without prototype pollution (names are only `Set` members, never assigned onto an object). Duplicate-looking text inside a string value is data, not a member. Valid JSON is never rejected: duplicate-free / single-escaped-name bundles still evaluate `wired:true / pass`.
- New safe fixed reason `input_duplicate_member` added to the audit `DOSSIER_CORRUPTION_REASONS` allow-list (mapped to `verification_dossier_unreadable`); the one limitation line mentioning the dossier now records the raw duplicate-member rejection.
- `apps/local-runtime/test/v10-qa01-dossier-o1-fix.test.js` NEW (5 tests): scanner acceptance/rejection + malformed separation + reader fail-closed/no-echo/no-repair/no-pollution + static scan-before-parse order.
- `apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js`: **T5 rewritten** from the O1 “last-wins accepted” characterization to fixed blocked behaviour for duplicate plan/schema/digest (both orders), escaped names, nested scope/check/array-element duplicates and arbitrary/`__proto__` duplicate names, plus the valid control; **T4** duplicate-digest case expectation is now `input_duplicate_member`. **Still 13 tests.** Other audit cases unchanged.
- `apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js`: 4 duplicate-member subcases added to the existing corrupt-input matrix (top level, escaped name, nested scope member, malformed+duplicate ⇒ `input_parse`); **still 7 tests.**

### Verification (this worktree, targeted + keychain-free)

| Suite | Result |
|---|---|
| `test/v10-qa01-dossier-o1-fix.test.js` (new focused) | **5/5 pass** |
| `test/v10-qa01-verification-dossier-wiring.test.js` (w645) | **7/7 pass** |
| `test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` (w646) | **13/13 pass** |
| `test/v10-qa01-qualification-evidence-wiring.test.js` (w564/w625) | **14/14 pass** |
| `packages/shall-product/test/verificationDossier.test.js` (pure core) | **16/16 pass** |
| `test/v7-p012-qualification-runtime.test.js` + `-fixes` + `-runtime-independent` + `-ui` | **37/37 pass** |
| `test/v10-high-findings-ledger.test.js` + `-ledger-validation` | **17/17 pass** |
| **Total targeted** | **109/109 pass, 0 fail, 0 skipped** |

### Remaining limits (unchanged)

No dossier producer route/UI; unkeyed SHA-256 digest (a local writer who rewrites + recomputes is not detected); **3/5 cores wired** (`permissionRehearsal`, `faultLab` not wired); overall `pass` unreachable while owner readiness is NO-GO; **no QA-01 / R02 / C4 / R04 / R05 / R07 acceptance; 0 real qualification days; no GO**. Full `npm test` not run; ledger / CP / README / R01 not touched. **W646-O2 (UI “lifecycle evidence gate only” copy) remains a separate, unfixed follow-up.**
