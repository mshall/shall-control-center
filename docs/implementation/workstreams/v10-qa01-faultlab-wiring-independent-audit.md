# V10 QA-01 / SW-357-F2 — independent audit of the w652 faultLab wiring (fifth core, `v7.qualification.faultLab.v1`)

> **Status:** **INDEPENDENT_VALIDATED · FIXTURE_TESTED — PASS** (no blocking or non-blocking defect found; one non-defect hardening observation **W653-O1**). New audit suite **14/14 pass**; **250 targeted keychain-free tests: 249 pass, 0 fail, 1 skipped** (the pre-existing opt-in live Chromium Help rerun). **5/5 cores read-only wired; no live fault evidence; 0 real qualification days; no QA-01/R02/C4/R04/R05/R07 acceptance; no GO; not a release qualification.**
> **Task:** `QA01-FAULTLAB-INDEPENDENT-AUDIT` (w653) · **Branch:** `swarm/v10-qa01-faultlab-audit` · **Base / HEAD (under test):** `a561b246edabc8b4bef5f6b77b20e023ef999f31` (QA train 5/5 cores) · **Worktree:** `.worktrees/worker-653-faultlab-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS
> **Under test (read-only, byte-identical):** `apps/local-runtime/src/v7QualificationWiring.js` (121,004 B / 2,564 lines / SHA-256 `2df693fbc60ae40de6b25cf407b425257b88b96cc8e1d5479c470cd6bbd26ab4`), the pre-existing route registration in `apps/local-runtime/src/app.js` (1,003,917 B / 16,284 lines / `bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51`), pure `packages/shall-product/src/faultLab.js` (53,184 B / 1,386 lines / `e1eb4ddaa0addd4579de0954ae8a89979971ea5907f93e1bdc2c735e2c5d37fe`), `apps/local-runtime/src/v3-client.js` (2,831,781 B / 33,241 lines / `742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20`), the w652 suite `apps/local-runtime/test/v10-qa01-faultlab-wiring.test.js` (44,590 B / 1,063 lines / `0e6961106fd03645a08cdcac05701ff70db4b7b4556ae297a4e3e3180f201246`), and the w652 H08 pin refresh evidence `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` (108,044 B / 2,233 lines / `e1eb1f194a9c282abc7bd8379297c7f9871bfdfac6a90e87e35558a0d4fca8c1`).
> **Scope rule obeyed:** local-only; no push / PR / merge / remote / Kiorly; no product or existing-test edits; no Keychain / SecureStore / credentials / real data; no external network (only the gated loopback test identity provider on an ephemeral 127.0.0.1 port for the real-app route check); no full `npm test`; no injected fault executed.

---

## 1. New files only (3) — zero edits to product or existing tests

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-qa01-faultlab-wiring-independent-audit.test.js` | **NEW** — 14 independent `node:test` cases (127,090 B / 2,561 lines). Own clock, own fixtures, own sentinels, own canonical-JSON digest and own invariant checker; imports the production wiring + pure core unmodified. |
| `docs/implementation/workstreams/v10-qa01-faultlab-wiring-independent-audit.md` | **NEW** — this audit record. |
| `reports/evidence/v10-qa01-faultlab-wiring-independent-audit-2026-12-24.json` | **NEW** — machine-readable verdict, hashes, checks, observations, verification and limits. |

Not edited: `apps/local-runtime/src/v7QualificationWiring.js`, `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`, `packages/shall-product/src/faultLab.js`, the w652 test suite, the w649/w650/w651, w645–w648, w564/w625 suites, `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`, ledger / CP / README / R01. No dependency, worktree or branch change; no merge/rebase/push; the commit is local only.

---

## 2. Method — independent fixtures, digest and derived invariant checker

The audit imports only production exports. It does **not** reuse any w652 fixture, helper or constant. Its own injected clock is `2026-12-24T07:15:00.000Z` (plan at `07:00:00Z`); its own sentinels carry the `W653-…` prefix, including secret-shaped `sk-…`, `ghp_…`, `AKIA…`, PEM and `Bearer …` values. Its bundle digest is an independent recursive canonical-JSON implementation:

```
sha256( canonicalJson( { ...bundle minus top-level digest } ) )
```

One invariant helper independently re-derives, for every response: faultLab section key set / source key set, section↔descriptor agreement (wired, status, statusReasons, reportStatus, verdict, input/plan/report digests, counts, blocker counts/codes, coverage fields, corruption/evaluation codes), compact-report key set (29) and count key set (16), catalog counts (9 scenarios / 9 invariants / 31 critical criteria), core `sizes` (9/9/31), limitations deep-equal to the exported list, five gaps, provenance markers, and the five-core overall status + sorted-union reasons from the five sections.

The suite (`14 tests`) covers:

- **T1** — static contract: exact 6-key top-level allowlist (all required), key/schema/version, sealed catalog 9/9/31 all-critical + distinct ids, only three pure-input fields forwarded, `evaluateFaultLabRun(pureInput,{ now: nowMs })` called twice (evaluation + replay), `validateFaultLabPlan`, `verifyFaultLabReport`, `verifyFaultLabReportIntegrity`, coverage gate guards, **scanner reuse count 3** and faultLab scan-before-parse, no injection/runner/predeclare calls, only `node:crypto` import, no write SQL/network/process/file API, only `method` + `authContext` read (no request-field read), one unchanged `app.js` registration, state key mentioned only in the wiring + v3-client, **v3-client five-core copy + 742697b4… / 2,831,781 B / 33,241 lines**, `pinRefreshW652` evidence and retained historical `pinRefreshW649`.
- **T2** — absent exact row plus 7 lookalike keys (`…v1 `, `…v1.bak`, `…v1.extra`, `…v10`, case variants, prefixed): `wired:false / not_run / report:null / no_fault_lab_input`; exact-key SELECT present; every prepared statement SELECT-only; no row seeded/repaired; reader `total_changes()` delta 0.
- **T3** — 21 corrupt persisted values: malformed/empty JSON, scalar/array/null, wrong schema/version, missing/null/array plan, wrong-type arrays, extra top-level key, missing/malformed/uppercase/null digest, post-seal observation/negative-control edits, raw top-level `__proto__`, forged observation verdict field. Every case `wired:false / blocked / report:null`, fixed `corruptionReason` + safe status reason, whitelisted `faultLab/…` error code only, row byte-identical, deterministic, no sentinel echo, no global prototype pollution.
- **T4** — digest contract: independent equals exported; key-order/format independent; 12 content mutations (plan, criteria, facts, evidenceRef, fixtureId, notes, outcome, negative-control fields, extra key) all move it; strict `sha256:<64 lower-hex>`; TypeError on non-objects; post-seal edit `input_digest_mismatch`, reseal passes.
- **T5** — valid sealed full bundle: `wired:true / pass`, full 9/9/31 coverage, report digest == pure report digest at the same clock, `reportVerified:true`, exact 29-report/16-count key sets, sanitized summary (no scenario title/fault description/expectation/scenario id/planId/evidenceRef/fixtureId/notes/brokenFixture/sentinel/prose in response), descriptor agreement, honest sizes, limitations/gaps/provenance, overall blocked with only the four absent-core reasons, read-only byte-identical row, deterministic same-clock, clock-sensitive report digest (`evaluatedAt`, recordedAt), input digest clock-independent.
- **T6** — a different full sealed plan identity (planId/predeclaredAt) and other-key garbage (malformed dossier row, array rehearsal row) do not disturb faultLab; faultLab still passes with its own plan digest.
- **T7** — invented-pass attempts: full plan with no evidence → pure `fail` (no pending verdict exists), violated invariant → criterion failed, declared fail with passing facts → `observation-failed`, negative control whose facts pass → missed, missing negative control → blocked criterion, duplicate observation → `evaluate_failed/duplicate-evidence`, subset plan + full observations → `evaluate_failed/unknown-scenario`, full plan + subset observations → fail, top-level forged verdict/status/wired/report → `input_schema`, per-record forged `ok/status/verdict` → `unknown-field`, invalid outcome → `invalid-outcome`, negative control without `deliberatelyBroken` → `invalid-negative-control`. None maps to pass.
- **T8** — coverage: one-scenario subset → `wired:true, verdict pass, status blocked, fault_lab_incomplete_coverage`, counts 1/3/3/3, missing 8/28/6; 8-scenario subset still covers all 9 invariants → 8/27/9 with missing 1/4/0; dropping the last scenario → 8/26/6 missing 1/5/3; the exact reader subset section cannot satisfy the aggregate helper even with the other four hypothetically passing.
- **T9** — overall gate (pure helper): pass iff all five evaluated+pass with complete rehearsal (68) and faultLab (9/9/31) coverage; each core missing/not_run/blocked/fail blocks; all 18 coverage fields (`coverageComplete`, catalog counts, evaluated counts, missing/unexpected/duplicate counts) block individually with `fault_lab_incomplete_coverage`; a real faultLab pass section satisfies the helper only with full coverage; missing runs blocks; all-not-run stays not_run; rehearsals guard unchanged.
- **T10** — 23 plan-tamper cases with the **bundle digest recomputed** (and plan digest recomputed where relevant): planId edit without plan reseal, string predeclaredAt, empty scenarios, duplicate scenario, unknown scenario, critical/expectation/invariant/title/fault/title/critical-type/criteria-length/scenario-order tamper, plan extra key, missing schema/planId/scenarios, missing/zeroed plan digest, empty plan object, own `__proto__` plan key. Every case `wired:false / blocked / plan_invalid`, safe `faultLab/…` code, `inputDigest` equals the verified bundle digest, `inputIntegrityVerified:true`, report `null`, row untouched, deterministic.
- **T11** — duplicate scanner: plain top-level duplicate, `\u0073chema` escaped duplicate, **last-wins-shadowed duplicate that `JSON.parse` would accept as valid**, nested facts duplicate, negative-control duplicate, plan criterion duplicate, malformed+duplicate, duplicate-like text inside a string value still passes (no false positive), raw top-level `__proto__` → `input_schema` without pollution, nested `__proto__` facts fail closed (never turns a non-passing observation into pass), nested constructor/prototype missing facts fail.
- **T12** — mixed swaps: dossier-shaped and rehearsal-shaped objects under the faultLab key → `input_schema`; valid faultLab bundle under dossier/rehearsal keys does not wire faultLab (wrong-core `input_schema`); a cross-full-plan swap is a legitimately sealed full evaluation of the plan it contains (planDigest follows the plan); observation scenario swap duplicate → `evaluate_failed/duplicate-evidence`; mixed plan/evidence subset → fail + incomplete coverage; digest taken from another bundle → `input_digest_mismatch`.
- **T13** — handler: 11 invalid-auth variants × GET/POST → 401 exact codes, `isOwner` never consulted; non-owner GET/POST/PUT/DELETE → 403 before method handling; owner POST/PUT/PATCH/DELETE/OPTIONS/HEAD/TRACE → 405 + `allow: GET` + `no-store`; truthy non-`true` isOwner → 403; isOwner throw → fixed 500; request `Proxy` reads only `method` + `authContext` and `readEvidence()` receives zero arguments; malformed reader result → 500 `invalidReaderResult`; `state_unavailable` → 503; invalid clock → 500 `invalidConfiguration`; all error bodies fixed/sentinel-free.
- **T14** — real `createApp` route: anonymous 401, verified non-owner 403 (GET+POST), owner non-GET 405 + `Allow: GET`, `_method`/`x-http-method-override` POST still 405, HEAD 405, self-asserted identity headers rejected 400; owner GET 200 with faultLab `wired:true / pass` and overall blocked; spoofed query/header fields ignored (deep-equal evidence); `fetch` trap during owner GET records **0** calls; table diff shows **only** `shall_account_sessions` changed in `last_seen_at`/`idle_expires_at`; all other tables byte-identical (incl. the seeded faultLab row); direct reader equality and no `total_changes()` delta; a real persisted v7.1 qualification plan yields ownerReadinessReport `wired:true / blocked / NO-GO` while faultLab still passes, overall stays blocked with `owner_readiness_no_go`, and the helper still blocks with a real NO-GO owner section + hypothetical other passes.

---

## 3. Assigned checks → independent result

| # | Assigned check | Result | Audit test |
|---|---|---|---|
| V1 | Persisted key/schema/digest/plan/observations/negativeControls contract | **PASS** — key `v7.qualification.faultLab.v1`, schema `shall.v7QualificationFaultLabInput.v1` v1, exact 6-key top-level allowlist (all required), arrays + plan object required, ordered arrays forwarded as the exact three pure-input keys, sealed plan validated, strict `sha256:` bundle digest. | T1/T2/T3/T4 |
| V2 | Absent / corrupt / lookalike keys | **PASS** — exact key only; 7 lookalikes ignored; absent `not_run`/unwired/`report:null`; 21 corrupt cases blocked with fixed safe reasons and `report:null`; no repair; deterministic; row byte-identical. | T2/T3 |
| V3 | Digest recompute with malformed plan; tamper | **PASS** — 23 resealed malformed/tampered plan cases all `plan_invalid` + safe pure error code; post-seal edits `input_digest_mismatch`; extra keys; no bypass. | T4/T10 |
| V4 | observations / negativeControls evaluated by pure core; verify/replay/status/count invariants | **PASS** — wired pass for valid full bundle; report digest == pure report; reportVerified via pure verifier + same-clock replay; 16 counts checked against re-derived tallies; fail/missing/violated/missed/missing-control mapping honest; full 9/9/31 coverage required for pass. | T5/T7/T8 |
| V5 | Duplicate-member scanner reuse | **PASS** — 3 call sites (dossier, rehearsal, faultLab) from one implementation; faultLab scans before parse; plain/escaped/nested/last-wins-shadowed/malformed+duplicate handled; string-valued text is not a false positive. | T1/T11 |
| V6 | Extra keys / prototype pollution / malformed JSON | **PASS** — top-level extra key & raw `__proto__` ⇒ `input_schema`; malformed ⇒ `input_parse`; nested `__proto__`/constructor facts fail closed; no global `Object.prototype` pollution. | T3/T11 |
| V7 | Sanitized summary; secret sentinels / titles / descriptions / evidence refs / fixture ids / planId / prose leakage | **PASS** — all `W653-…` sentinels (incl. `sk-`, `ghp_`, `AKIA`, Bearer, PEM), all 9 scenario titles/fault descriptions, 31 criterion expectations, scenario ids, planId, notes, evidenceRef/fixtureId/brokenFixture absent from the response; compact report has exactly 29 keys and 16 count keys; only safe `faultLab/…` codes escape. | T5/T3/T7 |
| V8 | Invented pass with fail/pending/inconsistent/partial coverage/duplicate criteria | **PASS** — faultLab verdict enum is only `pass`/`fail` (asserted); missing/violated/missed/missing-control/duplicate/forged cases all block; coverage counts derived from the sealed catalog; any single inconsistent/duplicate coverage count blocks the helper; forged status/verdict fields rejected by schema or unknown-field. | T7/T8/T9 |
| V9 | Clock replay determinism; report digest | **PASS** — same clock ⇒ byte-identical evidence; pure report digest == wired report digest; same-clock replay identical; different injected clock changes only clock-dependent fields (`evaluatedAt`, `recordedAt`) and report digest, still pass; input digest clock-independent. | T4/T5 |
| V10 | Mixed bundle swaps | **PASS** — cross-key, cross-plan, mixed observation scenario, sub/full plan-evidence and digest swaps never cross-feed an undeserved pass; only a genuinely sealed plan + matching passing evidence passes. | T6/T12 |
| V11 | Overall pass requires all FIVE cores evaluated + pass with coverage complete | **PASS** — source conjunction + direct helper gating; each core missing/not_run/blocked/fail blocks; all 18 coverage fields and duplicate counts block; real app with ownerReadinessReport NO-GO stays blocked. **Limitation: overall `pass` is unreachable via current persisted wiring.** | T9/T14 |
| V12 | Owner-only GET / no request inputs / spoof | **PASS** — 401/403/405 matrix; only `method`+`authContext` read; `readEvidence()` zero args; query/header/body/override spoof ignored; self-asserted identity header 400. | T13/T14 |
| V13 | Read-only; no injected faults; writes only existing auth session touch | **PASS** — reader statements SELECT-only; `total_changes()` delta 0 around direct reader; real GET changes only `shall_account_sessions.last_seen_at`/`idle_expires_at`; seeded faultLab row byte-identical; `fetch` trap during owner GET records 0 calls; wiring imports only `node:crypto`; no runner/predeclare/record calls. | T5/T14/T1 |
| V14 | Core sizes / limitations / provenance / gaps honest; no unwired core claimed | **PASS** — `sizes` {9,9,31}; section/core coverage counts honest (catalog vs evaluated scope); limitations state all five cores wired/none unwired, faultLab full-catalog coverage, no producer route/UI, unkeyed digest, no fault injected; 5 gaps; provenance faultLab keys/digest marker/coverage/size semantics present. **No defect; one hardening observation W653-O1 (non-reachable).** | T1/T5/T8 |
| V15 | v3-client copy / pins W652 `742697b4…` | **PASS** — hash/bytes/lines match (`742697b4…`, 2,831,781 B, 33,241 lines); five-core id list, five-core pass label + negative label, five-core copy, no "faultLab remains unwired"/"all four"; H08 evidence `pinnedInputs`/`pinRefreshW652` match; historical W649 pin retained. | T1 |
| V16 | Targeted regressions | **PASS** — new audit 14; w652 14; w649/w650/w651 24; w645–w648 31; w564/w625 14; pure faultLab/dossier/rehearsal 52; ledger 7+10 17; Help pins 53 (52 pass/1 skip); qualification runtime 31 ⇒ **250 tests, 249 pass, 0 fail, 1 skipped**. | see §6 |

---

## 4. Findings

**None.** No blocking or non-blocking defect was found. All tamper/bypass attempts produced a blocked state with a fixed safe reason, never a pass.

### W653-O1 — non-defect hardening observation (not a finding): the pure aggregate helper trusts its input status/summary and does not itself require `wired === true`

- **Where:** `apps/local-runtime/src/v7QualificationWiring.js:1845-1855` (`evaluated` checks `isRecord(candidate) && typeof status === 'string' && status !== 'not_run'`, no `wired` check), `:1863-1871` (pass branch uses `status === 'pass'` + coverage but not `wired`).
- **Actual (probe only, hand-built object):** `aggregateQualificationStatus` given four hypothetical passes plus `faultLab: {wired:false, status:'pass', statusReasons:[], report:<full 9/9/31 coverage summary>}` returns `{status:'pass', statusReasons:[]}`.
- **Why it is not a defect:** the helper is a pure status/summary gate consumed only by `createV7QualificationEvidenceReader` with sections produced by the four `evaluate*Wired` functions; those set `wired:true` on every status-`pass` return (`evaluateFaultLabWired` at `:1765-1776` sets `wired: true` and only returns `status: 'pass'` when `passed = verdict === 'pass' && coverage.coverageComplete` at `:1756-1766`). No persisted bundle can produce `wired:false` with `status:'pass'`, and no reader path was found that breaks the pairing. The w652 contract and the UI label use the reader section, not the helper's argument. **Recommendation (optional, no change made):** require `wired === true` inside the helper's own pass branch for defense in depth; no behavioural change for reader output.

### Notes that are not defects

- **Unkeyed digests:** bundle and report digests are unkeyed SHA-256 over canonical JSON; a local writer who rewrites the row and recomputes the digest is not detected (documented limitation; verified). A resealed bundle whose plan identity (planId/predeclaredAt) is well-formed and whose observations satisfy the catalog is a valid new sealed plan/evaluation (T6) — that is the same documented trust boundary, not a bypass.
- **faultLab has no `pending` verdict:** `FAULT_LAB_VERDICTS = ['pass','fail']` (asserted); missing observations map to pure `fail` → wired `verdict:'fail'` blocked with `fault_lab_failed` and complete plan coverage. There is no pending/inconsistent report path to inject: only the derived pure report exists and is replayed byte-identically before it is summarized.
- **Persisted claim only / no live fault run:** a `pass` means the persisted observations and negative controls satisfy the pure event-fact matrix at the injected clock; the route injects no fault, runs no scenario, records no observation and executes no negative control (0 fetch calls during owner GET; static no runner/predeclare/record calls; only `node:crypto` import).
- **No producer:** `v7.qualification.faultLab.v1` appears only in the read wiring and v3-client copy across product source; there is no write route / UI / scheduler / CLI seed for the row.
- **w652 claims verified:** 5/5 cores wired in source/response descriptions, faultLab considered in the five-core aggregate gate, full 9-scenario / 9-invariant / 31-critical-criteria coverage required for a pass, README/ledger/R01 untouched, v3-client pin correct.

---

## 5. Remaining limits / explicitly NOT claimed

| Item | State |
|---|---|
| Core coverage | **5/5 static/read wired** — evidenceGate, ownerReadinessReport, verificationDossier, permissionRehearsal, faultLab. No pure qualification core is left unwired. |
| Fault lab producer | **None** — no write route, UI, scheduler or CLI seeds `v7.qualification.faultLab.v1`; the reader only reads an existing persisted row. A test/fixture must insert it directly. |
| Fault lab meaning | The pure core evaluates caller-supplied persisted observations and negative-control claims only. This route injects no fault, runs no scenario and records no evidence; a pass does not mean a live fault run occurred. |
| Live evidence / qualification days | **No live fault evidence**; **0 real qualification days**; no real qualification was run by this audit. |
| Coverage | A subset plan can be evaluated (`wired:true`, own verdict/counts) but its core status is blocked with `fault_lab_incomplete_coverage`; only full 9/9/31 coverage can pass. |
| Digest trust | Bundle/report digests are unkeyed SHA-256 canonical JSON; report integrity = pure verifier + deterministic replay + count/verdict invariants, not a signature or authorship proof. |
| Overall `pass` | **Unreachable** via current persisted wiring: ownerReadinessReport stays NO-GO because build/provenance/tests/help/performance/scope facts are not persisted (verified with a real persisted v7.1 qualification plan in T14). The five-core pass branch is verified directly as a pure helper. |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; **no GO**; not a release qualification. |
| R01 / ledger / CP | R01 manifest, ledger rows, CP, README, Help source/content and the H08 inventory were not edited; the SW-357-F2 ledger row still describes the older historical wiring state; ledger tests 7+10 still pass. |
| Tests scope | Targeted keychain-free only; no full `npm test`; no Keychain/SecureStore; no live browser; only the gated loopback test identity provider + synthetic in-memory SQLite fixtures. |

---

## 6. Verification — targeted, keychain-free only (from this worktree)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-qa01-faultlab-wiring-independent-audit.test.js` | **14 tests · 14 pass · 0 fail** (NEW audit) |
| `node --test apps/local-runtime/test/v10-qa01-faultlab-wiring.test.js` | **14 tests · 14 pass · 0 fail** (w652 suite) |
| `node --test apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring.test.js apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js apps/local-runtime/test/v10-qa01-rehearsal-coverage-fix.test.js` | **24 tests · 24 pass · 0 fail** (w649 8 + w650 11 + w651 5) |
| `node --test apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js apps/local-runtime/test/v10-qa01-dossier-o1-fix.test.js apps/local-runtime/test/v7-p012-qualification-ui.test.js` | **31 tests · 31 pass · 0 fail** (w645 7 + w646 13 + w647 5 + w648 6) |
| `node --test apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js` | **14 tests · 14 pass · 0 fail** (w564/w625) |
| `node --test apps/local-runtime/test/v7-p012-qualification-runtime.test.js apps/local-runtime/test/v7-p012-qualification-fixes.test.js apps/local-runtime/test/v7-p012-qualification-runtime-independent.test.js` | **31 tests · 31 pass · 0 fail** (9 + 5 + 17) |
| `node --test packages/shall-product/test/faultLab.test.js packages/shall-product/test/verificationDossier.test.js packages/shall-product/test/permissionRehearsal.test.js` | **52 tests · 52 pass · 0 fail** (17 + 16 + 19 pure cores) |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **17 tests · 17 pass · 0 fail** (ledger 7 + 10) |
| `node --test apps/local-runtime/test/v10-help-new-ui-triggers.test.js apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js apps/local-runtime/test/v7-help-pwr-v144.test.js apps/local-runtime/test/v10-help-pwr-v145-independent.test.js apps/local-runtime/test/v10-help-new-ui-content-validation.test.js` | **53 tests · 52 pass · 0 fail · 1 skipped** (pre-existing opt-in live Chromium H08 rerun not run) |
| **Total (deduplicated)** | **250 tests · 249 pass · 0 fail · 1 skipped** |
| `git diff --check` | clean |

No full `npm test`; no Keychain/SecureStore/credential test; no external network; no real accounts or live browser; the real-app route tests use only the gated loopback test identity provider (ephemeral 127.0.0.1 port) and synthetic fixtures. No injected fault, scenario run, observation recording or negative-control execution was performed by the audit.

---

## 7. Verdict

**PASS** — the w652 faultLab fifth-core wiring behaves as claimed for the persisted-input contract, sealed-plan/digest validation, duplicate-member scanning, pure evaluation + same-clock replay verification, full 9-scenario / 9-invariant / 31-critical-criteria coverage gating, sanitized summary, section/descriptor agreement, five-core aggregate gate, owner-only GET/read-only boundary, and the W652 v3-client copy/pins. No bypass, tamper success, invented pass, unfaithful count, or unwired-core overclaim was found. One non-defect hardening observation is recorded as **W653-O1**. **No release qualification; no QA-01/R02/C4/R04/R05/R07 acceptance; no GO.**
