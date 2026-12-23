# V10 QA-01 / SW-357-F2 — independent audit of the w649 permissionRehearsal wiring

> **Status:** **INDEPENDENT_VALIDATED_WITH_FINDINGS · FIXTURE_TESTED** — **PASS_WITH_FINDINGS** (no blocking defect; one Low honest-limits observation **W650-F1**). New audit suite **11/11 pass**; **207 targeted keychain-free tests: 206 pass, 0 fail, 1 skipped** (the pre-existing opt-in live Chromium Help rerun). **4/5 cores wired; not a release qualification; no QA-01/R02/C4/R04/R05/R07 acceptance; 0 real qualification days; no GO.**
> **Task:** `QA01-PERMISSION-REHEARSAL-INDEPENDENT-AUDIT` (w650) · **Branch:** `swarm/v10-qa01-permission-rehearsal-audit` · **Base / HEAD (under test):** `6e43e3742721ddd9830e5e8c3cba61355d4087ee` (w649) · **Worktree:** `.worktrees/worker-650-permission-rehearsal-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS
> **Under test (read-only, byte-identical):** `apps/local-runtime/src/v7QualificationWiring.js` (84,346 B / 1,851 lines / SHA-256 `e0bc1ff0affe60cd8315b997dbf3fb32888377c9575c12de7c0fa84eb5db60bf`), the existing route registration in `apps/local-runtime/src/app.js` (1,003,917 B / 16,284 lines / SHA-256 `bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51`), pure `packages/shall-product/src/permissionRehearsal.js` (50,458 B / 1,219 lines / SHA-256 `48c49cbbacbb1682afae2ca91a8af87b9afcd220841d48aa7c1ad1506398794b`), and the w649 suite `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring.test.js` (47,469 B / 1,051 lines / SHA-256 `88fc2c6c00856315791d3172b5f2f89ed379b40dd6fc62296251b56359957f81`).
> **Scope rule obeyed:** local-only; no push / PR / merge / remote / Kiorly; no Keychain / SecureStore / credentials / real data; no external network (the only socket is the gated loopback test identity provider on an ephemeral 127.0.0.1 port); no full `npm test`.

---

## 1. New files only (3) — zero edits to product or existing tests

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js` | **NEW** — 11 independent `node:test` cases (~104 KB). Own clock, own fixtures, own sentinels, own canonical-JSON digest and invariant checker; imports the production wiring + pure core unmodified. |
| `docs/implementation/workstreams/v10-qa01-permission-rehearsal-wiring-independent-audit.md` | **NEW** — this audit record. |
| `reports/evidence/v10-qa01-permission-rehearsal-wiring-independent-audit-2026-12-24.json` | **NEW** — machine-readable verdict, hashes, checks, finding, verification and limits. |

Not edited: `apps/local-runtime/src/v7QualificationWiring.js`, `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`, `packages/shall-product/src/permissionRehearsal.js`, the w649 test suite, the w645/w646/w647/w648 suites, `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`, ledger / CP / README / R01. No dependency, worktree or branch change; no merge/rebase/push; the commit is local only.

---

## 2. Method — independent fixtures and a derived invariant checker

The audit imports only the production exports. It does **not** reuse any w649 fixture, helper or constant. Its own injected clock is `2026-12-24T05:30:00.000Z`; its own sentinels carry the `W650*` prefix (including secret-shaped `sk-…`, `ghp_…`, `AKIA…`, PEM and `Bearer …` values). Its own bundle digest is computed with an independent recursive canonical-JSON implementation:

```
sha256( canonicalJson( { ...bundle minus top-level digest } ) )
```

The audit suite (`11 tests`) covers:

- **T1** — absent exact row + 7 lookalike keys (`…v10`, `…v1.backup`, `…v1 `, `…v1.extra`, case variants): `not_run`/`wired:false`/`report:null`, exact-key `SELECT ... WHERE key = ?` with `[KEY]`, every prepared SQL is SELECT, no row seeded/repaired/changed.
- **T2** — digest contract: independent recomputation, excludes only own top-level `digest`, order-independent, every content edit (observation, nested note, effects, negative control, live test, authorization/approver/scope, plan, nested plan scenario, extra key) moves it, strict `sha256:<64 hex>`, TypeError on non-object, accepts independent digest, rejects post-seal edit as `input_digest_mismatch`; report digest deterministic and sensitive.
- **T3** — valid sealed bundle → pure `pass`; wiring `wired:true/status:'pass'`, compact report equals the independent pure projection (17 report keys, 12 summary counts, safe sorted codes, live-test scenario-id arrays, replay digest), no sentinel / scenario title / authorization record / planId / observation JSON leaks, honest descriptor `sizes.scenarios:68`, faultLab unwired, limitations/provenance/gaps claims, overall blocked with only the other cores' reasons, read-only + deterministic; omitted plan = full catalog `pass` with `planDigest:null`.
- **T4** — tamper/corruption matrix: malformed JSON, JSON array, wrong schema/version, missing/wrong-type required arrays, `plan:null`, extra top-level key, missing/malformed/mismatched digest, **digest recomputed with malformed plans** (predeclaredAt string, empty scenarios, unknown scenario id, tampered expectation, extra plan key, tampered plan digest), **pure evaluate throw**, plain + `\u`-escaped duplicate member names at top-level / plan scenario / observation effects / authorization approver, **duplicate plan member where last-wins would be valid**, malformed+duplicate ⇒ `input_parse`, raw top-level `__proto__`, nested `__proto__` effects (cannot inject counters/pollute), and a rehearsal-row SELECT throw contained to this core (`state_unreadable`). Every case blocked, `wired:false`, `report:null`, fixed `corruptionReason`, row byte-identical, deterministic, no prototype pollution, no sentinel echo.
- **T5** — mixed bundle swaps: dossier-shaped bundle under the rehearsal key ⇒ `input_schema`; the valid rehearsal bundle under `v7.qualification.dossier.v1` ⇒ dossier `input_schema` while rehearsal still passes; subset plan + full-catalog observations ⇒ `fail`/`unknown_scenario`; full plan + subset observations ⇒ `pending` (67); mixed fail observations after reseal ⇒ `fail`; same-catalog sealed plan swap still evaluates against the catalog.
- **T6** — invented pass / verdict priority: pure fail / pending / blocked map blocked with fixed reasons; pending+blocked ⇒ `blocked`; fail+pending ⇒ `fail`; forged per-record `status/ok/verdict/summary` ignored; forged top-level verdict/summary ⇒ `input_schema`; undetected negative control ⇒ `fail`; missing negative control ⇒ `pending`; fixture observation ⇒ `pending`; expired / out-of-scope / revoked / duplicate-Id / missing authorization ⇒ `fail`; duplicate observation / unknown scenario / missing required effect / missing required denial reason / invalid outcome sentinel ⇒ `fail`. None maps to wired pass or overall pass; invalid outcome's sentinel never echoed.
- **T7** — **(finding W650-F1)** sealed one-scenario subset plan ⇒ pure `pass`; reader `wired:true/status:'pass'`, `report.scenarioCount:1`, `summary.total:1`, while `cores[].sizes.scenarios` is 68; the same rehearsal object satisfies `aggregateQualificationStatus` as the fourth pass; limitations never say subset / full-catalog coverage.
- **T8** — handler: 11 invalid-auth variants × GET/POST ⇒ 401 (exact `authRequired`/`authInvalid`), isOwner never called; non-owner GET/POST/PUT/DELETE ⇒ 403 before method handling, no reader call; owner POST/PUT/PATCH/DELETE/OPTIONS/HEAD/TRACE ⇒ 405 + `allow:GET` + `no-store`; truthy non-`true` isOwner ⇒ 403; isOwner throw ⇒ fixed 500; owner GET via a request `Proxy` reads only `method` + `authContext` and calls `readEvidence()` with zero arguments; malformed reader result ⇒ fixed 500; `state_unavailable` ⇒ fixed 503.
- **T9** — real `createApp` route: anonymous 401, verified second-account 403 (GET + POST), owner non-GET 405 + `Allow: GET`, `?_method=GET`/`x-http-method-override` POST still 405, HEAD 405, self-asserted identity headers rejected 400 by the existing guard; owner GET 200 with the fourth core pass/wired and overall blocked; spoofed query/header fields ignored (deep-equal evidence); `fetch` trap during the owner GET records **0** calls; table diff shows **only** `shall_account_sessions` changed in `last_seen_at`/`idle_expires_at`, every other table byte-identical (incl. the seeded rehearsal row); direct reader equality and no `total_changes()` delta around the reader.
- **T10** — aggregate gate directly (pass iff all four `evaluated && status==='pass'`, each non-pass core and a missing rehearsal blocked) plus a real app combination: persisted v7.1 qualification plan ⇒ ownerReadinessReport `wired:true / blocked / NO-GO` (missing `build`), permissionRehearsal `wired:true / pass`, overall stays `blocked` with `owner_readiness_no_go`; the same section object still blocks through the helper.
- **T11** — static contract + W649 pin: exact 8-key/7-required key lists, schema/version/key; source regex for the four-core pass conjunction; scanner call count 2 (dossier + rehearsal reuse) and scan-before-parse order; plan/validate/evaluate/replay-digest usage; no faultLab evaluation; no write SQL; only `node:crypto` import; no network/process/file APIs; no request fields beyond `method`/`authContext` (`requestRecord.` count 3); `readEvidence()` zero args; app.js one unchanged registration; state key appears in only `v7QualificationWiring.js` + `v3-client.js` across all product source (no producer route/UI); **v3-client 33,240 lines / 2,831,267 B / `0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16`** = `pinnedInputs.v3ClientSha256` = `pinRefreshW649.v3Client.afterSha256`; four-core UI copy present.

Every reader result (absent, valid, pending, blocked, corrupt, tampered, mixed, real HTTP) is checked by one invariant helper that independently re-derives the section/source/core agreement, overall status + sorted-union reasons, core `sizes` (all five), `limitations` (deep-equal exported list), five `gaps`, provenance key/schema/digest marker/requestReads `[]`/maxRuns 50/injected clock, and faultLab `wired:false / not_run` with real sizes (9 scenarios / 9 invariants / 31 critical criteria computed from `getFaultLabCatalog()`).

---

## 3. Assigned checks → independent result

| # | Assigned check | Result | Audit test |
|---|---|---|---|
| V1 | Persisted key/schema/digest/plan/array contract | **PASS** — key `v7.qualification.permissionRehearsal.v1`, schema `shall.v7QualificationPermissionRehearsalInput.v1` v1, exact 8-key top-level allowlist (`plan` optional), required arrays, strict `sha256:` digest, plan validated when present, optional plan = full sealed catalog. | T1/T2/T3/T4 |
| V2 | Absent / corrupt / lookalike keys | **PASS** — exact key only; lookalikes ignored; absent `not_run`/unwired/`report:null`; corrupt blocked with fixed reasons and `report:null`; no repair; deterministic; row byte-identical. | T1/T4 |
| V3 | Digest recompute with malformed plan; tamper | **PASS** — resealed malformed plans ⇒ `plan_invalid` + safe pure error code; resealed plan tampering; post-seal edit ⇒ `input_digest_mismatch`; extra keys; no bypass found. | T2/T4/T5 |
| V4 | observations / negativeControls / liveTests / liveAuthorizations evaluated by pure core | **PASS** — wired `pass` for valid full-catalog bundle; fail/pending/blocked mapped honestly; live-test dispositions counted; evidence receipts required; negative controls mandatory. | T3/T6 |
| V5 | Duplicate-member scanner reuse | **PASS** — same exported scanner called from both dossier and rehearsal paths (call count 2, scan before parse); plain/escaped/nested duplicates, last-wins-shadowed valid member, malformed+duplicate all handled; `__proto__` never pollutes. | T4/T11 |
| V6 | Extra keys / prototype pollution / malformed JSON | **PASS** — top-level extra key & raw `__proto__` ⇒ `input_schema`; malformed ⇒ `input_parse`; nested `__proto__` effects cannot supply counters or pass; no `Object.prototype` pollution. | T4/T6 |
| V7 | Sanitized response; secret sentinels / authorization records / titles / planId leakage | **PASS** — all `W650*` sentinels, all 68 scenario titles, planId, authorizationId/approver/scope/account/workspace/environment/device, receipt id/kind, observation note/outcome payload absent from responses; compact report has exactly 17 keys and 12 summary counts; only safe codes (regex, sorted, unique) escape. | T3/T4/T6 |
| V8 | Invented pass with fail/pending/blocked patterns | **PASS** — 20 non-pass variants never map to wired pass or overall pass; forged status/summary fields ignored or schema-rejected; verdict priority (fail > blocked > pending > pass) matches pure core. | T6 |
| V9 | Replay determinism; report digest | **PASS** — same clock ⇒ byte-identical evidence; report digest = canonical pure report, replay-equal, field-sensitive; `reportVerified:true` only from the replay check; two reads identical. | T2/T3 |
| V10 | Mixed bundle swaps | **PASS** — cross-key, cross-plan, subset/full, mixed-observation swaps never cross-feed a pass; only a genuinely valid sealed plan + matching evidence passes. | T5 |
| V11 | Overall pass requires all four cores evaluated + pass | **PASS** — source conjunction + direct aggregate gating; missing/blocked core blocks with its reason; real store with ownerReadinessReport `NO-GO` stays blocked. **Limitation L3: overall `pass` is unreachable via current wiring.** | T10/T11 |
| V12 | Owner-only GET / no request inputs / spoof | **PASS** — 401/403/405 matrix; only `method`+`authContext` read; `readEvidence()` zero args; query/header/body spoof ignored; self-asserted identity header 400; method override cannot change method. | T8/T9 |
| V13 | Read-only; no live test/authorization executed; writes only existing auth session touch | **PASS** — all reader SQL SELECT; `total_changes()` delta 0 around direct reader; real GET changes only `shall_account_sessions.last_seen_at`/`idle_expires_at`; seeded rehearsal row byte-identical; a `fetch` trap during the owner GET records 0 calls; module imports only `node:crypto`. | T3/T9/T11 |
| V14 | Core sizes / limitations / provenance / gaps honest; faultLab unwired | **PASS with F1 wording gap** — sizes: 68 scenarios, 4 verdicts; faultLab false/not_run + 9/9/31; limitations say four wired cores, faultLab unwired, no producer, unkeyed digests, no live test; gaps/provenance consistent. **F1:** subset-plan pass is not disclosed as partial coverage. | T3/T7/T11 |
| V15 | v3-client copy / pins W649 `0654995c…` | **PASS** — hash/bytes/lines match (`0654995c…`, 2,831,267 B, 33,240 lines); four-core id list, four-core pass label + negative label, no-producer honesty copy; evidence JSON `pinnedInputs`/`pinRefreshW649` match. | T11 |
| V16 | Targeted regressions | **PASS** — 84 qualification/dossier/rehearsal tests (incl. w649 8, w645 7, w647 5, w648 6, w564/w625 14), pure cores 35, ledger+governance 24, Help pins 53 (52 pass/1 skip), new audit 11 ⇒ 207 tests, 206 pass, 0 fail, 1 skipped. | see §6 |

---

## 4. Findings

### W650-F1 — **Low (non-blocking; honest-limits / gating-scope gap): a sealed subset-plan `pass` is presented and aggregated like a full 68-scenario pass**

- **Where:** `apps/local-runtime/src/v7QualificationWiring.js:1190` (`const passed = verdict === 'pass'`), `:1335` (`sizes.scenarios: PERMISSION_REHEARSAL_SCENARIOS.length`), `:1032` (`scenarioCount: report.scenarios.length`), `:1239-1243` (four-core pass conjunction checks only `status === 'pass'`), `:214` (limitation text); pure core `packages/shall-product/src/permissionRehearsal.js:944-947` (`scenarioList = input.plan.scenarios`) and `:607-661` (`validatePermissionRehearsalPlan` accepts any non-empty subset; documented as intended — `docs/implementation/workstreams/v10-r04-permission-rehearsal.md` says “subset allowed”).
- **Actual (reproduced, T7):** `predeclarePermissionRehearsalPlan({ scenarioIds: [one allow scenario] })` sealed with matching observation + negative control + live authorization yields pure `verdict:'pass'`; the reader returns `permissionRehearsal.wired:true`, `status:'pass'`, `report.scenarioCount:1`, `report.summary.total:1`, `report.planDigest:<sha256>` while `cores.find(c=>c.id==='permissionRehearsal').sizes.scenarios === 68`; `aggregateQualificationStatus` with that exact rehearsal object and the other three cores `pass` returns `{status:'pass', statusReasons:[]}`; limitations contain no “subset”/coverage statement and the report exposes no catalog-coverage field.
- **Expected:** if a subset-plan pass is allowed to satisfy the fourth core of the overall gate, either (a) the overall gate requires full-catalog coverage (e.g. `report.scenarioCount === 68`), or (b) the response/limitations explicitly say that a sealed subset-plan pass covers only its plan scenarios and that `sizes.scenarios` is the catalog size (not the evaluated scope). The numeric counts themselves are honest (`total:1`, `scenarioCount:1`), so this is a wording/gating gap, not hidden data; the pure core intentionally allows sealed subset plans.
- **Recommendation:** add a `planScope` / `coverage` field (e.g. evaluated scenario ids or `fullCatalog: boolean`), add a limitations line, and/or make overall `pass` require full-catalog coverage. No code was changed by this audit. Non-blocking; **PASS_WITH_FINDINGS**.

### Notes that are not defects

- **Unkeyed digests:** bundle digest and report digest are unkeyed SHA-256 over canonical JSON; a local writer who rewrites the row and recomputes the digest is not detected. This is documented in the limitations and was verified as claimed (not a new finding).
- **Persisted claim only:** a `pass` means the recorded claims satisfy the pure matrix; the route executes no live test and grants no authorization (verified: 0 fetch calls during owner GET, no writes, static no network/process APIs, only `node:crypto` import).
- **No producer:** the state key appears only in the read wiring and the v3-client copy across product source; there is no write route / UI / scheduler / CLI seed for `v7.qualification.permissionRehearsal.v1`.
- **w649 claims verified:** four of five cores wired, faultLab unwired, four-core pass gate present, README/ledger/R01 untouched, v3-client pin correct.

---

## 5. Remaining limits / explicitly NOT claimed

| Item | State |
|---|---|
| Core coverage | **4/5 wired** — evidenceGate, ownerReadinessReport, verificationDossier, permissionRehearsal; **faultLab unwired / not_run**. |
| Permission rehearsal producer | **None** — no write route, UI, scheduler or CLI seeds the row; the reader only reads an existing persisted row. |
| Permission rehearsal meaning | The pure core evaluates caller-supplied persisted claims only; no live test is executed, no authorization is granted, no claim is verified as having really happened. |
| Digest trust | Unkeyed SHA-256 canonical JSON for both bundle and report; report integrity = deterministic replay + count/verdict consistency, not a signature. |
| Overall `pass` | **Unreachable** via current persisted wiring: ownerReadinessReport is NO-GO because build/provenance/test/help/performance/scope facts are not persisted (verified in T10 with a real v7.1 qualification plan). |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; 0 real qualification days; **no GO**; not a release qualification. |
| Coverage caveat | **W650-F1** — sealed subset-plan `pass` can satisfy the four-core gate; see §4. |
| R01 / ledger / CP | R01 manifest, ledger rows, CP, README, Help source/content and the H08 inventory were not edited; the SW-357-F2 ledger row still describes the older w564+w625 state as history; ledger tests still pass. |

---

## 6. Verification — targeted, keychain-free only (from this worktree)

| Command (from `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js` | **11 tests · 11 pass · 0 fail** (NEW audit) |
| `node --test test/v10-qa01-permission-rehearsal-wiring.test.js` | **8 tests · 8 pass · 0 fail** (w649 suite) |
| `node --test test/v10-qa01-qualification-evidence-wiring.test.js` | **14 tests · 14 pass · 0 fail** (w564/w625) |
| `node --test test/v10-qa01-verification-dossier-wiring.test.js` | **7 tests · 7 pass · 0 fail** (w645) |
| `node --test test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **13 tests · 13 pass · 0 fail** (w646, updated by w647/w649) |
| `node --test test/v10-qa01-dossier-o1-fix.test.js` | **5 tests · 5 pass · 0 fail** (w647) |
| `node --test test/v7-p012-qualification-ui.test.js` | **6 tests · 6 pass · 0 fail** (w648 UI) |
| `node --test test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js` | **31 tests · 31 pass · 0 fail** (9 + 5 + 17) |
| `node --test test/v10-qa01-qualification-evidence-wiring.test.js test/v10-qa01-verification-dossier-wiring.test.js test/v10-qa01-verification-dossier-wiring-independent-audit.test.js test/v10-qa01-dossier-o1-fix.test.js test/v10-qa01-permission-rehearsal-wiring.test.js test/v7-p012-qualification-ui.test.js test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js` | **84 tests · 84 pass · 0 fail** (the w649 “84” group) |
| `node --test test/permissionRehearsal.test.js test/verificationDossier.test.js` (from `packages/shall-product`) | **35 tests · 35 pass · 0 fail** (19 + 16 pure cores) |
| `node --test test/v10-high-findings-ledger.test.js test/v10-high-findings-ledger-validation.test.js test/v10-ci-governance.test.js` | **24 tests · 24 pass · 0 fail** (7 + 10 ledger, 7 CI governance) |
| `node --test test/v10-help-new-ui-triggers.test.js test/v10-h08-help-ui-inventory-validation.test.js test/v7-help-pwr-v144.test.js test/v10-help-pwr-v145-independent.test.js test/v10-help-new-ui-content-validation.test.js` | **53 tests · 52 pass · 0 fail · 1 skipped** (opt-in live Chromium H08 rerun not run) |
| **Total (deduplicated)** | **207 tests · 206 pass · 0 fail · 1 skipped** |

No full `npm test`; no Keychain/SecureStore/credential test; no external network; no real accounts or live browser; the real-app route tests use only the gated loopback test identity provider (ephemeral 127.0.0.1 port) and synthetic fixtures.

---

## 7. Verdict

**PASS_WITH_FINDINGS** — the w649 permissionRehearsal wiring behaves as claimed for the persisted-input contract, sanitization, owner-only GET/read-only boundary, four-core aggregate gate, determinism, and the W649 v3-client pin; no bypass was found. One Low non-blocking finding **W650-F1** records that a sealed subset-plan `pass` is presented and aggregated like a full 68-scenario pass without a coverage disclosure. **No release qualification; no QA-01/R02/C4/R04/R05/R07 acceptance; no GO.**

---

## 8. Addendum — W651 fixed W650-F1 (2026-12-24)

**Task `QA01-PERMISSION-REHEARSAL-W650-F1-FIX` (w651), branch `swarm/v10-qa01-rehearsal-coverage-fix`, base `0cf8da9d7ae3a5a065124a69f4486959bb407fd6`.** The original finding above is retained as the w650 audit record and is now historical.

The w651 fix gates the w649 wiring on **full sealed-catalog coverage** (all 68 scenarios, no missing/extra/duplicates), with the pure core unchanged:

- A valid sealed **subset** plan is still evaluated honestly (`wired: true`, pure `verdict`/`reportStatus` kept, report counts kept), but core status is **`blocked`** with fixed reason **`permission_rehearsal_incomplete_coverage`**; overall aggregate **cannot pass** with partial coverage or without positive coverage evidence.
- Compact report and core expose `scenarioCount`, `catalogScenarios` (68), `coverageComplete`, `missingCatalogScenarioCount`, `unexpectedScenarioCount`, `duplicateScenarioCount`. `sizes.scenarios` stays the catalog size (68), not the evaluated scope.
- Full 68-plan and omitted-plan (full default catalog) passes still reach core `pass` and aggregate `pass` only when the other three wired cores are evaluated and pass; fail/pending/blocked semantics are unchanged.
- Limitations, gaps, provenance and the wired core note now state the full-catalog requirement and size semantics.
- w650 audit pin T7 was flipped to the fixed expectation; w649 tests and the provenance/source pins in w564/w625 + w646 were updated for the new fields; a new focused regression `test/v10-qa01-rehearsal-coverage-fix.test.js` covers subset vs full coverage, aggregate fail-closed gating, subset fail/pending/blocked, extra/duplicate plans, and the text disclosures.

**Verification after the fix:** 174 targeted keychain-free tests · 173 pass · 0 fail · 1 skipped (runtime 139: w650 11, w649 8, new 5, w645 7, w646 13, w647 5, w648 6, w564/w625 14, ledger 17, Help pins 53 incl. 1 skipped; pure cores 35). No full `npm test`, no Keychain, no network, no push/PR/merge. Remaining limits are unchanged: **4/5 cores wired, faultLab unwired, no producer route/UI, unkeyed digests, no QA-01/R02/C4/R04/R05 acceptance, no GO.** See `docs/implementation/workstreams/v10-qa01-rehearsal-coverage-fix.md`.
