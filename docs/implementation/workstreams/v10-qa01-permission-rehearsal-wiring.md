# V10 QA-01 / SW-357-F2 — W649: fourth pure core permissionRehearsal wired; qualification-evidence UI copy updated

> **Status:** **FIXED_LOCALLY · FIXTURE_TESTED** — 4/5 pure qualification cores are now wired into the owner-only, read-only qualification evidence route: evidenceGate, ownerReadinessReport, verificationDossier and permissionRehearsal. **195 targeted keychain-free tests pass, 0 fail, 1 opt-in live test skipped** (qualification/dossier/rehearsal 84 + pure permissionRehearsal 19 + pure verificationDossier 16 = 119 pass; Help/H08 pin tests 52 pass / 1 skip; ledger/CI governance 24 pass). **Local commit only** — no push / PR / merge / remote / Kiorly. **4/5 cores; no QA-01 / R02 / C4 / R04 / R05 / R07 acceptance; no GO; not a release qualification.**
> **Task:** `QA01-PERMISSION-REHEARSAL-WIRING` (w649) · **Branch:** `swarm/v10-qa01-permission-rehearsal-wiring` · **Base:** `99ce37f15c3ef1a85b67d5867069b8f81c8475ae` · **Worktree:** `.worktrees/worker-649-permission-rehearsal` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS
> **Scope:** wire the fourth pure core into the existing read-only owner qualification reader/route and update the v3-client qualification-evidence UI copy/current pins; no ledger row, CP, README, R01 manifest, Help source/content, app.js route, producer route or write path change.

---

## 1. What changed

`apps/local-runtime/src/v7QualificationWiring.js` now reads one more
`workforce_settings` row, read-only (`SELECT value_json ... WHERE key = ?`):

| Item | Value |
|---|---|
| State key | `v7.qualification.permissionRehearsal.v1` |
| Input schema | `shall.v7QualificationPermissionRehearsalInput.v1` (version `1`) |
| Exact top-level keys | `schema`, `version`, `plan?`, `observations`, `negativeControls`, `liveTests`, `liveAuthorizations`, `digest` |
| Required keys | all except optional `plan`; a missing `digest` maps to the fixed `input_digest` reason (same precedence as the dossier wiring) |
| Bundle digest | unkeyed `sha256:` over canonical JSON with the `digest` field removed — order-independent, strict 64-hex |
| Plan | absent → the pure core evaluates the full sealed catalog; present → must be an object that passes `validatePermissionRehearsalPlan` (tamper → `plan_invalid` + safe pure error code) |
| Pure input passed on | only `observations`, `negativeControls`, `liveTests`, `liveAuthorizations` and, when present, `plan` |
| Evaluation | `evaluatePermissionRehearsal(pureInput, { now })` with the injected runtime clock; the module never runs a live test, opens a socket or grants an authorization |

Input handling matches the w645/w647 dossier pattern:

- the existing **bounded duplicate-member scanner** is reused before
  `JSON.parse` (raw duplicate member names at any depth, including escaped
  spellings, → `input_duplicate_member`, never last-wins; the w647 dossier
  detection and its tests are unchanged);
- strict schema/type checks → `input_schema`; invalid JSON/missing digest/
  digest mismatch have their own fixed safe reasons (`input_parse`,
  `input_digest`, `input_digest_mismatch`);
- plan validation failure → `plan_invalid`, evaluation throw →
  `evaluate_failed` (only a whitelisted `permissionRehearsal/<slug>` error code),
  report integrity failure → `report_unverified`;
- every corrupt case is `wired:false`, `status:'blocked'`, `report:null`, a
  fixed `corruptionReason` and a fixed `permission_rehearsal_*` status reason;
  the row is never repaired, rewritten or reset;
- absent row → `wired:false`, `status:'not_run'`, `report:null`, reason
  `no_permission_rehearsal_input`.

### Report integrity without a pure verifier

The pure `permissionRehearsal` API exports no `verify*` function and embeds no
report digest. The wiring therefore:

1. checks the report schema/version, verdict enum, aggregate verdict/ok/
   criticalFailure agreement and the summary counts against the scenario
   statuses and live-test dispositions;
2. evaluates the pure core again at the same injected clock and compares an
   **unkeyed** `sha256` over canonical JSON of the report and the replay
   (`digestV7QualificationPermissionRehearsalReport`).

`reportVerified:true` means that local consistency/replay check passed; it is
not a signature and not an authorship proof.

### Honest result mapping

| Pure verdict | Wired | Wrapper status | statusReasons |
|---|---|---|---|
| `pass` | `true` | `pass` | `[]` |
| `fail` | `true` | `blocked` | `permission_rehearsal_failed` |
| `pending` | `true` | `blocked` | `permission_rehearsal_pending` |
| `blocked` | `true` | `blocked` | `permission_rehearsal_blocked` |

Wired is true only when the persisted bundle was actually evaluated and the
report passed the integrity check.

### Response integration

- **`evidence.permissionRehearsal`** — `{wired,status,statusReasons,source,
  corruptionReason,evaluationErrorCode,reportStatus,verdict,report}`; `source`
  has `{key,schema,statePresent,inputDigest,inputIntegrityVerified}`.
- **`evidence.cores[permissionRehearsal]`** — wired/status/via
  (`evaluatePermissionRehearsal`)/note/sizes (`{scenarios:68,verdicts:[...]}`)
  plus statusReasons, reportStatus, verdict, inputDigest, planDigest,
  reportDigest, safe counts, failureCount/pendingCount, safe failure/pending
  codes, corruptionReason and evaluationErrorCode. `faultLab` stays
  `wired:false / not_run`.
- **Sanitized report summary only** — schema/version/matrixSchema, planDigest,
  digest, reportVerified, evaluatedAt, verdict/ok/criticalFailure,
  scenarioCount, 12 safe summary counts, failure/pending counts and safe
  codes, and liveTests counts + scenario-id arrays. No scenario title,
  description, evidence ref, receipt, authorization record, approver, scope,
  planId or other free text is copied.
- **Overall gating** — `pass` now requires all four wired cores to be
  evaluated and `pass` (`evidenceGate`, `ownerReadinessReport`,
  `verificationDossier`, `permissionRehearsal`). A non-pass rehearsal adds its
  reason; the all-not-run branch also requires permissionRehearsal not_run.
  `aggregateQualificationStatus` is exported as a pure helper so this gate can
  be pinned directly in tests.
- **Limitations / provenance** — fixed limitations now say four wired cores
  and `faultLab` unwired, describe the permissionRehearsal digest/duplicate/
  no-live-test/unkeyed limits, and provenance adds
  `permissionRehearsalStateKey`, `permissionRehearsalStateSchema` and
  `permissionRehearsalDigest` plus the new source identifier.
- **Unchanged contract** — owner-only auth, GET-only, zero-argument reader,
  no request-supplied input, SELECT-only reads and the one existing app.js
  route registration are untouched. `app.js` is not edited; there is no write
  route and no UI/CLI/scheduler producer for this persisted bundle.

### v3-client qualification-evidence UI

The QA qualification-evidence block in `apps/local-runtime/src/v3-client.js`
now names all four wired pure cores, including
`permissionRehearsal over the persisted v7.qualification.permissionRehearsal.v1
bundle` with absent = `not_run / not wired in that response`, says
`faultLab remains unwired`, and says a pass requires all four wired cores to be
evaluated and pass. The data-driven pass label requires all four
(`evidenceGate`, `ownerReadinessReport`, `verificationDossier`,
`permissionRehearsal`) to be `wired:true` and `status:'pass'`; a `pass` status
missing any of the four paints “Not a qualification pass — response status pass
without all four wired cores evaluated/pass”. The honesty note also states
there is no producer route/UI for the permissionRehearsal row yet and that
permissionRehearsal fail/pending/blocked is never a release qualification.
Help source/content and the embedded Help data are unchanged.

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v7QualificationWiring.js` | **EDIT** — reads the persisted `v7.qualification.permissionRehearsal.v1` row, strict schema/duplicate/digest/plan validation, pure `evaluatePermissionRehearsal`, report integrity replay digest, sanitized summary, response/core/provenance/limitations/gaps/four-core aggregate; exports new digest helpers and the aggregate helper. |
| `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring.test.js` | **NEW** — focused suite: absent, valid pass, omitted plan, fail/pending/blocked, corrupt/malformed/duplicate/digest/plan/evaluate-throw, digest/replay integrity, sanitization, SELECT-only/read-only, four-core aggregate gating, real createApp owner auth 401/403/200/405 and spoof/no-write checks. |
| `apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js` | **EDIT** — new absent-core reason, sizes/provenance and four-core source assertions. |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js` | **EDIT** — new absent reason, provenance source and limitations/gaps wording. |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **EDIT** — invariant checker accepts the new permissionRehearsal section/core/provenance, four-core aggregate math, new absent reasons, updated static contract; the audit suite seeds no rehearsal row so it stays honest `not_run/unwired` there. |
| `apps/local-runtime/test/v7-p012-qualification-ui.test.js` | **EDIT** — fixtures move to four wired cores; new permissionRehearsal wiring/absent copy; pass label requires the fourth core (inverted negative control); unwired list is faultLab only. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **EDIT** — current v3-client pin to W649; new `pinRefreshW649` assertions; W648 historical pin decoupled from current. |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | **EDIT** — current pin to W649; new `pinRefreshW649` assertions; historical W648 pin preserved. |
| `apps/local-runtime/test/v7-help-pwr-v144.test.js` | **EDIT** — current client identity W649 `33240 / 2831267 / 0654995c…`; frozen v1.4.6 identity stays `33239 / 2830838 / 6c3bc6b6…`. |
| `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js` | **EDIT** — current client constants to W649; frozen v1.4.6 evidence identity unchanged. |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | **EDIT** — current `pinnedInputs.v3ClientSha256`; new `pinRefreshW649` block; `verdict.pinsRefreshedByW649`; note appended. All earlier pin blocks stay frozen. |
| `docs/implementation/workstreams/v10-qa01-permission-rehearsal-wiring.md` | **NEW** — this record. |

Not edited: `apps/local-runtime/src/app.js`, Help source/contextual content,
H08 inventory, ledger rows, `CURRENT_CHECKPOINT.md`, README, R01 manifest,
`reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` (it still
records the older v3-client identity as history and was intentionally not
re-pinned here), other historical w645/w646/w647/w648 docs/evidence.

## 3. Verification (targeted, keychain-free, from this worktree)

| Command (from `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v7-p012-qualification-ui.test.js test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js test/v10-qa01-qualification-evidence-wiring.test.js test/v10-qa01-verification-dossier-wiring.test.js test/v10-qa01-verification-dossier-wiring-independent-audit.test.js test/v10-qa01-dossier-o1-fix.test.js test/v10-qa01-permission-rehearsal-wiring.test.js ../../packages/shall-product/test/permissionRehearsal.test.js ../../packages/shall-product/test/verificationDossier.test.js` | **119 tests · 119 pass · 0 fail** (qualification/dossier/rehearsal 84 + pure permissionRehearsal 19 + pure verificationDossier 16) |
| `node --test test/v10-help-new-ui-triggers.test.js test/v10-h08-help-ui-inventory-validation.test.js test/v7-help-pwr-v144.test.js test/v10-help-pwr-v145-independent.test.js test/v10-help-new-ui-content-validation.test.js` | **53 tests · 52 pass · 0 fail · 1 skipped** (the opt-in live Chromium H08 rerun was not run) |
| `node --test test/v10-high-findings-ledger.test.js test/v10-high-findings-ledger-validation.test.js test/v10-ci-governance.test.js` | **24 tests · 24 pass · 0 fail** (ledger rows were not edited; ledger test files are unchanged because they assert the untouched historical row) |
| `node scripts/secret-scan.mjs` (repo root) | **passed — 2304 tracked text files, 0 findings** |
| `git diff --check` | clean |

No full `npm test`, no Keychain/SecureStore/credential test, no external
network, no real accounts or live browser; the new app-route test uses only
the existing gated loopback test identity provider and synthetic fixtures.

## 4. W649 pin refresh

New current v3-client identity: **33,240 lines · 2,831,267 B ·
`0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16`**
(was W648: 33,239 / 2,830,838 /
`df8708fc38d29bc5cf8b85d85aa9a837600cde0bd0251f40bfb54da6c8f8eac3`).

`pinRefreshW649` records `by: w649-permission-rehearsal`,
`task: QA01-PERMISSION-REHEARSAL-WIRING`, branch
`swarm/v10-qa01-permission-rehearsal-wiring`, worktree
`.worktrees/worker-649-permission-rehearsal`, base
`99ce37f15c3ef1a85b67d5867069b8f81c8475ae`, `changedPins:['v3ClientSha256']`,
before/after SHA/bytes/lines. The frozen `pinRefreshW648` block and all earlier
pin blocks are untouched. Unchanged inputs: Help source SHA/version 1.4.6,
H08 inventory SHA, w487 audit evidence/doc, H08 refresh/inventory docs.
`helpContentEdited:false`, `noUiHookChanges:true`,
`h08InventoryUnchanged:true`, review stays `reviewed:false`, 18 critical,
`0/18` independent, coverage RED, `noGoClaimed:true`.

## 5. Remaining limits (not claimed by this work)

| Item | State |
|---|---|
| Core coverage | **4/5 wired** — evidenceGate, ownerReadinessReport, verificationDossier, permissionRehearsal; **faultLab unwired / not_run**. |
| Permission rehearsal producer | **None** — no write route, UI, scheduler or CLI seeds `v7.qualification.permissionRehearsal.v1`; the reader only reads an existing persisted row. A test/fixture must insert it directly. |
| Permission rehearsal meaning | The pure core only evaluates caller-supplied persisted claims. A `pass` report means the recorded claims satisfy the pure matrix; this route performs no live test, grants no authorization and does not verify that any “live” observation really happened. |
| Digest trust | Bundle/report digests are **unkeyed** SHA-256 over canonical JSON (local writer can rewrite+recompute); report integrity uses deterministic replay plus count/verdict consistency, not a signature. |
| Overall `pass` | Still **unreachable** via current persisted wiring (ownerReadinessReport remains NO-GO because build/provenance/tests/help/performance/scope facts are not persisted); the four-core gate is verified directly as a pure helper. |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; 0 real qualification days; **no GO**; not a release qualification. |
| R01 / ledger / CP | R01 manifest and ledger rows intentionally untouched; no CP/README edit. The SW-357-F2 ledger row therefore still describes the older w564+w625 state as history; ledger tests still pass. |
