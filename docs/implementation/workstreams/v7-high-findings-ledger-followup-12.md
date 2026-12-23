# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 580ab2c7 (SW-632 / CI-STABLE-VALIDATION / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency/validation tests only. No product source edits.**
> **Task:** SW-632 / CI-STABLE-VALIDATION / P0-12 · **Branch:** `ci/stable-validation-finalization`
> **Base / merged main:** `580ab2c73875fad225223ec0612b50dfc1663677` (`580ab2c7`)
> **Previous ledger snapshot:** `6292561cdb15aa002b9d3acffc6075aa42cc8941` (`6292561c`; follow-up 11 source base; 70 rows; 66/4/0)
> **Timeline:** tree `tree-5b69afa374319480` · `CI-STABLE-VALIDATION` · **As of:** 2026-12-23T20:05:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/tests, the `6292561c` follow-up-11 snapshot (merged at `2229dd41`), the round-129 wave w620–w630, the audit evidence/MD, git history of `580ab2c7`.
> **Critical constraint:** no full `npm test`; no Keychain/SecureStore/credentials test; targeted keychain-free only.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json`, the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` and the independent validation-test pins
(plus its audit evidence JSON/MD) from `6292561c` to `580ab2c7`. Every row was re-evaluated against
the merged evidence since `6292561c`.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 23 | 2 | 0 | 0 | 0 | 25 |
| Medium | 41 | 2 | 0 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **66** | **4** | **0** | **0** | **0** | **70** |

**No matrix flip at `580ab2c7`** — the row-for-row counts are unchanged from the `6292561c` snapshot
(High 23/2/0, Medium 41/2/0, Low 2/0/0). **Still PARTIAL:** `W378-G1` and `W378-G2` (High),
`W378-G4` and `SW-357-F2` (Medium). No production key/artifact/producer exists. **SW-357-F2 now wires
two of five pure cores**: `evidenceGate` (w564) + `ownerReadinessReport` (w625); verificationDossier,
permissionRehearsal and faultLab remain unwired. **No row added or removed.**

## 2. What the round-129 wave (w620–w630) changed

| Area | Fix / evidence (merged) | Independent verification / limits |
|---|---|---|
| PWR pure synthetic model (w606 + w626 + w630) | **w606** `d5fcf16d` → `612a83fe`: pure `packages/shall-product/src/powerRecovery.js` (2,018 lines) + 37 tests — injected-fact readiness, honest states/WoL truth, capability gates/step-up/drain/replay, thresholds/watchdog/transfer/relay/matrix. **w626** `e7229fcc` → `8a6a68d4`: W623-F1..F7 fixed (modelId evidence binding, relay trust/ports + clock/heartbeat freshness, scope gate, duplicate-effects guard, injected clock, all-checks ready, sticky failed tests; 77 tests). **w630** `ebf43b3d` → `221bb6bd`: W629-O1 fixed (one `normalizePowerRecoveryEvidence` shared by readiness and matrix; single-object evidence equals the one-element array; binding gates unchanged; 9 new regressions; 91-test subset 90 pass / 1 skip; 123 combined 121 pass / 2 skip). | **w623** `d79be8c8` → `9e98e82c`: independent audit, 33 tests, 7 findings (2 Medium F1/F2 + 5 Low F3–F7) fixed by w626. **w629** `060d26e6` → `6490a2f9`: independent wired validation PASS with **one Low W629-O1** fixed by w630. Synthetic fixtures only; no real hardware/power/relay/network probe or action; Intel x86_64 separate/untested. **Not a matrix row.** |
| PWR read-only wired route + My Devices panel (w620) | **w620** `21a9af90` → `c00f29ff`: owner-only **GET /api/v1/v7/power-recovery/readiness** (other methods 405 + `Allow: GET`; signed-out 401; non-owner 403), trusted server input only (`createApp({ powerRecoveryInput })`, absent by default); read-only (`readOnly:true`, `actionsAvailable:false`, `syntheticOnly:true`, `probesPerformed:false`); no storage/scheduler/probe/action/POST; My Devices read-only panel (one Refresh button; EN/AR/RTL 1440+390). Absent default: 12/12 checks, 9/9 capabilities, 70/70 matrix rows and 5/5 models `untested`; Intel `MacBookPro16,1` present and untested. 12 wiring + 3 real-HTTP + 8 UI tests (7 default + 1 opt-in Chromium). | **w629** independently validates 14 audit tests (13 default pass + 1 opt-in Chromium E2E): default untested, trusted injection reaches `ready` only with own model-bound Intel evidence, no query/header spoof, no action route, DB row counts unchanged, no host paths, Chromium EN/AR/390 one-GET-per-open. One Low W629-O1 fixed by w630. **No real hardware evidence.** |
| Help v1.4.4 — PWR-10 article + helpIds (w621) and live hooks (w627) | **w621** `0033118a` → `5f847405`: EN+AR **Device Power & Recovery** article + **39** metadata-only contextual helpIds; source **601,828 B / `c4a50834…`**, semantic **`12a655a3…`**; **30 articles / 18 critical / 160 EN + 160 AR sections / 60 examples / 101 interactive entries / 72 errorCodes**; 7 product tests; Help source v1.4.4. **w627** `f9eca2b6` → `580ab2c7`: live embeds synced to all 101 v1.4.4 helpIds (62→101; +39 PWR ids), 60 PWR hook specs (37 triggers), `syncHelpHooks()` after panel repaint; H08 **1,039 controls / 997 hooked / 42 missing / 95.96% RED**, **164 `?` triggers**, **384 expanded specs / 384 selectors / 132 triggers / 176 helpIds**, 79 surfaces (78 with controls), 443 `data-help-id` DOM elements; 154 help tests 141 pass / 0 fail / 13 opt-in skip; pure product help 114/114. | **Help stays RED**: `reviewed:false`, 18 critical pending, **0/18 independent**, benchmark 262 unreviewed; w607 audit findings fixed at v1.4.3 (w611/w614) — **no independent post-v1.4.4 re-audit or human acceptance**. Known content gap: pure v1.4.4 PWR answers still say panel/route “not wired” after w620; the live embed mirrors the unreviewed source. |
| SW-357-F2 second wiring slice (w625) | **w625** `13884d7f` → `89c45bb8`: wires **ownerReadinessReport** from the verified persisted v7.1 qualification state (real qualified-interval-union days + defect severity/status only; `wired:true` only when actually composed; overall status pass only when both wired cores evaluate and pass; NO-GO today; corrupt/tampered state blocked, never repaired); 13 wiring tests + 75 related tests. | **SW-357-F2 remains PARTIAL** (2 of 5 pure cores wired): verificationDossier, permissionRehearsal and faultLab still NOT wired; no real qualification receipts; fix-commit tests only, **no independent post-fix audit**. |
| w627 current-validation pins | **w627** `f9eca2b6` → `580ab2c7`: app.js **16284 lines / 1,003,917 B / `bcfa2169…`**; v3-client **33,223 lines / 2,823,579 B / `915129a9…`**; R05 w417/w434/w436/w480/w560/w570/w573, p010/w549, w543/w108 and help pins reconciled; plan/report digests, counts and fail verdicts unchanged; 545 validation tests 520 pass / 3 fail / 22 skip at that lane (2 ledger-owned + 1 intentional documented W356-D1 RED). | No product source edit in w627 except the v3-client embed/hook sync and the stale qualification UI copy fix; no help content edit; no ledger edit. The two ledger-owned failures are resolved by this SW-632 refresh. |

## 3. Gates retained (verified at 580ab2c7)

- **R05 strict faultLab: PASS — evidence-level only.** w570 9/9 · 31/31 criteria · 31/31 negative
  controls detected · 0 blockers; independent w573 9 tests PASS; w601 closed W573-F1 / amended W573-F2;
  w617 re-pinned 48 fingerprints (15 changed / 33 unchanged; 195 tests 194 pass / 1 opt-in skip); w627
  re-pinned the provenance blocks to app.js 1,003,917 B / `bcfa2169…` with digests/counts/verdicts
  unchanged. Historical w417 and w436 remain fail. `faultLab` still pure/unwired; no live
  qualification; no R05 qualification.
- **R02/C4: genuine model pass 0 blockers — NOT qualified.** Legacy/account-free fixture blocked
  exactly 2 `account_manifest_missing`; wired + hardened 19 tables / 12 collections; independent
  w581/w598; W598-F1/F2 fixed w604 + independent w613 8/8 incl. 4 Chromium; W613-F1/F2/F3 fixed
  w614. W581-F2 unkeyed SHA-256 seals, W581-F3 column-name-only credential scan, W581-F4 other
  metadata rows remain open; no independent acceptance; no production release.
- **Help: RED.** v1.4.4 601,828 B / `c4a50834…` semantic `12a655a3…`; 30 articles / 18 critical /
  160+160 sections / 60 examples / 101 interactive entries / 72 errorCodes; H08 1039/997/42 95.96%
  RED / 164 triggers / 384 specs / 176 helpIds; `reviewed:false`, 18 critical / 0 independent;
  no independent re-audit or human acceptance of v1.4.4; PWR wording stale (live embed mirrors it).
- **0 real qualification days**; all windows fixture arithmetic; optional flags default OFF; **no GO**.
- **W378-G1/G2/G4 and SW-357-F2 remain PARTIAL.** No production key/codesign/notarization/
  Authenticode/cert chain/TSA; no producer/beta artifact; SW-357 now wires evidenceGate +
  ownerReadinessReport only.
- **PWR is read-only wired and synthetic only.** Owner GET + My Devices panel w620, independent
  w629 PASS with one Low fixed w630; absent-default untested; no actions/probes/scheduler/
  persistence; Intel x86_64 present and untested; Help v1.4.4 article + hooks; not a matrix row.
- **Full suite not rerun at 580ab2c7** (CP-339 4873/4795/1/77 at `6e40b048`; explicit Keychain stop;
  targeted keychain-free only). **R01 manifest refreshed at `e630bbb3`** on the CP-342 tree
  `5b83a159` — **1,885 files / 61,736,191 B / digest `sha256:7a2abdbd…`**, gate
  valid:false / blocked / releaseReady:false, 5 errors / 3 pending / 0 info / 6 block codes, all six
  effective flags false — **stale after the round-129 source merges; lead refresh pending after the
  CI merge**; the manifest/evidence were **not edited** here.

## 4. Scope files

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Header/metadata to `580ab2c7`; no-flip headline; new §5.12 wave; §7.1 gates (Help v1.4.4, PWR read-only wired, SW-357-F2 second slice, R01 e630bbb3); §7.2 new round-129 findings; §8/§9/§10 refreshed; register cells synced to JSON. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | base/previous/branch/asOf/refreshTaskId (SW-632 / CI-STABLE-VALIDATION); activeWorkstreams `[]`; scopeNote; SW-357-F2 second slice; snapshot labels in limitations. Matrix unchanged 66/4/0. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins to `580ab2c7`; 0 active lanes; Help v1.4.4/H08 1039/997/42 pins; SW-357-F2 w625 pins; 7 tests. |
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | Independent validation pins to the `580ab2c7` snapshot; 11 inputs re-pinned (6 changed / 5 unchanged); cumulative delta history; negative controls; 10 tests. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | `inputs` re-pinned (6 changed), `inputPinRefreshW632` block, `newFilesSha256` refreshed. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | New §20 SW-632 pin-refresh record. |
| `apps/local-runtime/test/v10-p101-design-token-conformance.test.js` | Non-Linux drift: raw-hex baseline 155→143 (outside 25/20/10→13/13/7), RTL selector pin 3→6 (SW-610). |
| `apps/local-runtime/test/v10-p101-token-integration.test.js` | RTL selector pin 3→6 (SW-610). |
| `apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js` | Static baseline pins: raw-hex 143/111/110, outside 13/13/7, RTL 6, logical 59; extra drawer-mirror assertions. |
| `apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js` | `remainingSamePrefixEntries` is now a per-run new-entry delta (pre-existing same-prefix temp-dir leftovers are environment state, not this rehearsal). |
| `docs/implementation/workstreams/v7-current-validation-drift-580ab2c7.md` | New drift record. |
| `docs/implementation/CURRENT_CHECKPOINT.md` | Prepend **CP-2026-12-23-343**; historical entries untouched. |
| `README.md` | Status/current checkpoint/ledger/Help v1.4.4/PWR read-only/R01 stale. |
| `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` | CP-343 register: gates at `580ab2c7`, round-129 wave outcomes, remaining priorities/owners, test boundary, honest gaps, Arabic milestone table. |
| `docs/implementation/workstreams/v7-cp343-round129.md` | New round-129 snapshot. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-12.md` | This record. |

No product source/migration/dependency/route/UI/CI workflow edit. No merge, rebase or push.

## 5. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js
# 10 tests · 10 pass · 0 fail · 0 skipped · exit 0

node --test apps/local-runtime/test/v10-p101-design-token-conformance.test.js \
  apps/local-runtime/test/v10-p101-token-integration.test.js \
  apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js \
  apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js
# 29 tests · 27 pass · 0 fail · 2 opt-in live skips · exit 0

node scripts/secret-scan.mjs
git diff --check
```

Result at final staged tree: ledger consistency **7/7**; independent validation **10/10**; the four
drift files **27 pass / 0 fail / 2 opt-in live skips**; secret scan **passed — 0 findings (current
tree only)**; `git diff --check` clean.

Additionally, the keychain-free `apps/local-runtime/test/*validation*.test.js` sweep (57 files)
ran **559 tests · 535 pass · 1 fail · 23 skipped** — the single failure is the pre-existing,
intentionally documented **W356-D1 RED** (`v7-p009-stop-independent-validation.test.js`). The two
ledger-owned failures recorded at the w627 lane are fixed by this refresh. The W518 pre-fix runtime
sensitivity test needs a `node_modules` at the worktree root; it passed once the main checkout's
`node_modules` was symlinked in (worktree-only environment need, not a repo change).

## 6. Limits

- Docs/evidence verification only: no independent audit, full product suite or Chromium run was
  re-run by this refresh beyond the focused ledger tests (7 + 10), the four targeted drift files
  and the secret scan. It trusts the merged handoffs/tests and records where only fix-commit tests
  or independent validations exist.
- **R02/C4 is NOT qualified/accepted**; W581-F2/F3/F4 still open; legacy blocked 2; no production
  release.
- **R05 strict pass is evidence-level only**; `faultLab` pure/unwired; no live qualification.
- **Help RED**; v1.4.4 has no independent re-audit or human acceptance; PWR wording stale (live
  embed mirrors the unreviewed source).
- **PWR is read-only and synthetic only** — no real hardware evidence, no real actions/probes;
  Intel x86_64 untested; 3 of 39 PWR ids embedded-only (no rendered control).
- **No full-suite rerun at 580ab2c7**; CP-339 baseline predates the wave; R01 manifest at
  `e630bbb3` is stale after round-129 merges; explicit Keychain stop; only targeted keychain-free
  runs.
- No independent post-fix audit for w604/w608/w611/w614/w616/w625 fixes (w613 independently
  validated w604; w615 re-ran the fixed DnD paths in live Chromium; w629 independently validated
  the w620 PWR slice).
- No merge, rebase or push was performed; the lead is the integrator.
