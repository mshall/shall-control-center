# V10 — CURRENT-PINS-UX: batch current-validation pin refresh after the integrated local-first UX wave (b0e012c8)

> **Status:** PIN REFRESH / FIXTURE_TESTED — no product source edit. Current-validation pins reconciled to stable integrated candidate **b0e012c80f5b7696b3faa1f4844214f53fe8f65a**. Help stays **RED / reviewed:false**, 18 critical pending / 0 independent, H08 **1039 / 997 / 42 / 95.96% RED**. No full `npm test`; no Keychain/SecureStore/credentials test; no browser run.
> **Task:** `CURRENT-PINS-UX` (w678) · **Branch:** `swarm/current-validation-pins-ux` · **Base:** `b0e012c80f5b7696b3faa1f4844214f53fe8f65a`
> **Worktree:** `.worktrees/worker-678-current-pins` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Scope:** local-only; no push/PR/merge/remote/fetch/gh writes; zero spend; synthetic only.
> **W678Final update:** re-pinned at **e144ba0316d21ef4791cf78ab659a2472a0a4ddc** — v3-client **33,520 lines · 2,847,906 bytes · `7a472df9…`**; see §6.

## 1. Current facts at b0e012c8

| Item | Value |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **33,514 lines · 2,847,346 bytes** · SHA-256 `c6b45e87041078b604d5cb7aa545373c101d872afc005d9423abcca7964f5168` (was 33,241 / 2,831,781 / `742697b4…` at W652) |
| `apps/local-runtime/src/app.js` | 16,284 lines · 1,003,917 bytes · SHA-256 `bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51` (unchanged since w620) |
| `docs/help/shall-help.v1.json` (live) | 622,186 bytes · SHA-256 `b424d19daec06aeba08fe58a70e5f59c6b29616c6deee3d656d3f21231f1edba` · semantic `69918ba7…` · v1.4.6 |
| Sealed evidence snapshot pin | `pinnedInputs.helpSourceSha256` stays `cda7202df5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2` (historical; live digest pinned separately in tests) |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | unchanged · SHA-256 `5b275cfa7b6b2caac83e712d1a330fe536998e922514fbd3936b64073de8a48c` |
| H08 inventory | **1,039 controls · 997 hooked · 42 missing · 95.96% — RED** · 164 `?` triggers · 79 surfaces |
| Static hook table | 18 original specs / **384 expanded specs** / 384 unique selectors / **132 trigger specs** / **176 distinct helpIds** |
| Help review state | **reviewed:false**, 18 critical pending / 0/18 independent, coverage **RED**, benchmark unreviewed, 0 verifiedAt — unchanged |

Causes of the v3-client identity move since W652: the integrated local-first UX wave — w664/w677
workspace-tree view/search wiring + legacy rich-preference migration, w665 rich responses, w666 responsive
shell, w667 searchable Help content + `helpRuntime` scoped search, w668 composer/queue sync, w671 Goal
progress fixes, w675 Help audit fixes and w679 F1–F3 (preserve search draft, serialize window saves, drop
stale tree snapshots; a8364714), merged at b0e012c8. app.js and the Help hook table / H08 inventory did
not move.

## 2. Pin reconciliation (current-provenance layer only)

### 2.1 H08 validation evidence — `pinRefreshW678`

`reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`:

- `pinnedInputs.v3ClientSha256`: `742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20`
  → `c6b45e87041078b604d5cb7aa545373c101d872afc005d9423abcca7964f5168`.
- Added `pinRefreshW678`: by `w678-current-pins`, task `CURRENT-PINS-UX`, branch
  `swarm/current-validation-pins-ux`, worktree `.worktrees/worker-678-current-pins`, baseCommit
  `b0e012c80f5b7696b3faa1f4844214f53fe8f65a`, asOf 2026-12-24, `changedPins: ['v3ClientSha256']`.
  `v3Client`: before `742697b4…` / 2,831,781 B / 33,241 lines; after `c6b45e87…` / 2,847,346 B / 33,514 lines.
- Added `verdict.pinsRefreshedByW678: "w678-current-pins"`.
- Recorded `helpSource` in the W678 block: sealed snapshot pin (`cda7202d…`) retained; live
  `b424d19d…` / 622,186 B / semantic `69918ba7…` / v1.4.6 / reviewed:false; `helpContentEdited: true`
  (w667 + w675 edited live Help source after this snapshot was sealed); `noUiHookChanges: true`,
  `h08InventoryUnchanged: true`, `noGoClaimed: true`.
- `unchangedInputs` (all verified against current files): `helpSourceSha256`, `h08InventorySha256`,
  `w487AuditEvidenceSha256`, `h08RefreshDocSha256`, `h08InventoryDocSha256`, `w487AuditDocSha256`,
  `helpSourceVersion`.
- `reviewUnchanged`: reviewed:false · 18 criticalSafetyArticles · independentReview 0/18 ·
  coverageGate RED · benchmarkReviewed:false.
- Historical pin blocks (…W527…W652) and every sealed snapshot digest are unchanged; no plan/report
  digest, count, mapping, observedAt or verdict was rewritten.

### 2.2 Test files updated (7)

| File | Change |
|---|---|
| `v10-h08-help-ui-inventory-validation.test.js` | current `pinnedInputs.v3ClientSha256` literal; W652 block kept historical (`afterSha256` no longer equals the live pin; bytes/lines literals); new W678 block assertions; header note |
| `v10-help-new-ui-triggers.test.js` | current `pinnedInputs.v3ClientSha256` literal; W652 `afterSha256` now != live pin; new W678 block assertions (+ byte/line recompute from file) |
| `v10-help-pwr-v145-independent.test.js` | `V3_SHA` / `V3_BYTES` / `V3_LINES` → `c6b45e87…` / 2,847,346 / 33,514 |
| `v7-help-pwr-v144.test.js` | same V3 identity constants + test title → W678 current identity |
| `v10-qa01-faultlab-wiring-independent-audit.test.js` | actual v3-client sha/bytes/lines literals; W652 `afterSha256` now != current; new W678 block assertions |
| `v10-qa01-permission-rehearsal-wiring-independent-audit.test.js` | actual v3-client sha/bytes/lines literals; W652 `afterSha256`/bytes literals kept historical (`!=` current); new W678 block assertions |
| `v10-ux-help-search-independent-audit.test.js` | AUDIT-04 stale source literal: `const canSteer = ['queued','waiting'].includes(row.status)` → `const canSteer = queueRowSteerable(row)` plus the full helper predicate (queued/waiting, not tombstoned, cancel_requested 0) |

No assertion was weakened: the historical W652 pins are still asserted at their recorded values and are
explicitly asserted `!=` the current live identity; the new W678 block is asserted end-to-end.

## 3. R01 real-source manifest

Regenerated **once** from this final candidate after the pin/doc commit with
`node scripts/build-source-manifest-evidence.mjs --channel stable --now <iso>` and committed as a
reports-only commit (reports/ is excluded from the source manifest, so the source snapshot stays this
candidate). Gate remains honestly **blocked / releaseReady:false**, digest valid, no artifacts, no
signing upgrade, no build timestamp invented; exact file count / bytes / digest are in
`reports/evidence/v10-r01-real-source-manifest-2026-12-23.json`.
`node --test apps/local-runtime/test/v10-r01-real-source-manifest.test.js` — **6/6 pass**.

## 4. Verification (targeted, keychain-free)

| Check | Result |
|---|---:|
| Modified-file focused rerun (7 test files) | 78 tests · 77 pass · 0 fail · 1 opt-in skip |
| Help + H08 (`v7-help-*`, `v10-help-*`, `v10-h08-*`) | 128 tests · 121 pass · 0 fail · 7 skip |
| QA01 (`v10-qa01-*`) | 91 tests · 91 pass · 0 fail |
| R05 (`v10-r05-*`) | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 (`v10-r02-*`) | 173 tests · 158 pass · 0 fail · 15 skip |
| R03 (`v10-r03-*`) | 34 tests · 34 pass · 0 fail |
| UX (`v10-ux-*`) | 92 tests · 89 pass · 0 fail · 3 skip |
| Broad `*validation*.test.js` | 638 tests · 614 pass · 1 env-only fail · 23 skip |
| `*independent*` + `*audit*` | 335 tests · 330 pass · 0 fail · 5 skip |
| pwr/stop-control/p012/a1-06 group | 204 tests · 186 pass · 1 env-only fail · 17 skip |
| local pipeline + workflow triggers + ledger + r01 | 54 tests · 53 pass · 0 fail · 1 opt-in skip (after R01 refresh) |

Also verified after the c120691e validator exact-gate fix: `v10-local-workflow-triggers.test.js` **9/9 pass**
(previously the approval-required job's `!=` if satisfied the validator scan; fixed upstream).

## 5. Residual failures / limits

- **Environment-only (worktree has no local `node_modules`)**: `v7-p003-egress-consume-once-validation.test.js`
  W518 pre-fix sensitivity fails with "main repo node_modules is available for the temp child"; the
  same failure was documented by the W617 batch. The single skip in the local/R01 group is the opt-in
  `SHALL_V10_PACKAGED_RELEASE_ADAPTER=1` live test.
- No full `npm test`, no Keychain/SecureStore/credentials test, no Chromium/opt-in live rerun.
- Pin equality is exact for b0e012c8 only; any later edit to a fingerprinted file needs another chained refresh.
- Historical W652 and earlier pin blocks, docs and frozen evidence snapshots untouched. Only the live
  pin fields named in §2 changed.
- Help stays RED / reviewed:false / 18 critical pending / 0/18 independent; no qualification or release GO claimed.


## 6. W678Final — post-integration re-pin at e144ba03

After the lead integrated w684 keyed restore-evidence authenticity + w686 audit, w685 mobile polish,
w680 F4 remainder and w682 live UX evidence, the current-validation pins were re-measured and re-pinned
at **e144ba0316d21ef4791cf78ab659a2472a0a4ddc**. The W678 block stays frozen at b0e012c8.

- v3-client **33,520 lines · 2,847,906 bytes** · SHA-256
  `7a472df9b36bb0d98c23a4d7f814282426f6014f5cf22baf48c65a6055bf4073`
  (was 33,514 / 2,847,346 / `c6b45e87…`). Only ef724b7b (w685 mobile polish: compact phone
  topbar/composer, isolate RTL numeric chips) moved v3-client since b0e012c8.
- app.js unchanged 16,284 / 1,003,917 / `bcfa2169…`; live Help source unchanged 622,186 B /
  `b424d19d…` (v1.4.6, reviewed:false) with sealed snapshot pin `cda7202d…` retained;
  H08 inventory hash `5b275cfa…`, counts 1039/997/42/95.96% RED / 164 triggers, hook table
  384/132/176 and review state unchanged.
- H08 validation evidence: `pinnedInputs.v3ClientSha256` `c6b45e87…` → `7a472df9…`; added
  `pinRefreshW678Final` (by `w678-current-pins-final`, task `CURRENT-PINS-UX`, baseCommit
  `e144ba03…`, `changedPins: ['v3ClientSha256']`, before 33,514 / 2,847,346 / `c6b45e87…`,
  after 33,520 / 2,847,906 / `7a472df9…`, `helpContentEdited:false`, `noUiHookChanges:true`,
  `h08InventoryUnchanged:true`, `noGoClaimed:true`) and `verdict.pinsRefreshedByW678Final`.
- Tests re-pinned (6 files): `v10-h08-help-ui-inventory-validation`, `v10-help-new-ui-triggers`,
  `v10-help-pwr-v145-independent`, `v7-help-pwr-v144`, `v10-qa01-faultlab-wiring-independent-audit`,
  `v10-qa01-permission-rehearsal-wiring-independent-audit`; W678 pins kept historical and asserted
  `!=` live; W678Final block asserted end-to-end. `v10-ux-help-search-independent-audit` needed no
  change at e144ba03.
- R01 real-source manifest regenerated once from the final candidate after this doc's commit
  (`--channel stable`); gate stays blocked / releaseReady:false; `v10-r01-real-source-manifest.test.js`
  6/6 pass; exact file count / bytes / digest are in the evidence file.

### Verification at e144ba03 (targeted, keychain-free)

| Check | Result |
|---|---:|
| Modified-file focused rerun (6 test files) | 67 tests · 66 pass · 0 fail · 1 opt-in skip |
| Help + H08 | 128 tests · 121 pass · 0 fail · 7 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX (`v10-ux-*`, incl. w685 mobile polish + w682 live evidence) | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 (incl. w684 keyed authenticity) | 186 tests · 171 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| Broad `*validation*.test.js` | 638 tests · 614 pass · 1 env-only fail · 23 skip |
| `*independent*` + `*audit*` | 342 tests · 337 pass · 0 fail · 5 skip |
| pwr/stop-control/p012/a1-06 group | 204 tests · 186 pass · 1 env-only fail · 17 skip |
| local pipeline + workflow triggers + ledger + r01 | 54 tests · 53 pass · 0 fail · 1 opt-in skip (after R01 refresh) |

Residual failures are the same environment-only two documented in §5 (W518 temp-child node_modules,
SW-586 host CSS worktree node_modules path); no pin failures remain. No product logic edits, no push.


## 7. W678Final app.js pin refresh at 0cb4424b

The lead integrated W683-F1 proactive failsafe (f8b82487) + its independent audit (014c65ec) on top
of 0513f919. **app.js** moved to **16,284 lines / 1,004,096 bytes / SHA-256
`a89be03e3380dbea66401cbfe78dbf2fb62ad80286dba4e509a6ef1d3dd53f00`** (was 1,003,917 / `bcfa2169…`).
v3-client is unchanged 33,520 / 2,847,906 / `7a472df9…`; live Help source unchanged 622,186 B /
`b424d19d…` v1.4.6 (sealed pin `cda7202d…`); H08 inventory hash `5b275cfa…`, counts
1039/997/42/95.96% RED / 164 triggers, hook table 384/132/176 and reviewed:false / 18 pending /
0/18 independent unchanged.

### Pins updated (current-provenance layer only; historical blocks untouched)

- `v7-help-pwr-v144.test.js` + `v10-help-pwr-v145-independent.test.js`: `APP_SHA`
  `bcfa2169…` → `a89be03e…`; line count 16,284 stays. `reports/evidence/v7-help-pwr-v146-2026-12-23.json`
  `domHooks.appJs.sha256` → `a89be03e…`, `bytes` 1,003,917 → 1,004,096, `appJsUnchanged:true`.
- `v7-p010-release-runtime-build-observation-validation.test.js`: app.js bytes 1,003,917 → 1,004,096 and
  SHA-256 → `a89be03e…`; evidence `underTest.appJsSha256` / `appJsBytes` /
  `thisValidationTestSha256` updated; W617 block `changedUnderTestHashes` after values refreshed and
  `reconciledByW678Final` added. Findings W554-F1/F2 lows + W554-O1 info, 14 tests, counts and verdict
  unchanged.
- `v7-p108-project-graph-route-wired-validation.test.js`: `BASE_SOURCE_DIGESTS['…/app.js']` →
  `a89be03e…`; evidence `observed.source.baseSourceDigests['…/app.js']` and W617
  `changedDigests[0].after` updated; `reconciledByW678Final` added. 64 evaluations / findings / verdict
  unchanged.
- R05 chain (app.js is not directly in w570's 22 refs; the cascade is through the evidence JSONs/tests):
  - w417 `v10-r05-additional-fault-evidence`: 2/9 fingerprints changed (own test, app.js); W617 block re-pinned in place.
  - w434 `v10-r05-watchdog-quota-validation`: 4/12 changed (app.js, w417 test, w417 JSON, own test).
  - w436 `v10-r05-remaining-fault-scenarios`: 1/12 changed (w417 JSON), own test/doc untouched.
  - w480 `v10-r05-evidence-chain-validation`: 5/15 changed (w417/w434/w436 JSONs, w417/w434 tests).
  - w560 `v10-r05-watchdog-stall-exhaustion-evidence`: 2/9 changed (w417 JSON, w436 JSON); W617 block re-pinned in place.
  - w570 `v10-r05-strict-nine-scenario-validation`: 7/22 referenced + 4/5 source-evidence fingerprints +
    3 historical file SHA-256 pins (w417/w436/w560 JSONs) refreshed; W617 block counts 7 / 4 / 3;
    its test updates `HISTORICAL_PINS` fileSha256 (w417/w436/w560), `W434_PIN.fileSha256`, and
    `refreshW617.changedFingerprintCount = 7`.
  - w573 `v10-r05-strict-unified-report-independent-validation`: 2/3 underTest files (w570 evidence JSON
    and test) + 3 historicalEvidence hashes (w417/w436/w560); its test updates the matching
    `HISTORICAL_PINS` hashes; `amendmentW617.reconciledByW678Final` added.
  Every W617 current block carries `reconciledByW678Final` with the prior W627 after values; W601 and
  earlier blocks, sealed plan/report digests, counts and fail verdicts are unchanged.
- `v7-high-findings-ledger-accuracy-audit-2026-12-23.json`: 3/11 inputs refreshed (w417/w436/w480 evidence
  JSONs), `inputPinRefreshW678Final` added (unchangedInputCount 8); its ledger rows/counts unchanged
  (70 rows 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN). `v10-high-findings-ledger-validation.test.js` now
  chains W632 after values through W678Final before the current pins; `newFilesSha256` for that test
  updated. Ledger 17/17 pass.

R01 real-source manifest regenerated once from the final candidate after this doc's commit
(`--channel stable`); gate stays blocked / releaseReady:false; R01 manifest test 6/6 pass.

### Verification at 0cb4424b (targeted, keychain-free)

| Check | Result |
|---|---:|
| All 9 modified test files together | 105 tests · 105 pass · 0 fail |
| Help + H08 | 128 tests · 121 pass · 0 fail · 7 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 (incl. W683-F1) | 201 tests · 186 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| Broad `*validation*.test.js` | 638 tests · 614 pass · 1 env-only fail · 23 skip |
| `*independent*` + `*audit*` | 352 tests · 347 pass · 0 fail · 5 skip |
| pwr/stop-control/p012/a1-06 group | 204 tests · 186 pass · 1 env-only fail · 17 skip |
| local pipeline + workflow triggers + ledger + r01 | 54 tests · 53 pass · 0 fail · 1 opt-in skip (after R01 refresh) |

No pin failures remain; the only failures are the same two environment-only worktree node_modules cases
(W518 temp-child node_modules, SW-586 host CSS). No product logic edits, no push.


## 8. W678HelpUiScope v3-client pin refresh at 8eb2ade0

Integration 8eb2ade0 adds w695 Help UI scope wiring (768e53f5: contextual `?` calls the scoped
`GET /api/v1/help/context` with helpId + verified screen; Help Center search is scoped by
helpId/screen with clear-scope and fail-closed invalid/zero state), w696 restore epoch fresh-approval
+ w697 audit (PASS), and the W581-F4 residual hardening. **v3-client** is now
**33,786 lines / 2,864,743 bytes / SHA-256
`7e311674e4cc24cdd175875810efd8f6bef4f930b255055d243f3cc4e7eac4b0`** (was 33,520 / 2,847,906 /
`7a472df9…`). app.js unchanged 16,284 / 1,004,096 / `a89be03e…`; live Help source unchanged
622,186 B / `b424d19d…` v1.4.6 (sealed snapshot pin `cda7202d…`); H08 inventory hash `5b275cfa…`
unchanged, counts 1039/997/42/95.96% RED / 164 ? triggers, hook table 384/132/176, reviewed:false /
18 critical pending / 0/18 independent / coverage RED / benchmark unreviewed unchanged.
No live H08 browser re-run was performed; the sealed inventory evidence is unchanged.

- H08 validation evidence: `pinnedInputs.v3ClientSha256` `7a472df9…` → `7e311674…`; added
  `pinRefreshW678HelpUiScope` (by `w678-current-pins-scope`, task `CURRENT-PINS-UX`, baseCommit
  `8eb2ade0…`, `changedPins: ['v3ClientSha256']`, before 33,520 / 2,847,906 / `7a472df9…`,
  after 33,786 / 2,864,743 / `7e311674…`, `helpContentEdited:false`, `noUiHookChanges:true`,
  `h08InventoryUnchanged:true`, `noGoClaimed:true`) and `verdict.pinsRefreshedByW678HelpUiScope`.
  Prior W678Final block stays frozen at e144ba03.
- Six test files re-pinned: `v10-h08-help-ui-inventory-validation`, `v10-help-new-ui-triggers`,
  `v10-help-pwr-v145-independent`, `v7-help-pwr-v144`, `v10-qa01-faultlab-wiring-independent-audit`,
  `v10-qa01-permission-rehearsal-wiring-independent-audit`; prior W678/W678Final pins kept historical
  and asserted `!=` live; the new block asserted end-to-end. No app.js/evidence change needed
  (app.js unchanged).
- R01 real-source manifest regenerated once from the final candidate after this doc's commit
  (`--channel stable`); gate stays blocked / releaseReady:false; R01 manifest test 6/6 pass.

### Verification at 8eb2ade0 (targeted, keychain-free)

| Check | Result |
|---|---:|
| Modified-file focused (6 test files) | 67 tests · 66 pass · 0 fail · 1 opt-in skip |
| Help + H08 (incl. w695 scope wiring tests) | 137 tests · 130 pass · 0 fail · 7 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 (incl. w696/w697) | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| Broad `*validation*.test.js` | 638 tests · 614 pass · 1 env-only fail · 23 skip |
| `*independent*` + `*audit*` | 360 tests · 355 pass · 0 fail · 5 skip |
| pwr/stop-control/p012/a1-06 group | 204 tests · 186 pass · 1 env-only fail · 17 skip |
| local pipeline + workflow triggers + ledger + r01 | 54 tests · 53 pass · 0 fail · 1 opt-in skip (after R01 refresh) |

Residual failures are the same two environment-only worktree node_modules cases (W518, SW-586);
no pin failures remain. No product logic edits, no push.


## 9. W678HelpUiFixes v3-client pin refresh at 00c0baab

Integration 00c0baab adds w695 Help UI fixes for w699 F1/F2/F2-empty/F3 (39987273: reset invalid
context, normalize blank helpId, restore search focus) + the w699 independent live audit evidence
(852f6c32), plus the local-only L4 wall-budget option. **v3-client** is now
**33,802 lines / 2,865,675 bytes / SHA-256
`906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36`** (was 33,786 / 2,864,743 /
`7e311674…`). app.js unchanged 16,284 / 1,004,096 / `a89be03e…`; live Help source unchanged
622,186 B / `b424d19d…` v1.4.6 (sealed snapshot pin `cda7202d…`); H08 inventory hash `5b275cfa…`
unchanged, counts 1039/997/42/95.96% RED / 164 ? triggers, hook table 384/132/176, reviewed:false /
18 critical pending / 0/18 independent / coverage RED / benchmark unreviewed unchanged.
No live H08 browser re-run was performed; the sealed inventory evidence is unchanged (`w699` has its
own separate live audit evidence).

- H08 validation evidence: `pinnedInputs.v3ClientSha256` `7e311674…` → `906baa76…`; added
  `pinRefreshW678HelpUiFixes` (by `w678-current-pins-fixes`, task `CURRENT-PINS-UX`, baseCommit
  `00c0baab…`, `changedPins: ['v3ClientSha256']`, before 33,786 / 2,864,743 / `7e311674…`,
  after 33,802 / 2,865,675 / `906baa76…`, `helpContentEdited:false`, `noUiHookChanges:true`,
  `h08InventoryUnchanged:true`, `noGoClaimed:true`) and `verdict.pinsRefreshedByW678HelpUiFixes`.
  Prior W678/W678Final/W678HelpUiScope blocks stay frozen.
- Six test files re-pinned: `v10-h08-help-ui-inventory-validation`, `v10-help-new-ui-triggers`,
  `v10-help-pwr-v145-independent`, `v7-help-pwr-v144`, `v10-qa01-faultlab-wiring-independent-audit`,
  `v10-qa01-permission-rehearsal-wiring-independent-audit`; prior pins kept historical and asserted
  `!=` live; the new block asserted end-to-end. app.js/Help evidence unchanged.
- R01 real-source manifest regenerated once from the final candidate after this doc's commit
  (`--channel stable`); gate stays blocked / releaseReady:false; R01 manifest test 6/6 pass.

### Verification at 00c0baab (targeted, keychain-free)

| Check | Result |
|---|---:|
| Modified-file focused (6 test files) | 67 tests · 66 pass · 0 fail · 1 opt-in skip |
| Help + H08 (incl. w699 audit tests) | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| Broad `*validation*.test.js` | 638 tests · 614 pass · 1 env-only fail · 23 skip |
| `*independent*` + `*audit*` | 362 tests · 356 pass · 0 fail · 6 skip |
| pwr/stop-control/p012/a1-06 group | 204 tests · 186 pass · 1 env-only fail · 17 skip |
| local pipeline + workflow triggers + ledger + r01 | 56 tests · 55 pass · 0 fail · 1 opt-in skip (after R01 refresh) |

Residual failures are the same two environment-only worktree node_modules cases (W518, SW-586);
no pin failures remain. No product logic edits, no push.


## 10. Marketplace/commercial integration pin batch at 4a70983d

Integration 4a70983d merges remote main 94caa706 (marketplace/commercial terms; Favorites list toggle,
commercial terms wiring) locally. It adds marketplace migrations 0070/0071 so a fresh `migrate()` is
**70 applied rows**, head **`0071_v8_marketplace_favorites_collections`**, and **175 data tables
(+ schema_migrations = 176)**. It also moves:
- **app.js** -> **16,290 lines / 1,004,369 bytes / `6fee0feff7844616b10e0c5c22e8e1a966ea8f0a3ff44d0483d9bf4d2e6920e9`**
  (was 16,284 / 1,004,096 / `a89be03e…`)
- **v3-client** -> **33,853 lines / 2,871,868 bytes / `b23bc57d2bc2f23bfe765a213013db15a4439bd7c51f84a8d882f1e111f88677`**
  (was 33,802 / 2,865,675 / `906baa76…`)

Live Help source is unchanged (622,186 B / `b424d19d…` v1.4.6, sealed pin `cda7202d…`); H08 inventory
hash `5b275cfa…`, counts 1039/997/42/95.96% RED / 164 triggers, hook table 384/132/176 and
reviewed:false / 18 critical pending / 0/18 independent are unchanged (no live H08 browser re-run).

### Pin updates (current-provenance + migration-count pins only; no product logic edits)

- Migration-count sweep (94 test files / 252 lines): `68`→`70` applied rows, current migration-head
  references `0069_v10_account_security`→`0071_v8_marketplace_favorites_collections`, plus
  table-count pins 171→175 data tables / 172→176 with schema_migrations, and appended the two
  marketplace migrations in the per-test `ran` arrays. Head/index/ordinal fixtures updated
  (`databaseMigrationOrdinal` 69→71, pre-0069 fixtures use migration index 67 instead of
  `MIGRATION_FILES.length - 1`, impossible-count fixtures adjusted to 72, stale-count fixture 69).
- W581-F4 classification docs: added the 4 marketplace tables (`marketplace_assets`,
  `marketplace_favorites`, `marketplace_collections`, `marketplace_collection_items`) as class C
  (catalogue/preference content, not live grants); counts 120→124, class C 18→22, total 171→175
  data tables. The 2 independent W581-F4 audit tests updated to the same counts.
- Help/QA pins: H08 validation evidence `pinnedInputs.v3ClientSha256` 906baa76…→b23bc57d… with new
  `pinRefreshW678Marketplace` block + `verdict.pinsRefreshedByW678Marketplace`; prior blocks frozen.
  6 test files re-pinned (h08 validation, triggers, pwr v144/v145, QA01 faultlab/permission).
  `v7-help-pwr-v146` evidence `domHooks.appJs` updated to 16,290 / 1,004,369 / 6fee0fef….
- app.js pins: current line/bytes/SHA constants in the affected validation/guard tests updated
  (16284→16290, 16285→16291 gate, 1004096→1004369, a89be03e…→6fee0fef…); build-observation validation
  evidence underTest (appJsSha256/appJsBytes/thisValidationTestSha256) and graph validation evidence
  (`observed.source.baseSourceDigests`, `appLines`) updated with `reconciledByW678Marketplace` blocks.
- R05 chain: w417/w434/w436/w480/w560/w570/w573 current fingerprints re-pinned for app.js + changed
  test/evidence bytes (W617 blocks re-pinned in place, W627/W678Final after values preserved in
  `reconciledByW678Marketplace`; W601 and earlier/sealed digests/counts/fail verdicts untouched);
  w570 test HISTORICAL_PINS + W434_PIN hashes updated; w573 underTest/historicalEvidence hashes
  updated. Ledger accuracy audit: 3/11 inputs refreshed + `inputPinRefreshW678Marketplace`; ledger
  validation test chains W632 → W678Final → W678Marketplace → current pins; `newFilesSha256` updated.
  Ledger rows unchanged (70 rows · 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN).
- Help re-audit/view meta count: 47→48 VIEW_META keys, 22→23 unmapped (F-006 remains open);
  AUDIT-04 `EXPERIENCES` literal now includes `'marketplace'`; workspace-tree sidebar modes 3→4.
  `v10-r02-w683-f1-proactive-restore-failsafe.md` app line pin 16284→16290.
- R01 real-source manifest regenerated once from the final candidate after this doc's commit.

### Verification at 4a70983d (targeted, keychain-free)

| Check | Result |
|---|---:|
| All 141 modified test files together | 1213 tests · 1202 pass · 0 fail · 11 skip |
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 362 tests · 356 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 56 tests · 55 pass · 0 fail · 1 skip (after R01 refresh) |

The worktree-local `node_modules` (untracked, removed before commit) was needed for the new
`@shall/shall-marketplace` workspace package and made the previously env-only W518 (and SW-586) runs
pass. No product logic edits; no push. R01 gate stays blocked / releaseReady:false.


## 11. W678MarketplaceUi v3-client pin refresh at ea403fed

Integration ea403fed merges remote main 2276f2ef marketplace UI/skill docs on top of the Phase 2
slices (Providers view + six provider descriptors, fixture provider adapter contract, Collections
and Validate UI, global shall-marketplace agent skill docs). **v3-client** is now
**33,892 lines / 2,877,143 bytes / SHA-256
`e2399455d8d15b1dcb10a267095e996510029428b1ed9b101b5f43573d49ca92`** (was 33,853 / 2,871,868 /
`b23bc57d…`). app.js unchanged 16,290 / 1,004,369 / `6fee0fef…`; live Help source unchanged
622,186 B / `b424d19d…` v1.4.6 (sealed pin `cda7202d…`); H08 inventory hash `5b275cfa…` unchanged,
counts 1039/997/42/95.96% RED / 164 triggers, hook table 384/132/176, reviewed:false / 18 critical
pending / 0/18 independent unchanged. No live H08 browser re-run performed.

- H08 validation evidence: `pinnedInputs.v3ClientSha256` `b23bc57d…` → `e2399455…`; added
  `pinRefreshW678MarketplaceUi` (by `w678-current-pins-marketplace-ui`, task `CURRENT-PINS-UX`,
  baseCommit `ea403fed…`, `changedPins: ['v3ClientSha256']`, before 33,853 / 2,871,868 / `b23bc57d…`,
  after 33,892 / 2,877,143 / `e2399455…`, `helpContentEdited:false`, `noUiHookChanges:true`,
  `h08InventoryUnchanged:true`, `noGoClaimed:true`) and `verdict.pinsRefreshedByW678MarketplaceUi`.
  Prior W678/W678Final/W678HelpUiScope/W678HelpUiFixes/W678Marketplace blocks stay frozen.
- Six test files re-pinned: `v10-h08-help-ui-inventory-validation`, `v10-help-new-ui-triggers`,
  `v10-help-pwr-v145-independent`, `v7-help-pwr-v144`, `v10-qa01-faultlab-wiring-independent-audit`,
  `v10-qa01-permission-rehearsal-wiring-independent-audit`; prior pins kept historical and asserted
  `!=` live; new block asserted end-to-end. No app.js/Help evidence change.
- No code/lock edit was needed for the icon provenance test: the worktree-local untracked
  `node_modules` had `@iconify-json/tabler` 1.2.53 while package-lock now pins 1.2.54; a local copy
  of the locked 1.2.54 (from the already-installed lead worktree) was placed in the untracked
  worktree `node_modules` only. All integration-range changed tests then passed.
- R01 real-source manifest regenerated once from the final candidate after this doc's commit
  (`--channel stable`); gate stays blocked / releaseReady:false; R01 manifest test 6/6 pass.

### Verification at ea403fed (targeted, keychain-free)

| Check | Result |
|---|---:|
| Modified-file focused (6 test files) | 67 tests · 66 pass · 0 fail · 1 opt-in skip |
| All 17 integration-range changed test files | 136 tests · 134 pass · 0 fail · 2 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 362 tests · 356 pass · 0 fail · 6 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 56 tests · 55 pass · 0 fail · 1 skip (after R01 refresh) |

No failures remain; no product logic edits, no push. R01 gate stays blocked / releaseReady:false.


## 12. W678MarketplaceQuickActions v3-client pin refresh at 246d1bcb

Integration 246d1bcb = main 6318ee6f + w701 marketplace quick actions + sidebar roving tab-stop
scope. **v3-client** is now **33,929 lines / 2,879,345 bytes / SHA-256
`5cbff0c1ebef8a865d553f2c727fa80ce54bdebb24bc0a2959b0d44f56e9ce75`** (was 33,892 / 2,877,143 /
`e2399455…`). `sidebarModel.js` changed too (23+ lines; roving tab-stop scope) but is not a pinned
input; the w701 + v65 a11y/rtl/sidebar/quick-actions tests pass unmodified. app.js unchanged
16,290 / 1,004,369 / `6fee0fef…`; Help source unchanged 622,186 B / `b424d19d…` v1.4.6 (sealed pin
`cda7202d…`); H08 inventory hash `5b275cfa…` unchanged, counts 1039/997/42/95.96% RED / 164
triggers, hook table 384/132/176, reviewed:false / 18 critical pending / 0/18 independent
unchanged. No live H08 browser re-run performed.

- H08 validation evidence: `pinnedInputs.v3ClientSha256` `e2399455…` → `5cbff0c1…`; added
  `pinRefreshW678MarketplaceQuickActions` (by `w678-current-pins-quick-actions`, task
  `CURRENT-PINS-UX`, baseCommit `246d1bcb…`, `changedPins: ['v3ClientSha256']`, before
  33,892 / 2,877,143 / `e2399455…`, after 33,929 / 2,879,345 / `5cbff0c1…`,
  `helpContentEdited:false`, `noUiHookChanges:true`, `h08InventoryUnchanged:true`,
  `noGoClaimed:true`) and `verdict.pinsRefreshedByW678MarketplaceQuickActions`.
  All prior blocks (W678 … W678MarketplaceUi) stay frozen.
- Six test files re-pinned: `v10-h08-help-ui-inventory-validation`, `v10-help-new-ui-triggers`,
  `v10-help-pwr-v145-independent`, `v7-help-pwr-v144`, `v10-qa01-faultlab-wiring-independent-audit`,
  `v10-qa01-permission-rehearsal-wiring-independent-audit`; previous W678MarketplaceUi block kept
  historical and asserted != live; new W678MarketplaceQuickActions block asserted end-to-end.
  No app.js/R05/ledger evidence change.
- R01 real-source manifest regenerated once from the final candidate after this doc's commit
  (`--channel stable`); gate stays blocked / releaseReady:false; R01 manifest test 6/6 pass.

### Verification at 246d1bcb (targeted, keychain-free)

| Check | Result |
|---|---:|
| Modified-file focused (6 test files) | 67 tests · 66 pass · 0 fail · 1 opt-in skip |
| All 5 integration-range changed test files | 37 tests · 36 pass · 0 fail · 1 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 362 tests · 356 pass · 0 fail · 6 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 56 tests · 55 pass · 0 fail · 1 skip (after R01 refresh) |

No failures remain; no product logic edits, no push. R01 gate stays blocked / releaseReady:false.

## 13. Vanthor rebrand integration pin + baseline refresh at d60fef1e

Integration d60fef1e = base ceec5232 + 7 Vanthor workstreams + 2 integration test fixes. Read the
current pins from the tree:
- **app.js -> 16,370 lines / 1,009,925 bytes / `b6aedd4e1a45196cd9d3d31677bc953d749a714a427425a30ba42b25321b79ea`**
  (was 16,290 / 1,004,369 / 6fee0fef…)
- **v3-client -> 33,954 lines / 2,881,078 bytes / `aaf0c7c0623b13b8823940bb8476bd9a64b92f0020c0f624e1a8dcdb000115fc`**
  (was 33,929 / 2,879,345 / 5cbff0c1…). This is the final sha after the authorized
  theme-color map fix below (the pre-fix rebrand value was 43c90c26… at the same size).
- v3-shell.js / brand.js / v3-style.css / logoMotion.js / server.js / shell.js also changed by the
  rebrand; Help source is unchanged (622,186 B / b424d19d… v1.4.6, sealed cda7202d…), H08 inventory
  hash 5b275cfa… and counts 1039/997/42/95.96% RED/164, hook table 384/132/176, reviewed:false /
  18 / 0-of-18 unchanged (no live H08 browser rerun).
- **Token audit baseline (SW-422 independent):** raw-hex occurrences 143→181, unique 111→115,
  lines 110→140, in-theme 130→168, in-theme unique 102→106; outside-theme 13/13/7 unchanged;
  client 52/41/23 unchanged. This matches the w703 conformance baseline of 181/168.
- **UX responsive-shell independent audit:** rebased to the Vanthor CSS. The appended V10 block is
  still the exact tail; the rebranded prefix hash is
  `fb53a9b06954d3fe534d70e49f79dd2231765fd7e224605da76dcb774b9f364f` (historical 11f90 base hash
  4d5da520… kept). Raw-hex 181 (was 143) and custom-property definitions 316 (was 286) are pinned;
  the Vanthor palette accounts for +38 hex and +30 properties. theme-color metas are the two
  `media=(prefers-color-scheme)` light `#F4F3EF` / dark `#141614` tags, and the inline bootstrap
  and client applyTheme both use the same map (midnight #0b1020 / high-contrast #000000 preserved).

### Authorized source fixes (kept minimal; no masking)

1. `packages/shall-product/src/releaseProvenance.js` `RELEASE_CHANNEL_PLAN` appNames match the
   canonical Vanthor channel labels: stable `Vanthor`, development `Vanthor Dev`, beta
   `Vanthor Beta`; ids/bundle/profile/port untouched. Tests asserting the old literals updated
   (beta-channel validation/beta-channel/runtime).
2. `apps/local-runtime/src/v3-client.js` `applyTheme` theme-color map aligned to the inline v3-shell
   bootstrap: `midnight #0b1020`, `high-contrast #000000`, `dark #141614`, light `#F4F3EF`.
   Old `#171512/#f6f2eb` literals removed. This is why the final v3 sha is aaf0c7c0….
3. `scripts/build-windows-portable.mjs` `stageWindowsPackage` now also removes
   `brand/vanthor/app-icons/macos` (alongside legacy `brand/shall-53B/derivatives/macos`) so the
   Windows payload contains no macOS-only artifact. No other staging script needed the new path.
4. `v10-ux-responsive-shell-independent-audit.test.js` rebased as described above; behavioral
   assertions retained and historical 11f90 constants/hashes preserved.
5. `v10-r02-disposable-restore-rehearsal.test.js`: `sourceFilesReferencingEitherModule` now includes
   `vanthorDataCompat.js` (compat inventory text references only; no import/wiring change).

### Pin/evidence refresh

- app.js numeric/sha pins: 16290→16370, 16291→16371 (line gates), 1004369→1009925,
  6fee0fef→b6aedd4e across the 23 affected test files and the build-observation, graph, R05,
  ledger and v146 evidence.
- H08 validation evidence: pinnedInputs.v3ClientSha256 → aaf0c7c0…; added
  `pinRefreshW678VanthorRebrand` / verdict `pinsRefreshedByW678VanthorRebrand` (before 5cbff0c1…,
  after aaf0c7c0…, bytes 2881078, lines 33954); all prior blocks frozen.
- six Help/QA01 pin tests re-pinned: v10-h08-help-ui-inventory-validation, v10-help-new-ui-triggers,
  v10-help-pwr-v145-independent, v7-help-pwr-v144, both QA01 independent audits. Previous
  W678QuickActions block kept historical; new W678VanthorRebrand block asserted end-to-end.
  v7-help-pwr-v146 evidence domHooks.appJs -> 16370 / 1009925 / b6aedd4e.
- R05 chain: w417/w434/w436/w480/w560/w570/w573 current fingerprints re-pinned for app.js plus the
  changed test/evidence bytes (W617 blocks in place; W627/W678Final/W678Marketplace after values
  preserved via reconciledByW678VanthorRebrand; sealed plan/report digests, counts and fail verdicts
  unchanged). w570/w573 test HISTORICAL_PINS updated.
- Ledger accuracy audit: 3/11 R05 evidence inputs refreshed; added
  `inputPinRefreshW678VanthorRebrand`; ledger validation chains W632→W678Final→W678Marketplace→
  W678VanthorRebrand→current; newFilesSha256 for the ledger validation test updated. Ledger rows
  unchanged (70 rows · 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN).
- R02 w683 independent audit doc line pin updated (16290→16370) in
  v10-r02-w683-f1-proactive-restore-failsafe.md. v7-p010 runtime/build observation evidence
  underTest (appJsSha256/appJsBytes/appJsLines, releaseProvenanceCoreSha256 because of fix 1,
  w549TestSha256, thisValidationTestSha256) refreshed with reconciledByW678VanthorRebrand; graph
  evidence observed.source.appLines/baseSourceDigests + W617 digest refreshed with the same block.
- R01 regenerated once from this candidate after the doc commit.

### Verification at d60fef1e + fixes (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 362 tests · 356 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| All 36 rebrand-range changed test files | 307 tests · 300 pass · 0 fail · 7 skip |
| releaseProvenance package | 34 tests · 34 pass |
| Windows staging referenced tests | 41 tests · 40 pass · 0 fail · 1 skip |
| local pipeline + workflow + ledger + r01 | 57 tests · 56 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures after these fixes. No push; the worktree-local untracked node_modules remained.

## 14. Vanthor wave2 + VVA fixes pin refresh at 52d36c7a

Integration 52d36c7a = base 9ea0da85 + wave2 source/packages/docs/assets/evidence + w715 VVA-F1..F4
fixes + independent re-audit PASS. Current pins:
- **app.js -> 16,370 lines / 1,009,935 bytes / `fdc3d186480258dd1fed31bf364f36077bf3a0210d70ae26bf9c4d6bbd56ffc5`**
  (was 16,370 / 1,009,925 / b6aedd4e…; bytes only)
- **v3-client -> 33,954 lines / 2,881,098 bytes / `0c1c2b896dc008bb21f55c7d4bf3255bdcc4ecf83fe571d628ee886c0573a2f5`**
  (was 33,954 / 2,881,078 / aaf0c7c0…; bytes +20)
- v3-style.css, sidebarModel.js, experienceRoute.js and many package source labels changed in wave2;
  Help source 622,186 / b424d19d… v1.4.6 and H08 inventory 5b275cfa… / counts 1039/997/42/95.96%
  RED/164 / hook table 384/132/176 / reviewed:false / 18 / 0-of-18 are unchanged. No token/UX
  audit baseline change was needed (both pass unchanged). No product edits were made.

Pin/evidence refresh:
- app.js byte/sha pins in 6 test files (1009925→1009935, b6aedd4e→fdc3d186; lines 16370 unchanged).
- H08 evidence: `pinnedInputs.v3ClientSha256` aaf0c7c0→0c1c2b89; added
  `pinRefreshW678VanthorWave2` / verdict `pinsRefreshedByW678VanthorWave2` (before aaf0c7c0,
  after 0c1c2b89, bytes 2881098, lines 33954); prior blocks frozen.
- six Help/QA01 pin tests re-pinned: previous W678VanthorRebrand block kept historical and
  asserted != live; new W678VanthorWave2 block asserted end-to-end. v7-help-pwr-v146 evidence
  domHooks.appJs → 16370 / 1009935 / fdc3d186.
- R05 chain (wave2 touched migrate.js, promptQueueOperations.js, v7ContextBackup.js and app.js):
  w417/w434/w436/w480/w560/w570/w573 current fingerprints and changedFingerprint after-values
  refreshed, with `reconciledByW678VanthorWave2` blocks. w436's W617 block now records the
  newly-changed promptQueueOperations.js (before 66598 / ec09c130… → after 66585 / daec2a01…),
  unchangedCount 10→9. w570 W617 counts now 16 / 9 / 8 after reconciliation. w570/w573 test
  HISTORICAL_PINS hashes updated (w417 40984640…, w436 6fdf97b2…, w560 b3f140fe…, w561 4c9e5501…,
  w434 quota 70859a3d…). v10-r05-partial-backup-stop-evidence was re-derived with its
  `SHALL_W561_WRITE_EVIDENCE=1` writer (only the v7ContextBackup fingerprint changed to
  69250 / 8096f11f…); its test passes.
- Ledger accuracy audit: 3/11 R05 evidence inputs refreshed; added
  `inputPinRefreshW678VanthorWave2`; ledger validation chains W632→W678Final→W678Marketplace→
  W678VanthorRebrand→W678VanthorWave2→current; newFilesSha256 updated. Ledger rows unchanged.
- build-observation evidence underTest: appJsSha256/appJsBytes updated, appJsLines=16370,
  releaseProvenanceCoreSha256 and thisValidationTestSha256 updated; graph validation evidence
  app.js digest/after updated. Both carry reconciledByW678VanthorWave2 blocks. v146 evidence
  carries reconcileW678VanthorWave2. R01 regenerated once after this doc commit.

### Verification at 52d36c7a + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 362 tests · 356 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| All 28 wave2-range changed test files | 398 tests · 395 pass · 0 fail · 3 skip |
| local pipeline + workflow + ledger + r01 | 57 tests · 56 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 15. Vanthor wave3 help-source + app-copy pin refresh at a79aab92

Integration a79aab92 = base fee003af + w716 current docs/help JSON migration + w717 app copy + w718
data CLI + docs follow-up. Current pins:
- **app.js -> 16,370 lines / 1,009,957 bytes / `060ea506f1685aa5d214fbffe27ae12c6d544d4fc33d22891b68785a8ceb1277`**
  (was 16,370 / 1,009,935 / fdc3d186…)
- **v3-client unchanged** 33,954 / 2,881,098 / 0c1c2b89…; v3-style unchanged.
- **Help source -> 622,215 bytes / `cf0573beb2ad698f9bbe3577dd1dcca125df1a60de7787708103aa89eceaf923`**
  / semantic **`4a83f0ee1181cf30b16a6b6c4e8af2aa312709d0320ea075ba349198d649e285`**
  (was 622,186 / b424d19d… / semantic 69918ba7…); version 1.4.6, updatedAt 2026-12-23,
  30 articles / 18 critical / 160+160 sections / 60 examples / 101 entries / 72 error codes /
  20 flags / 262 queries unchanged; reviewed:false / RED unchanged.
- Rebuilt help artifacts (w716, builder --now 2026-12-23T00:00:00Z): bundle 2,411,514 B /
  `f46dc7f158de2ee1164902a8c8b7165686f7d998feafce1486f82ab29cb11ffb`, exportDigest
  `362ff216fdbb9cfa458afe6741c728d7013d331d4f9def4a1e7e9a586b8a69ac`; static manifest
  `350f24bd…` (2,942 B); en 486,785 B / `be46e9e4…`; ar 610,022 B / `8baaaf16…`;
  help-package.json 5,386 B / `1b406455…`.
- Help structural digest: benchmark subtree now `40f3004016714f9d468471bab7cdec11c2144826aafe41304d6926ed65471e96`
  (the only changed structural digest; interactiveEntries/reviewQueue/errorCodes/flags/
  localeDirections unchanged); H08 inventory hash 5b275cfa… and counts 1039/997/42/95.96% RED
  unchanged (no live H08 rerun).

Refresh:
- `pinnedInputs`/current Help identity constants updated in 7 Help test files (10 hash/size
  failures) plus bundle/static expected artifacts in v10-help-new-ui-content-validation and the
  ux-help-search independent audit. H08 evidence `pinRefreshW678.helpSource.liveSha256/liveBytes`
  / `liveSemanticHash` refreshed (sealed snapshot pin cda7202d… and all historical blocks stay
  frozen); `helpSourceLiveRefreshW678VanthorWave3` documents the reconciled live mirror.
- v7-help-pwr-v146 evidence domHooks.appJs → 16370 / 1009957 / 060ea506 (historical source fields
  stay sealed); build-observation evidence underTest appJsSha256/appJsBytes (thisValidationTestSha256)
  and graph evidence app digest refreshed with reconciledByW678VanthorWave3.
- R05: wave3 app copy change cascaded through w417/w434/w436/w480/w560/w570/w573; current
  fingerprints and changedFingerprint after values updated with reconciledByW678VanthorWave3;
  w570/w573 HISTORICAL_PINS updated (w417 562c62ea…, w436 ec29b7c7…, w560 f5002c88…, w434 quota
  ea5d50ad…; w561 unchanged 4c9e5501…). w570 counts left at the wave2 reconciled 16/9/8.
- Ledger accuracy audit: 3/11 R05 inputs refreshed + `inputPinRefreshW678VanthorWave3`; ledger
  validation chain extended through W678VanthorWave3; newFilesSha256 updated; ledger rows unchanged.
- R01 regenerated once after this doc commit.

### Verification at a79aab92 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 362 tests · 356 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| 9 wave3-range changed test files | 101 tests · 100 pass · 0 fail · 1 skip |
| union of 108 rebrand-range changed test files | 1142 tests · 1127 pass · 1 fail* · 14 skip |
| v64-package isolated re-run after the flake | 6 tests · 6 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 57 tests · 56 pass · 0 fail · 1 skip (after R01 refresh) |

\* Concurrent union run hit `hdiutil: create failed - Resource busy` in v64-package's real DMG
build; it passes 6/6 when run isolated (no pin change involved). No residual failures.

## 16. Vanthor wave4 test/allowed-fixture + audit-evidence pin refresh at 3017ea02

Integration 3017ea02 = base 5b545eba + tests/compat allowlist + non-test script comment cleanup +
migration E2E test/evidence/docs + independent security audit + NOTICE. Product source is unchanged:
app.js 16,370 / 1,009,957 / 060ea506…, v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help source
622,215 / cf0573be… (semantic 4a83f0ee…), H08 counts all unchanged.

No listed pin/audit/harness test failed at this head (validation, audit, Help, QA01, UX, R05, R02,
R03, extra and all 22 wave4-range changed test files pass). The only stale **current** evidence was
the build-observation validation snapshot: wave4's allowlist/compat edits changed
`v7-p010-release-runtime-build-observation.test.js` (w549TestSha256 8a1973f0→47cd36f7…) and
`v7-p010-release-runtime-build-observation-validation.test.js` (thisValidationTestSha256
477a7269→0562ccbc…). Those two underTest fields and their W617 changedUnderTestHashes entries were
refreshed with `reconciledByW678VanthorWave4`; all other underTest hashes were already current and
were left untouched. No R05 or ledger input source fingerprint moved (both suites pass without
edits). R01 regenerated once after this doc commit; its 30 newly-changed file hashes are replaced by
the fresh manifest.

### Verification at 3017ea02 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| All 22 wave4-range changed test files | 227 tests · 224 pass · 0 fail · 3 skip |
| local pipeline + workflow + ledger + r01 | 57 tests · 56 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 17. Vanthor wave5 About build provenance + guarded deploy pin refresh at 13786c48

Integration 13786c48 = base 075e5344 (wave4 + security-audit test fix) + w724 About build SHA +
guarded deploy script/tests/docs. Product app/v3/Help are unchanged: app.js 16,370 / 1,009,957 /
060ea506…, v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
H08 counts unchanged. `packaging/macos/native/ShallHost.swift`, `scripts/deploy-macos-dev.sh`,
`scripts/local/deploy-macos-dev-helpers.mjs`, the About/deploy tests and docs changed.

No current pin/audit/policy test failed and no R05/ledger fingerprint source moved. Evidence scan
found only R01 still contained old hashes for the wave5-changed Swift file, the security-audit test
and the security-audit doc; R01 was regenerated once after this doc commit, replacing those hashes
and refreshing the whole manifest to the current tree. All other evidence hashes were already
current or historical by design.

### Verification at 13786c48 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| wave5 changed tests (about-deploy + security audit) | 29 tests · 29 pass · 0 fail |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 57 tests · 56 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 18. Final pre-deploy allowlist/policy docs pin check at 7176f3f6

Head 7176f3f6 = c47ff84c (Linux-safe About/deploy test skips) + w720 allowlist/policy/workstream docs
for vanthor-about-deploy tests. Product app/v3/Help/Swift pins are unchanged: app.js 16,370 /
1,009,957 / 060ea506…, v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be…
semantic 4a83f0ee…, ShallHost.swift 214,707 / 5e084289…. No current pin/audit/policy test failed;
R05 and ledger inputs unchanged. Evidence scan found only R01 held old hashes for the six
wave6-changed files (two tests, three workstream docs, scripts/branding/allowlist.json); R01 was
regenerated once after this doc commit.

Verification: validation 638 · 615 pass · 23 skip; independent+audit 380 · 374 pass · 6 skip;
changed tests (about-deploy + tests-compat policy) 16/16; R01 manifest test 6/6; local
pipeline+workflow+ledger+r01 57 · 56 pass · 0 fail · 1 skip. No residual failures; no push.

## 19. Vanthor VSA data-compat wording/env-alias fixes pin check at 4bd9afb3

Head 4bd9afb3 = main 070265cf + w725 VSA-F1/F2/F3 fixes in `vanthorDataCompat.js` and
`vanthorIdentity.js` (+ tests/docs). app.js 16,370 / 1,009,957 / 060ea506…, v3-client 33,954 /
2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…, H08 counts all unchanged.
No current pin/audit/policy test failed and R05/ledger/build-observation inputs did not move
(all suites pass without edits). Evidence scan found only R01 still had old hashes for the eight
wave7-changed files; R01 was regenerated once after this doc commit.

Verification: validation 638 · 615 pass · 23 skip; independent+audit 380 · 374 pass · 6 skip;
wave7 changed tests (data-compat + runtime identity) 47/47; Help 143 · 135 pass · 8 skip; QA01
91/91; UX 96 · 91 pass · 5 skip; R05 108 · 105 pass · 3 skip; R02 216 · 201 pass · 15 skip; R03
34/34; pwr/stop/p012/a1-06 204 · 187 pass · 17 skip; R01 6/6; local 57 · 56 pass · 0 fail · 1 skip.
No residual failures; no push.

## 20. Reviewed baseline allowlist / guard-clean pin check at 8f79769e

Head 8f79769e = main 26c05f7f + w720 reviewed baseline allowlist/policy docs. `scripts/branding/allowlist.json`
and the historical-allowlist/tests-compat policy tests/docs changed; product app/v3/Help/source
pins are unchanged (app 16,370/1,009,957/060ea506…, v3 33,954/2,881,098/0c1c2b89…, Help 622,215 /
cf0573be… semantic 4a83f0ee…, H08 unchanged). No pin/audit suite failed (validation 638, audit 380)
and the wave8 policy tests pass 12/12. Evidence scan found only R01 still held old hashes for the
changed allowlist/policy files; R01 was regenerated once after this doc commit.

Guard on the committed tree: `node scripts/branding/check-legacy-branding.mjs --json` **exit 0**;
3,604 files listed / 2,533 scanned, 3,921 findings all allowlisted (0 unallowed), 466 allowlist
entries all matched, 0 unused/errors/expired. Verification: R01 manifest test 6/6; local
pipeline+workflow+ledger+r01 57 · 56 pass · 0 fail · 1 skip. No residual failures; no push.

## 21. Blocking branding guard L0 pin check at 17021080

Head 17021080 = main 7193a20e + w726 blocking branding guard L0 (pipeline/test/docs). `scripts/local/pipeline.mjs`
now treats the legacy-brand guard as a blocking L0 verified check when present (exit 0 passes, exit 1
unallowed and exit 2 invalid/expired allowlist fail L0); the local pipeline test, `scripts/local/README.md`
and the brand-guard workstream doc were updated. Product pins are unchanged (app 16,370 / 1,009,957 /
060ea506…, v3 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…, H08 unchanged).
Validation 638 (615 pass) and audit 380 (374 pass) pass; wave9 pipeline/policy tests pass 31/31.

Guard verification on the committed tree: `node scripts/branding/check-legacy-branding.mjs --json` exit 0
(3,921 findings / 3,921 allowlisted / 0 unallowed; 466/466 entries matched; 0 errors/expired) and
`node scripts/local/pipeline.mjs L0` **PASSED (verified), exit 0** — the blocking `branding-guard` step
PASSED with 3921 findings / 3921 allowlisted / 0 unallowed; 466 entries, 0 errors, 0 expired; all
syntax/manifest/workflow-trigger/secret-scan/branding-guard verified checks passed. Evidence scan:
only R01 still had old hashes for the four wave9-changed files; R01 was regenerated once after this
doc commit. No residual failures; no push.

## 22. w727 B2 routing explain endpoint app.js pin refresh at 15bccf07

Head 15bccf07 = main 0e5797ef + w727 B2 read-only provider-routing-explain endpoint (new
providerRoutingExplain.js + v7RoutingTeamRuntime.js, app.js +1 line). Current pins:
- **app.js -> 16,371 lines / 1,010,062 bytes / `a2777ee759bfb0d8d0f22ebdfab53b1406ac243e82d222aed36c32b70d54b883`**
  (was 16,370 / 1,009,957 / 060ea506…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 counts unchanged. New v7-routing-explain test passes 6/6.

Refresh: app line pins 16370→16371 and budgets 16371→16372, bytes 1009957→1010062,
sha 060ea506→a2777ee7 across 30 test files; v7-p010-build-observation-validation, graph
validation, v146, R05 evidence and ledger evidence current hashes refreshed. R05
w417/w434/w436/w480/w560/w570/w573 fingerprints + changed afters re-pinned with
`reconciledByW678B2Routing`; HISTORICAL_PINS updated (w417 45125903…, w436 06823ee9…, w560
f33c2e15…, w434 quota 675c2877…). Ledger accuracy audit: 3/11 R05 inputs +
`inputPinRefreshW678B2Routing`, ledger validation chain extended beyond W678VanthorWave3;
newFilesSha256 updated; ledger rows unchanged. Build-observation underTest appJsSha256/appJsBytes/
appJsLines 16371/w549TestSha256/thisValidationTestSha256 and graph app digest refreshed with
reconciledByW678B2Routing; v146 domHooks.appJs → 16371 / 1010062 / a2777ee7. R02 w683 doc line pin
16370→16371 in v10-r02-w683-f1-proactive-restore-failsafe.md. R01 regenerated once after this
doc commit.

### Verification at 15bccf07 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v7-routing-explain test | 6 tests · 6 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 23. w728 B2 provider updates plan endpoint app.js pin refresh at feb19a84

Head feb19a84 = main 06a80491 + w728 B2 read-only provider-updates-plan endpoint (new
providerUpdatesPlan.js + v7RoutingTeamRuntime.js, app.js +1 line). Current pins:
- **app.js -> 16,372 lines / 1,010,177 bytes / `a54f6ce8a5d8f4a7e66d3bb7c3d93f3ee2884251aef1e449ace21dd31f447d07`**
  (was 16,371 / 1,010,062 / a2777ee7…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v7-routing-updates-plan test passes 5/5.

Refresh: app line pins 16371→16372, budgets 16372→16373, bytes 1010062→1010177, sha
a2777ee7→a54f6ce8 across 30 test files. R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678B2UpdatesPlan`); HISTORICAL_PINS updated (w417
88adef2c…, w436 609f694c…, w560 56a0b5f2…, w434 quota 12a1aa8a…). Ledger accuracy audit
`inputPinRefreshW678B2UpdatesPlan` (3/11 inputs) + validation chain extended; newFilesSha256
updated. build-observation underTest appJsSha256/appJsBytes/appJsLines 16372/w549TestSha256/
thisValidationTestSha256 and graph evidence app digest refreshed with `reconciledByW678B2UpdatesPlan`;
v146 domHooks.appJs → 16372 / 1010177 / a54f6ce8. R02 w683 doc line pin 16371→16372. R01
regenerated once after this doc commit.

### Verification at feb19a84 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v7-routing-updates-plan test | 5 tests · 5 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 24. w729 B1 schedule delivery projection app.js pin refresh at 7e1d02bd

Head 7e1d02bd = main d25dff36 + w729 B1 read-only schedule delivery/blocker projection (new
schedules.js method, app.js +2 lines). Current pins:
- **app.js -> 16,374 lines / 1,010,622 bytes / `af7a80b79c30f8679dc3d506b2a88db2e581e6ac4fc5329dc7bd4b77f7b7530a`**
  (was 16,372 / 1,010,177 / a54f6ce8…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v7-schedules-delivery-projection test passes 6/6.

Refresh: app line pins 16372→16374, budgets 16373→16375, bytes 1010177→1010622, sha
a54f6ce8→af7a80b7 across 30 test files. R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678B1Schedule`); HISTORICAL_PINS updated (w417 2b8b778d…,
w436 62359f83…, w560 a38b94e0…, w434 quota 081d2ca3…). Ledger accuracy audit
`inputPinRefreshW678B1Schedule` (3/11 inputs) + validation chain extended beyond
W678B2UpdatesPlan; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678B1Schedule`; v146 domHooks.appJs → 16374 / 1010622 / af7a80b7. R02 w683 doc
line pin 16372→16374. R01 regenerated once after this doc commit.

### Verification at 7e1d02bd + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v7-schedules-delivery-projection test | 6 tests · 6 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 25. w730 B1 schedule history pagination app.js byte/sha pin refresh at 7c7c6f10

Head 7c7c6f10 = main 4e54aa8e + w730 B1 bounded keyset pagination for schedule history
(schedules.js + same-line app.js edits). app.js line count stays **16,374 lines**; bytes/sha move:
- **app.js -> 16,374 lines / 1,010,714 bytes / `adb170e1bc2ed30ecac455427fe834788445d5dc0b854294f6aca937cbf120e4`**
  (was 16,374 / 1,010,622 / af7a80b7…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v7-schedules-history-pagination test passes 5/5.

Refresh: app bytes 1010622→1010714 and sha af7a80b7→adb170e1 across the 6 test files that pin
them (line numbers/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573
fingerprints and changed afters re-pinned (`reconciledByW678B1History`); HISTORICAL_PINS updated
(w417 8cbbf64b…, w436 f14bf4e6…, w560 1d5d5138…, w434 quota bac6988d…). Ledger accuracy audit
`inputPinRefreshW678B1History` (3/11 inputs) + validation chain extended beyond W678B1Schedule;
newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/appJsLines 16374/
w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed with
`reconciledByW678B1History`; v146 domHooks.appJs → 16374 / 1010714 / adb170e1. R01 regenerated
once after this doc commit.

### Verification at 7c7c6f10 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v7-schedules-history-pagination test | 5 tests · 5 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 26. w731 B4 reliability diagnostics app.js byte/sha pin refresh at e23b1139

Head e23b1139 = main 41203885 + w731 B4 read-only reliability diagnostics projection (new
reliabilityDiagnostics.js, same-line app.js edits). app.js line count stays **16,374 lines**;
bytes/sha move:
- **app.js -> 16,374 lines / 1,010,998 bytes / `6356f2829ecca8ff9d4acabee31f244adec32b2b8aaefc8b1f5fe73e97d3bd3f`**
  (was 16,374 / 1,010,714 / adb170e1…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v10-b4-reliability-diagnostics test passes 8/8.

Refresh: app bytes 1010714→1010998 and sha adb170e1→6356f282 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678B4Reliability`); HISTORICAL_PINS updated (w417
bbbdfd30…, w436 8712731c…, w560 03baf5e9…, w434 quota 71e57ebd…). Ledger accuracy audit
`inputPinRefreshW678B4Reliability` (3/11 inputs) + validation chain extended beyond
W678B1History; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678B4Reliability`; v146 domHooks.appJs → 16374 / 1010998 / 6356f282. R01
regenerated once after this doc commit.

### Verification at e23b1139 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v10-b4-reliability-diagnostics test | 8 tests · 8 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 27. w732 B3 Auto Team explain app.js byte/sha pin refresh at 4821b4fb

Head 4821b4fb = main b3b64323 + w732 B3 read-only Auto Team plan eligibility explanation (new
autoTeamExplain.js, same-line app.js edits). app.js line count stays **16,374 lines**; bytes/sha
move:
- **app.js -> 16,374 lines / 1,011,233 bytes / `a881d4881e2cdb999de38b42d68b08053bbaa1ebb2fa09597b929ed720d06296`**
  (was 16,374 / 1,010,998 / 6356f282…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v10-b3-autoteam-explain test passes 9/9.

Refresh: app bytes 1010998→1011233 and sha 6356f282→a881d488 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678B3AutoTeam`); HISTORICAL_PINS updated (w417 1b67343b…,
w436 b4b00e33…, w560 ade08c55…, w434 quota b1cd4cf6…). Ledger accuracy audit
`inputPinRefreshW678B3AutoTeam` (3/11 inputs) + validation chain extended beyond
W678B4Reliability; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678B3AutoTeam`; v146 domHooks.appJs → 16374 / 1011233 / a881d488. R01
regenerated once after this doc commit.

### Verification at 4821b4fb + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v10-b3-autoteam-explain test | 9 tests · 9 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 28. w733 C1 governance diagnostics app.js byte/sha pin refresh at 9baf753b

Head 9baf753b = main 0c7b4457 + w733 C1 read-only consolidated governance diagnostics (new
governanceDiagnostics.js, same-line app.js edits). app.js line count stays **16,374 lines**;
bytes/sha move:
- **app.js -> 16,374 lines / 1,011,573 bytes / `ac85c8326b4b62b10748561f4366a77477b44caff768a0bd9e06021f5d4e1d38`**
  (was 16,374 / 1,011,233 / a881d488…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v10-c1-governance-diagnostics test passes 8/8.

Refresh: app bytes 1011233→1011573 and sha a881d488→ac85c832 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678C1Governance`); HISTORICAL_PINS updated (w417
5b76b0c1…, w436 549c9b80…, w560 e31edf85…, w434 quota 3c9cb5f9…). Ledger accuracy audit
`inputPinRefreshW678C1Governance` (3/11 inputs) + validation chain extended beyond
W678B3AutoTeam; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678C1Governance`; v146 domHooks.appJs → 16374 / 1011573 / ac85c832. R01
regenerated once after this doc commit.

### Verification at 9baf753b + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v10-c1-governance-diagnostics test | 8 tests · 8 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 29. w734 C3 context governance diagnostics app.js byte/sha pin refresh at aee5a7b9

Head aee5a7b9 = main 30ad2f0d + w734 C3 read-only context governance diagnostics (new
contextGovernanceDiagnostics.js, same-line app.js edits). app.js line count stays **16,374 lines**;
bytes/sha move:
- **app.js -> 16,374 lines / 1,011,928 bytes / `d4d284c23e450403db620d08bbffb0770c0da92293724f6516d34c4d815eaadb`**
  (was 16,374 / 1,011,573 / ac85c832…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v10-c3-context-governance-diagnostics test passes 6/6.

Refresh: app bytes 1011573→1011928 and sha ac85c832→d4d284c2 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678C3ContextGovernance`); HISTORICAL_PINS updated (w417
4a831180…, w436 e8833759…, w560 0bb3d0f3…, w434 quota 4cc71dae…). Ledger accuracy audit
`inputPinRefreshW678C3ContextGovernance` (3/11 inputs) + validation chain extended beyond
W678C1Governance; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678C3ContextGovernance`; v146 domHooks.appJs → 16374 / 1011928 / d4d284c2. R01
regenerated once after this doc commit.

### Verification at aee5a7b9 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v10-c3-context-governance-diagnostics test | 6 tests · 6 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 30. w735 D1 notification-plan projection pin check at f89e4891

Head f89e4891 = main 18387cd4 + w735 D1 owner-only read-only morning-report notification-plan
projection (new pure `missionControlNotificationPlan.js`, `missionControlNotificationPlanRoutes.js`,
`missionControlRoutes.js` +6, `v7Orchestration.js` +23, new tests/doc; app.js unchanged).
Product pins unchanged: **app.js 16,374 / 1,011,928 / d4d284c2…**, v3-client 33,954 / 2,881,098 /
0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…, H08 counts unchanged. Changed source
files: missionControlRoutes.js 3841/b40a73bb…, v7Orchestration.js 52408/15671c63…, new
missionControlNotificationPlan.js 13049/257b80b1…, missionControlNotificationPlanRoutes.js
8259/721e87b9…. New v7 notification-plan tests pass 10/10.

All pin/audit suites pass without source edits (validation 638 · 615 pass, audit 380 · 374 pass,
Help 143 · 135 pass, QA01 91/91, UX 96 · 91 pass, R05 108 · 105 pass, R02 216 · 201 pass, R03
34/34, extra 204 · 187 pass). No current test/evidence pin needed changing; three old artifact
manifests retain historical v7Orchestration.js hashes by design and were untouched. Evidence scan:
only R01 still held old hashes for changed missionControlRoutes.js/v7Orchestration.js; R01 was
regenerated once after this doc commit. No R05 or ledger input moved.

### Verification at f89e4891 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v7 notification-plan tests | 10 tests · 10 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 31. w736 C4 recovery diagnostics app.js byte/sha pin refresh at 90da2b0c

Head 90da2b0c = main ade1975e + w736 C4 read-only consolidated backup/recovery diagnostics (new
recoveryDiagnostics.js, same-line app.js edits). app.js line count stays **16,374 lines**;
bytes/sha move:
- **app.js -> 16,374 lines / 1,012,070 bytes / `8976bd118e124ad697bb721d4bbfae3bc17429a0551a6c13572a2844e293ab49`**
  (was 16,374 / 1,011,928 / d4d284c2…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v10-c4-recovery-diagnostics test passes 8/8.

Refresh: app bytes 1011928→1012070 and sha d4d284c2→8976bd11 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678C4Recovery`); HISTORICAL_PINS updated (w417 b230d0e0…,
w436 351b4fc5…, w560 11723a4c…, w434 quota e52324b5…). Ledger accuracy audit
`inputPinRefreshW678C4Recovery` (3/11 inputs) + validation chain extended beyond
W678C3ContextGovernance; newFilesSha256 updated. build-observation underTest appJsSha256/
appJsBytes/appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest
refreshed with `reconciledByW678C4Recovery`; v146 domHooks.appJs → 16374 / 1012070 / 8976bd11.
R01 regenerated once after this doc commit.

### Verification at 90da2b0c + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v10-c4-recovery-diagnostics test | 8 tests · 8 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 32. w737 E4 owner-readiness diagnostics app.js byte/sha pin refresh at 8d0be361

Head 8d0be361 = main 5f00e8e0 + w737 E4 read-only owner-readiness diagnostics (new
ownerReadinessDiagnostics.js, same-line app.js edits). app.js line count stays **16,374 lines**;
bytes/sha move:
- **app.js -> 16,374 lines / 1,012,364 bytes / `f421a967c5cb5d5491e1278dc283af6d4d43edf8768f632360e73c0599f8411e`**
  (was 16,374 / 1,012,070 / 8976bd11…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v10-e4-owner-readiness-diagnostics test passes 8/8.

Refresh: app bytes 1012070→1012364 and sha 8976bd11→f421a967 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678E4OwnerReadiness`); HISTORICAL_PINS updated (w417
f2101bb8…, w436 60e18b9f…, w560 5ae6cba9…, w434 quota e42662e3…). Ledger accuracy audit
`inputPinRefreshW678E4OwnerReadiness` (3/11 inputs) + validation chain extended beyond
W678C4Recovery; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678E4OwnerReadiness`; v146 domHooks.appJs → 16374 / 1012364 / f421a967. R01
regenerated once after this doc commit.

### Verification at 8d0be361 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v10-e4-owner-readiness-diagnostics test | 8 tests · 8 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 33. w738 B1 manual schedule run-now admission app.js byte/sha pin refresh at 2e7fa836

Head 2e7fa836 = main d02478d0 + w738 B1 owner-only deduplicated manual schedule run-now admission
(schedules.js, scheduleExecutor.js, new scheduleRunNowHttp.js, app.js +2 same-line edits). app.js
line count stays **16,374 lines**; bytes/sha move:
- **app.js -> 16,374 lines / 1,013,179 bytes / `de6669c37e8e2aa91dd25de1b661d7da4aa674538946bcdaf45587fc5569ac54`**
  (was 16,374 / 1,012,364 / f421a967…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v7-schedule-run-now test passes 9/9.

Refresh: app bytes 1012364→1013179 and sha f421a967→de6669c3 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678B1RunNow`); HISTORICAL_PINS updated (w417 5f0c5840…,
w436 53463fff…, w560 e77fc055…, w434 quota 5ce494a6…). Ledger accuracy audit
`inputPinRefreshW678B1RunNow` (3/11 inputs) + validation chain extended beyond
W678E4OwnerReadiness; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678B1RunNow`; v146 domHooks.appJs → 16374 / 1013179 / de6669c3. R01 regenerated
once after this doc commit. No other current evidence pin moved; R01 was the only stale source
manifest for app.js/scheduleExecutor.js/schedules.js.

### Verification at 2e7fa836 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v7-schedule-run-now test | 9 tests · 9 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 34. w740 review fixes app.js byte/sha pin refresh at ea4c14c4

Head ea4c14c4 = main 09040a38 + w740 review fixes (schedules.js, stopControlRuntime.js,
governanceDiagnostics.js, providerRoutingExplain.js, scheduleRunNowHttp.js, same-line app.js
edits, new regression test). app.js line count stays **16,374 lines**; bytes/sha move:
- **app.js -> 16,374 lines / 1,013,296 bytes / `a49d29e0a2a2babeff3931547e20625fde11ce34daa22fb18684ff65b24ef6a5`**
  (was 16,374 / 1,013,179 / de6669c3…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v10-w740-review-fixes test passes 6/6.

Refresh: app bytes 1013179→1013296 and sha de6669c3→a49d29e0 across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678W740Review`); HISTORICAL_PINS updated (w417 6b255270…,
w436 05cced5b…, w560 d246ea27…, w434 quota ac494de2…). Ledger accuracy audit
`inputPinRefreshW678W740Review` (3/11 inputs) + validation chain extended beyond W678B1RunNow;
newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/appJsLines 16374/
w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed with
`reconciledByW678W740Review`; v146 domHooks.appJs → 16374 / 1013296 / a49d29e0. Evidence scan:
only R01 held old hashes for app.js/governanceDiagnostics.js/providerRoutingExplain.js/
scheduleRunNowHttp.js/stopControlRuntime.js/schedules.js; R01 regenerated once after this doc
commit.

### Verification at ea4c14c4 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v10-w740-review-fixes test | 6 tests · 6 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 35. w741 B1 approval-gated manual external_write run-now pin refresh at 9de23491

Head 9de23491 = main 84bd46b6 + w741 B1 approval-gated manual external_write schedule run-now
(new scheduleApproval.js, schedules.js, scheduleExecutor.js, scheduleRunNowHttp.js, same-line
app.js edits, new test/doc). app.js line count stays **16,374 lines**; bytes/sha move:
- **app.js -> 16,374 lines / 1,013,945 bytes / `b8f1520ffb13b2406f558b1f4c03097f9b1766f8672a614fbcb86c12cc0af8c1`**
  (was 16,374 / 1,013,296 / a49d29e0…)
- v3-client 33,954 / 2,881,098 / 0c1c2b89…, Help 622,215 / cf0573be… semantic 4a83f0ee…,
  H08 unchanged. New v7-schedule-run-now-approval test passes 9/9.

Refresh: app bytes 1013296→1013945 and sha a49d29e0→b8f1520f across the 6 tests pinning them
(lines/budgets 16374/16375 unchanged). R05 w417/w434/w436/w480/w560/w570/w573 fingerprints and
changed afters re-pinned (`reconciledByW678B1RunNowApproval`); HISTORICAL_PINS updated (w417
b0274b6b…, w436 be079c8e…, w560 d8b04368…, w434 quota 30cf387d…). Ledger accuracy audit
`inputPinRefreshW678B1RunNowApproval` (3/11 inputs) + validation chain extended beyond
W678W740Review; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678B1RunNowApproval`; v146 domHooks.appJs → 16374 / 1013945 / b8f1520f.

Source-derived assertion drift (only new audit failure): `v10-h03-help-reaudit.test.js` pinned the
old safe-only SQL literal and `schedule.action_safety === 'external_write'`. w741 replaced the
queued-candidate gate with `(r.requires_approval = 0 AND s.action_safety = 'safe') OR
(r.requires_approval = 1 AND EXISTS schedule_events consumed marker)` and a defence-in-depth
`else if (schedule.action_safety !== 'safe')` withhold. Those two runtime-facts assertions were
updated to the new predicate; audit suite then passes 380 · 374 pass (unchanged counts). No other
pin/test claim changed. Evidence scan: only R01 held old hashes for changed app.js/schedule files
(or old H03 test hash); R01 regenerated once after this doc commit.

### Verification at 9de23491 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 | 143 tests · 135 pass · 0 fail · 8 skip |
| QA01 | 91 tests · 91 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| new v7-schedule-run-now-approval test | 9 tests · 9 pass · 0 fail |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 36. cfdb2745 w741 follow-up ScheduleExecutor copy + H03 assertion pin refresh

Head cfdb2745 = 4834698c + w741 follow-up that aligned the Schedules executor copy in
`v3-client.js` with owner-approved manual runs and updated `v10-h03-ui-copy-accuracy` assertions.
v3-client.js moves to **33,954 lines / 2,881,330 bytes / `a55b41a22240e7d5bfea8161184dcd87da835bc9330cc0cc63ab054234ae35d0`**
(was 33,954 / 2,881,098 / 0c1c2b89…). app.js is unchanged at 16,374 / 1,013,945 / b8f1520f…;
Help source 622,215 / cf0573be… unchanged. Both H03 tests pass 26/26.

Refresh: current v3-client hash/bytes replaced in six tests (v10-h08-help-ui-inventory-validation,
v10-help-new-ui-triggers, v10-help-pwr-v145-independent, v7-help-pwr-v144,
v10-qa01-faultlab-wiring-independent-audit, v10-qa01-permission-rehearsal-wiring-independent-audit).
H08 validation evidence `pinnedInputs.v3ClientSha256` → a55b41a2…; added
`pinRefreshW678W741Copy` (before 0c1c2b89…/2881098, after a55b41a2…/2881330, lines 33954,
unchanged inputs held). The historical `pinRefreshW678VanthorWave2` block stays frozen at
0c1c2b89…/2881098; tests now chain Wave2 → W741Copy → pinnedInputs instead of equating the
historical wave2 bytes/hash to the new current source. No R05, build-observation or ledger input
moved (app unchanged). R01 regenerated once after this doc commit.

### Verification at cfdb2745 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 169 tests · 161 pass · 0 fail · 8 skip |
| H03 copy accuracy alone | 26 tests · 26 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 37. w743 approval review fixes F1–F5 app.js + v3-client pin refresh at f94d7265

Head f94d7265 = main ad46add3 + w743 approval review fixes F1–F5 (scheduleApproval.js, schedules.js,
scheduleExecutor.js, scheduleRunNowHttp.js, missionControlUseCases.js; app.js same-line edits;
v3-client help metadata/copy; H03 + schedule approval tests + doc). Current pins:
- **app.js -> 16,374 lines / 1,014,068 bytes / `93b3e5001cc4b650ac5f30221debe24b5445794d96e1500505a114d1e1af0480`**
  (was 16,374 / 1,013,945 / b8f1520f…)
- **v3-client -> 33,954 lines / 2,881,701 bytes / `87ab60f9476e8d1cb3341d1707b63d30801a98cf31c996f803501ca1905efd69`**
  (was 33,954 / 2,881,330 / a55b41a2…)
- Help source 622,215 / cf0573be… semantic 4a83f0ee… unchanged; H08 counts and RED review state
  unchanged. w743 changed tests (scheduleRunNowApproval + h03-ui-copy-accuracy) pass 18/18; H03
  copy accuracy alone 26/26.

Refresh: app bytes 1013945→1014068 and sha b8f1520f→93b3e500 across 6 tests; R05
w417/w434/w436/w480/w560/w570/w573 fingerprints + changed afters re-pinned
(`reconciledByW678W743ApprovalReview`); HISTORICAL_PINS updated (w417 043832e2…, w436 18356a3a…,
w560 d797b986…, w434 quota bae455a4…). Ledger accuracy audit
`inputPinRefreshW678W743ApprovalReview` (3/11 inputs) + validation chain extended beyond
W678B1RunNowApproval; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678W743ApprovalReview`; v146 domHooks.appJs → 16374 / 1014068 / 93b3e500.

v3-client current pins updated across the six Help/QA tests (h08 inventory validation, new-ui
triggers, help-pwr-v145, help-pwr-v144, qa01 faultlab audit, qa01 permission-rehearsal audit).
H08 validation evidence `pinnedInputs.v3ClientSha256` → 87ab60f9…; added
`pinRefreshW678W743ApprovalReview` (before a55b41a2…/2881330, after 87ab60f9…/2881701, lines
33954, unchanged inputs held). Historical wave2 and w741Copy blocks stay frozen; tests chain
wave2 → w741Copy → w743ApprovalReview → pinnedInputs. R01 regenerated once after this doc commit.

### Verification at f94d7265 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 169 tests · 161 pass · 0 fail · 8 skip |
| H03 copy accuracy alone | 26 tests · 26 pass · 0 fail |
| w743 changed tests (approval + h03-ui-copy-accuracy) | 18 tests · 18 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 38. w744 approval recheck — live Help copy + classic Pending Approvals button gate at dc7beb28

Head dc7beb28 = main ec52f6c9 + w744 approval-recheck fixes: docs/help/shall-help.v1.json EN/AR
schedules/recovery + inventory note now say unapproved external_write stays queued and approved
manual runs with valid unexpired single-use owner approval may materialize; shell.js classic
Pending Approvals renders buttons only when a.canDecide === true and not expired; H03 assertions
extended. Pins:
- **Help source -> 623,098 bytes / `5f889b46016038dfd47dfd34f99262653845ce31763bd0e09534fb264ad811e0`**
  / semantic **`d53eb4fdff3cb1d282f28da90b1f3fc62789e91c98f434b8791c10ae371d5246`**
  (was 622,215 / cf0573be… / semantic 4a83f0ee…); version 1.4.6, updatedAt 2026-12-23, reviewed:false and 30/18/160+160/60/101 counts unchanged.
- **shell.js -> 199,742 bytes / `c6846d530b523d76189c3020347dce9f9e35cc0fb4eeecbdea86fe4994e8447d`**
  (was 199,440 / 595baf94…); app.js and v3-client unchanged from b33e1dea (93b3e500… / 87ab60f9…).
- Rebuilt Help artifacts: bundle 2,416,313 B / `334af85842bf5db65636817b9372aaeabaf1f96af46aca4961cc17241bed12f0`,
  exportDigest `31bbe6f79dd8295f28068118d5549163abda88db6b99a4161d84068954bba4f2`; static manifest
  `3ab4192432f902e36485142220b61e89bf52064af80909cc3eaa2b5fb65e85d8`; en 487,445 B / `abb196ba…`;
  ar 610,950 B / `f440c131…`; help-package 5,386 B / `d0ce6d11…`.

Refresh: current Help source + rebuilt artifact hashes updated in 7 Help tests. H08 validation
evidence `pinRefreshW678.helpSource` live mirror (liveSha256/liveBytes/liveSemanticHash) → new values
and added `helpSourceLiveRefreshW678W744HelpCopy`; sealed snapshot `pinnedInputs.helpSourceSha256`
cda7202d… and H08 counts remain frozen. Content-driven expectation drift fixed: Help API path
inventory 23→24 (new `/api/v1/schedules/:id/approval-request` from the approved-run copy); EN
`context quality` search total 14→15 (top score 369.2858 unchanged), via SEARCH_TOP_HITS +
w667SearchRows override. No R05/ledger/build-observation/graph/v146 input moved (app unchanged).
shell.js is included in regenerated R01; no other current shell hash evidence pin exists. R01
regenerated once after this doc commit.

### Verification at dc7beb28 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| H03 tests alone | 27 tests · 27 pass · 0 fail |
| focused H03-copy/approval/classic suites | 24 tests · 23 pass · 0 fail · 1 skip |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 39. w745 F6 owner-only schedule mutation hardening app + v3-client pin refresh at 95cc6838

Head 95cc6838 = main 52bf3ab2 + w745 F6 owner-only schedule mutation hardening (`schedules.js`
`#requireOwner`; app.js same-line edits; v3-client same-line copy; new owner-authz test and
v66-schedules update). Pins:
- **app.js -> 16,374 lines / 1,014,583 bytes / `34654e5c64dcc9337c3b21d12dd22564c92b0c44295ed820cb748a7497f595ea`**
  (was 16,374 / 1,014,068 / 93b3e500…)
- **v3-client -> 33,954 lines / 2,882,080 bytes / `51a6a020a2ecd9c6c66cfbd62faa43c5aefcf007ee3ee336ab1fe5730bc262bf`**
  (was 33,954 / 2,881,701 / 87ab60f9…)
- Help source 623,098 / 5f889b46… semantic d53eb4fd…, shell.js 199,742 / c6846d53…, H08 counts
  and RED review state unchanged. w745 changed tests 14/14; H03 copy accuracy alone 27/27.

Refresh: app bytes 1014068→1014583 and sha 93b3e500→34654e5c across 6 tests; R05
w417/w434/w436/w480/w560/w570/w573 fingerprints + changed afters re-pinned
(`reconciledByW678W745OwnerHardening`); HISTORICAL_PINS updated (w417 5c036056…, w436 a09253b1…,
w560 b783fbd2…, w434 quota 575563eb…). Ledger accuracy audit
`inputPinRefreshW678W745OwnerHardening` (3/11 inputs) + validation chain extended beyond
W678W743ApprovalReview; newFilesSha256 updated. build-observation underTest appJsSha256/appJsBytes/
appJsLines 16374/w549TestSha256/thisValidationTestSha256 and graph evidence app digest refreshed
with `reconciledByW678W745OwnerHardening`; v146 domHooks.appJs → 16374 / 1014583 / 34654e5c.

v3-client current pins updated across six Help/QA tests. H08 validation evidence
`pinnedInputs.v3ClientSha256` → 51a6a020…; added `pinRefreshW678W745OwnerHardening` (before
87ab60f9…/2881701, after 51a6a020…/2882080, lines 33954, unchanged inputs held). Earlier wave2,
w741Copy and w743ApprovalReview blocks stay frozen; tests chain through the new block to
pinnedInputs. R01 regenerated once after this doc commit.

### Verification at 95cc6838 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| H03 copy accuracy alone | 27 tests · 27 pass · 0 fail |
| w745 changed tests (owner-authz + v66-schedules) | 14 tests · 14 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 40. STEER integration head 9247c2ee — S-01/S-02/S-03 + D-02 Help + w758 allowlist pin refresh

Fast-forwarded pin branch from 1e87ea34 to **9247c2ee3de375674405bea0c6ad88e46ff8fc68**. The
integration includes S-01 grid approval + W753 armRunNextWatcher fix, S-02 approval panel, D-02 Help
prep, D-03 ops collector, D-04/§12 reports/evidence, D-06 hygiene, D-01 acceptance docs, S-03
retry backoff, and w758 allowlist 466→475 entries (BG-467..475). Allowlist/expectation tests were
**not edited**; guard exits 0 (3,951 findings / 3,951 allowlisted / 0 unallowed; 475 entries).
Final pins:
- **app.js -> 16,374 lines / 1,015,407 bytes / `4cf7faef504f6650d8ddd09418822bc3f673d8f8a62a3e7d7cf6f887fe1986f4`**
  (was 16,374 / 1,014,583 / 34654e5c…)
- **v3-client -> 34,805 lines / 2,937,681 bytes / `5c9922ddaea6bf157f2fa2a4937bedc7127ec41a896be815c12004604b6eaa55`**
  (was 33,954 / 2,882,080 / 51a6a020…)
- **Help source -> 624,421 bytes / `0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f`**
  / semantic **`d6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204`**
  (was 623,098 / 5f889b46… / semantic d53eb4fd…); version 1.4.6, reviewed:false, counts 30/18/160+160/60/101 unchanged.
- shell.js unchanged 199,742 / c6846d53…. Rebuilt Help artifacts: bundle 2,423,789 B /
  `8c7cbba1a62055e49b20bbee250787d23f40787944502b7486bee3346cb6c15b`, exportDigest
  `e81e1572103cfed2d8762ee0017c6061d6d24125e1cc584931bb4da7dca0369f`; static manifest
  `e2bf01a4eebddddb57929b632261b94dbd0bddbb4873bc276a47d1a2a345d619`; en 488,507 B / `fc5c39e7…`;
  ar 612,206 B / `9ef52b71…`; help-package 5,386 B / `51912c73…`.

Refresh: app pins across 6 tests; R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS
cascaded with `reconciledByW678SteerIntegration` (w417 7352e01d…, w436 a31de050…, w560 be8a1687…,
w434 quota a338d2e3…); ledger `inputPinRefreshW678SteerIntegration` chain extended (newFilesSha
updated); build-observation underTest, graph evidence app digest and v146 domHooks.appJs refreshed.
Help source + rebuilt artifact hashes refreshed in 7 Help tests. H08 live Help mirror fields
updated with `helpSourceLiveRefreshW678Steer`; `pinnedInputs.v3ClientSha256` → 5c9922dd… and
`pinRefreshW678SteerIntegration` added (before 51a6a020…/2,882,080/33,954 → after
5c9922dd…/2,937,681/34,805). Historical wave2/w741/w743/w745 blocks stay frozen; tests chain
through the STEER block. That block records `noUiHookChanges:false` for the new S-02 approval panel.
All historical line-count assertions were pinned to the literal 33,954 while current v3 line count
tests/constants moved to 34,805. H03 F-006 expectation legitimately updated for the new approvals
view: VIEW_META keys 48→49 and unmapped 23→24 (per w750 note); H08 inventory counts remain
1,039 / 997 / 42 / 95.96% RED. R01 regenerated once after this doc commit.

### Verification at 9247c2ee + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| STEER-range changed tests (12 files) | 128 tests · 126 pass · 0 fail · 2 skip |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

No residual failures. No push.

## 41. Post-STEER L4 follow-up: VM stub in v65-tool-restrictions at 694565f4

Head 694565f4 = e00f7add + one test-only change: `apps/local-runtime/test/v65-tool-restrictions.test.js`
now supplies `stopApprovalsPolling() {},` in its isolated resetWorkspaceMemory VM context (S-02
top-level cleanup was absent there; real runtime unaffected). No product/app/v3-client/Help/shell/
allowlist change: all pins equal e00f7add (app 16,374/1,015,407/4cf7faef…, v3-client
34,805/2,937,681/5c9922dd…, Help 624,421/0258c2a9… semantic d6a55877…, shell 199,742/c6846d53…).
The only evidence dependency is R01's built-in track of this test's new hash; R01 regenerated once
after this doc commit. Focused `v65-tool-restrictions` 8/8 pass; validation 638 · 615 pass and
audit 380 · 374 pass unchanged. No residual failures. No push.

## 42. 2b51c6ff W759 grid approval UI / W764 v3 fixes / F4 richPatch / W766 browser drift pin refresh

Head 2b51c6ff = STEER ancestry (6287effa included) + w762 packaged adapter harness, w759 grid
approval UI, w760 live S02 tests/screenshots, low chip focus fix, w763 disk audit docs, w761
browser report, w765 F5 fixture test, w764 F1–F3 v3-client/v3-style fixes, F4 richPatch product
fix, w766 20 browser-test drift updates. Final pins:
- **v3-client -> 35,363 lines / 2,973,482 bytes / `7e6430b4f5cb7eda86e4155db3d7a1c9958e6a6f3ebdc26fa5afc705b19e051a`**
  (STEER was 34,805 / 2,937,681 / 5c9922dd…; w766 interim was 00ca2662…/2,971,133/35,333)
- **v3-style.css -> 2,512 lines / 205,083 bytes / `b4a40f9859bde3ca24c2e94cb613a937a368186199bf25f87878c0dc8d4a466c`**
  (was 2,480 / 203,311 / 972a5c1a…)
- app.js unchanged 16,374 / 1,015,407 / 4cf7faef…; Help source 624,421 / 0258c2a9… semantic
  d6a55877…; shell 199,742 / c6846d53…; allowlist untouched (475 entries).

Refresh: all old v3-client hash/byte/line pins replaced in six Help/QA tests; historical blocks
stay literal (STEER 5c9922dd…/2937681/34805, earlier blocks as recorded) and new
`pinRefreshW678W766SteerUiFixes` block carries the current pin from 5c9922dd…/2937681/34805 →
7e6430b4…/2973482/35363 plus the v3-style before/after hashes. H08 validation evidence
`pinnedInputs.v3ClientSha256` → 7e6430b4…; removed the W761-F8 v3 skip so pinnedInputs is checked
against actual again, and updated w766's interim CURRENT_V3_CLIENT block from 00ca2662…/2971133/
35333 to the final 7e6430b4…/2973482/35363. No R05/ledger/build-observation/graph/v146 input moved
because app.js is unchanged.

**Pre-existing integration issue (not introduced or edited here):** guard exits 1 at 2b51c6ff with
19 unallowed legacy-brand findings in 3 changed integration paths
(`apps/local-runtime/test/v10-w761-owner-only-load-gating.test.js` 1,
`docs/implementation/DISK_PRESSURE_AUDIT_2026-12-25.md` 5,
`reports/evidence/disk-pressure-audit-2026-12-25.json` 13). Consequently the two allowlist policy
tests fail 4 of 14. Allowlist and its expectations were not altered at all.

### Verification at 2b51c6ff + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| 2b51c6ff-range changed tests (28 files) | 130 tests · 103 pass · 0 fail · 27 skip |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 14 tests · 10 pass · **4 fail (pre-existing 19 unallowed)** |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

Pin suites have no residual failures. The only residual failures are the pre-existing allowlist
policy/guard findings in the 2b51c6ff integration content (not modified by this pin refresh). No push.

## 43. 3b39769a MASTER DIRECTIVE final integration — app.js line gate 16,407, v3-client, capability audits, w772/w773/w775

Head 3b39769a = 9010a062 ancestry + 5 capability audits + authoritative CAPABILITY_GAP_REGISTER +
allowlist BG-476..485 (485 entries), P0 marketplace authz (w772 v3-client removed free Validate
button; app.js same-line edits), P0 compute token/heartbeat (w773), P0 previews gate (w775; app.js
+33 lines), new tests/evidence/docs. Final actual pins:
- **app.js -> 16,407 lines / 1,018,785 bytes / `3a2ec0a60b179af7a1a796546cdcb080282683003428ccbcd4568f5b92d5df94`**
  (was 16,374 / 1,015,407 / 4cf7faef…)
- **v3-client -> 35,363 lines / 2,973,343 bytes / `bcb37fbc7b7eabfedffbaca06c6363c639df8f42dcc186537f9e50e1e1c0510f`**
  (was 35,363 / 2,973,482 / 7e6430b4…)
- v3-style.css unchanged 2,512 / 205,083 / b4a40f98…; Help source 624,421 / 0258c2a9… semantic
  d6a55877…; shell 199,742 / c6846d53… unchanged. Allowlist now 485 entries (not edited);
  guard exit 0: 4,006 findings / 4,006 allowlisted / 0 unallowed / 485 entries / 0 errors.

Refresh: app line pins 16374→16407 and gate budgets 16375→16408 across 39 modified test files
(legitimate +33 preview-gate lines); app bytes 1015407→1018785 and sha 4cf7faef→3a2ec0a6; v3 hash
and bytes refreshed in six Help/QA tests (lines unchanged 35,363). R05
w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS cascaded with
`reconciledByW678W772W775P0Fixes`; ledger `inputPinRefreshW678W772W775P0Fixes` chain extended
beyond W678SteerIntegration; newFilesSha updated. build-observation underTest appJsSha256/
appJsBytes/appJsLines 16407/w549TestSha256/thisValidationTestSha256, graph evidence app digest and
v146 domHooks.appJs refreshed. `docs/implementation/workstreams/v10-r02-w683-f1-proactive-restore-failsafe.md`
line pin 16374→16407. H08 `pinnedInputs.v3ClientSha256` → bcb37fbc…; added
`pinRefreshW678W772W775P0Fixes` (before 7e6430b4…/2973482 → after bcb37fbc…/2973343, lines 35363)
with w766 block kept historical; four Help/QA chain tests updated accordingly.

**Residual failure (pre-existing integration drift, not weaken-fixed):**
`vanthor-rebrand-security-independent-audit.test.js:977` fails 1 test — `lockfile changed beyond
package/bin metadata`. w773 added the workspace dependency `@shall/shall-remote: "*"` to
`apps/local-runtime/package.json` and the matching one-line entry to `package-lock.json` (needed
for `verifyDeviceRequest`/`createDeviceReplayGuard` import in app.js). The audit's invariant
assumes no dependency change; a lead decision is needed on an explicit exception/re-baseline.
Allowlist and tests were not altered for this. Audit: 380 tests · 373 pass · 1 fail · 6 skip.

### Verification at 3b39769a + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 373 pass · **1 fail** · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| 3b39769a-range changed tests (17 files) | 73 tests · 73 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| legacy-brand guard | exit 0 · 4,006 findings all allowlisted · 485 entries |
| local pipeline + workflow + ledger + r01 | 59 tests · 58 pass · 0 fail · 1 skip (after R01 refresh) |

All pin/Help/validation suites pass. The single residual failure is the pre-existing dependency
change caught by the independent rebrand security audit above. No push.

## 44. 9ec22706 MASTER DIRECTIVE final integration — app.js w784, w778 design-token single source, allowlist BG-486..503

Head 9ec22706 = 3b39769a ancestry + w776 IMM-02, w777 IMM-03, w778 brand tokens, w779
provisioning, w780 local AI docs, w781 CI gate, w782 global admission, w783 connectivity, w784
IMM-02 hooks and w786 remote worker. Final actual pins:
- **app.js -> 16,407 lines / 1,021,695 bytes / `61d58149b5dcf24aa53bdec107389d2b4c9e023e1ec72ab0424bf923373458b1`**
  (was 16,407 / 1,018,785 / 3a2ec0a6…; w784 changed bytes/sha only)
- v3-client unchanged 35,363 / 2,973,343 / bcb37fbc…
- **v3-style.css -> 2,481 lines / 203,802 bytes / `5b331da713cdaa97b33a6297676ed7e6f4d0fb448caee91b6b2d124866a2bcef`**
  (was 2,512 / 205,083 / b4a40f98…) after w778 single-source design tokens removed the duplicated
  palette override; generated bridge is now `09737c8619cad20f4d87e4b3e86bbb8d02a818807d942e7659148504c3a87b19`,
  prefix `9b77c0401d9eb42d81fea8546c4bc8e942388da5e1be9c15fdf22f97536247ea`, raw hex 143 / custom
  properties 286 (back to base). Help source 624,421 / 0258c2a9… semantic d6a55877… and shell
  199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across six tests and R05 w417/w434/w436/w480/w560/w570/w573 +
HISTORICAL_PINS via `reconciledByW678Final9ec22706`; ledger `inputPinRefreshW678Final9ec22706`
chain extended; build-observation underTest appJsSha256/appJsBytes 1021695, graph digest and v146
domHooks.appJs updated. UX independent audit token bridge/prefix hashes and raw-hex/custom-property
baselines refreshed to the w778 single-source state. The secret scanner flagged a synthetic
private-key literal in the new `remoteWorkerState.test.js`; switched it to the existing
secret-scan-allowlisted synthetic `BEGIN OPENSSH PRIVATE KEY` fixture (test still requires
`secret-material` rejection; no rule weakened).

Allowlist: added reviewed exact-path entries **BG-486..BG-503** (18 files: 3 compatibility fixtures,
5 migration guides/scripts, 10 dated evidence files) for 27 new technical path occurrences; guard
now exit 0 (4,033 findings / 4,033 allowlisted / 0 unallowed / 503 entries / 0 errors).
Allowlist policy tests updated legitimately: compatibility count 156→159, capability-gap filters
bounded to BG-479..485 and new block assertions added for BG-486..503 (same batch checks). No
allowlist edit excludes a test; fixture count grows by 3 real new test files.

### Verification at 9ec22706 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| 9ec22706-range changed tests (57 files) | 491 tests · 483 pass · 0 fail · 8 skip |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy + new BG-486..503 block | 20 tests · 20 pass |
| legacy-brand guard | exit 0 · 4,033 findings all allowlisted · 503 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 45. Round 230 head 0137617d — w787–w795 app.js 16,498, global admission restore classification, allowlist BG-504..516

Head 0137617d = 65f8d4a0 ancestry + w788 merge trains, w789 AI scheduler, w790 persistent
daemon, w791 storage inventory/manager, w792 appjs audit, w793 token accounting, w787 CI gate
wiring/stale heartbeat, w794 global admission wiring and w795 coder7b qualification. Final pins:
- **app.js -> 16,498 lines / 1,027,413 bytes / `82e07076e2070be0238412e038e1d7bef44d97b1ec9de42cf6cb01b79f6f8c15`**
  (was 16,407 / 1,021,695 / 61d58149…)
- v3-client unchanged 35,363 / 2,973,343 / bcb37fbc…; v3-style unchanged 2,481 / 203,802 /
  5b331da7…; Help source 624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53….
- app budget pins 16407→16498 and 16408→16499 across 35 modified test files (the 16,500-line
  extraction caps stay valid and were not changed); app sha/bytes refreshed in 6 tests, then the
  R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS cascade via
  `reconciledByW678Round230`; ledger `inputPinRefreshW678Round230` chain extended; build-observation
  appJsBytes 1027413/appJsLines 16498 + w549/this test sha, graph digest and v146 domHooks.appJs
  refreshed; w683 doc line pin →16498. UX and H08 pins were unaffected and re-verified.

Round 230 added two new secret-like names in the w794 global-swarm admission schema:
`global_swarm_admission_leases.fencing_token` and `global_swarm_admission_state.last_fencing_token`.
The W581 restore hardening test failed closed `ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED` for the
first. These are monotonic fencing counters (same class as the already-classified
`task_leases.fencing_token` / `fencing_counters.next_token`), not credentials, so they were added
to `HARDENING_NON_CREDENTIAL_SECRET_LIKE_COLUMNS` in `isolatedRestoreService.js`; no credential
scrub rule was removed. This is the only product-source edit in this pin refresh.

Allowlist: at entry guard exit 1 with **55** unallowed findings across **13** new files (leader
note said 54; actual was 55). All were technical/machine paths, dated historical evidence or
stable dev data-directory identifiers; added reviewed exact-path entries **BG-504..BG-516**
(12 historical-evidence = 2 docs + 10 reports, 1 migration script). Guard now exit
0: 4,090 findings / 4,090 allowlisted / 0 unallowed / 516 entries / 0 unused/errors/expired.
Allowlist policy tests updated: previous 9ec batch bounded to BG-486..503 and new contiguous
BG-504..516 block checks added (22/22 pass). No test-path blanket entry was added; compatibility
count remains 159.

### Verification at 0137617d + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| 0137617d-range changed tests (18 files) | 198 tests · 198 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 22 tests · 22 pass |
| legacy-brand guard | exit 0 · 4,090 findings all allowlisted · 516 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 46. Final round 230 head f5cc7598 — app.js 16,499, w799 crash recovery, w800 identity, w798 case fix

Final round 230 head f5cc7598 = 7632f1dd ancestry + gated Device B commit 53fc1c32
(ApprovalService clock fix + evidence), w799 crash recovery, w800 service XML/docs identity and
w798 case-sensitive test fix. Actual final pins:
- **app.js -> 16,499 lines / 1,027,618 bytes / `c7a4a39e429473d0830bdd1ce5b5adc041bc99d1510c92707b8a3378b2f6dabe`**
  (was 16,498 / 1,027,413 / 82e07076…)
- v3-client 35,363 / 2,973,343 / bcb37fbc…; v3-style 2,481 / 203,802 / 5b331da7…; Help
  624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53… — all unchanged.

Refresh: app line pins 16498→16499 and tight budgets 16499→16500 across 35 test files (the older
16,500-line extraction caps stay valid since 16499 < 16500); app bytes/sha refreshed; R05
w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round230Final`; ledger
`inputPinRefreshW678Round230Final` chain extended; build-observation appJsBytes 1027618/appJsLines
16499 + w549/this test sha, graph digest, v146 domHooks.appJs and w683 doc line pin →16499
refreshed. No product source edit this round.

Allowlist: at entry guard exit 1 with one unallowed finding —
`reports/evidence/device-b-git-gate-2026-12-25/integration-result.json:8:61` recorded host repo
path in replicaCommonDir. Added reviewed exact-path **BG-517** (historical-evidence; dated
2026-12-25 local replica gate result). Guard now exit 0: 4,091 findings / 4,091 allowlisted /
0 unallowed / 517 entries / 0 unused/errors/expired. Allowlist policy tests bounded previous
BG-504..516 batch and added BG-517 assertions (24/24 pass).

### Verification at f5cc7598 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| f5cc7598-range changed tests (5 files) | 66 tests · 66 pass · 0 fail |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 24 tests · 24 pass |
| legacy-brand guard | exit 0 · 4,091 findings all allowlisted · 517 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 47. L4 follow-up 6081f6ad — remove one app.js comment line; restore 16,498-line pins

Lead L4 follow-up 6081f6ad removed one redundant `app.js` ApprovalService comment line (no
behavior change): `wc -l` is now **16,498**; actual **1,027,482 bytes** /
`7521aeda6fba82ddeab02e19978f352acad590159007bc2b65d2d131a286fc3f`.
The strict `v7-p002-queue-goals-extraction` gate remains **appLines < 16500** (its helper counts
the trailing newline, so lines(APP)=16499 < 16500 passes); it was not relaxed by this refresh.

Restored all app line exact pins from 16499→16498 and the corresponding tight gates
(16500→16499) across the affected test files; kept the pre-existing strict extraction gate and
other original 16,500 caps untouched. Actual app bytes/sha updated to 1027482/7521aeda… across the
pin tests. R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS cascaded via
`reconciledByW678Round230LineFix`; ledger `inputPinRefreshW678Round230LineFix` chain extended;
build-observation appJsBytes 1027482/appJsLines 16498 + w549/this test sha, graph digest, v146
domHooks.appJs and w683 doc line pin →16498 refreshed. Comments in the affected pin files were
brought back to 16498; v3-client/v3-style/Help/shell/allowlist are unchanged. No product source
edit this round.

### Verification at 6081f6ad + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| line-pin + lead-changed tests (42 files) | 434 tests · 434 pass · 0 fail |
| `v7-p002-queue-goals-extraction` (strict <16500 gate) | 6 tests · 6 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 24 tests · 24 pass |
| legacy-brand guard | exit 0 · 4,091 findings all allowlisted · 517 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 48. Round 231 head e9e7dde2 — w801 app.js extraction to 16,410, w802 adapter, Device B r231 evidence

Round 231 head e9e7dde2 = 11857eb2 ancestry + gated second Device B commit 714a5952, w803/w804
evidence, w802 integration-queue merge-train adapter and w801 app.js routing/team extraction
(55 routes to v7RoutingTeamRoutes; effective 848-route table/order digest unchanged per w801).
Actual pins:
- **app.js -> 16,410 lines / 1,018,745 bytes / `fe0c86eaceffe17c54f60e04f7c62dc4e8a02f34df89e7785aa017e3a27eacce`**
  (was 16,498 / 1,027,482 / 7521aeda…)
- v3-client 35,363 / 2,973,343 / bcb37fbc…; v3-style 2,481 / 203,802 / 5b331da7…; Help
  624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53… — all unchanged.

Refresh: app line pins 16498→16410 and tight gates 16499→16411 across 36 test files; actual app
bytes/sha refreshed; restored the w801 extraction test's historical
`APP_LINES_BEFORE=16498` while `APP_LINES_AFTER=16410` (the 88-line extraction identity), after the
global current-number replacement had overwritten both constants. Pre-existing strict
`v7-p002-queue-goals-extraction` `<16500` gate left untouched (6/6). R05
w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round231`; ledger
`inputPinRefreshW678Round231` chain extended; build-observation appJsBytes 1018745/appJsLines
16410 + w549/this test sha, graph digest, v146 domHooks.appJs and w683 doc line pin →16410
refreshed. No product source edit this round.

Allowlist: at entry guard exit 1 with **4** unallowed findings in 4 new round-231 evidence files
(`device-b-dev-r231-ci-placement/evidence.json`, `device-b-git-gate-2026-12-25-r231/arm64/host-facts.json`,
`.../r231/integration-result.json`, `.../r231/x86_64/raw/evidence.json`) — all recorded host
repository/worktree paths. Added reviewed exact-path **BG-518..BG-521** (historical-evidence).
Guard now exit 0: 4,095 findings / 4,095 allowlisted / 0 unallowed / 521 entries / 0 unused/
errors/expired. Policy tests bounded BG-517 batch and added BG-518..BG-521 block assertions.

### Verification at e9e7dde2 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-231 changed tests (5 files) | 94 tests · 94 pass · 0 fail |
| all 37 modified/affected tests | 370 tests · 370 pass · 0 fail |
| `v7-p002-queue-goals-extraction` (strict <16500 gate) | 6 tests · 6 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 26 tests · 26 pass |
| legacy-brand guard | exit 0 · 4,095 findings all allowlisted · 521 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 49. Round 232 head f669645f — w805 merge-train runtime wiring, app.js 16,459, routing baseline 850

Round 232 head f669645f = 5251b976 ancestry + gated third Device B commit 64764fbf
(contextCompressionPlanner new module/tests), w806/w807 evidence and w805 merge-train runtime
wiring (lifecycleIntegration.js +542 lines, owner-only run/status routes; provider route is
fail-closed by default so no UI change). Actual pins:
- **app.js -> 16,459 lines / 1,021,865 bytes / `2518abc46a3c1f1215150d8c4ec9bfc534a828a6d4d21ad74190a40e592ce5ac`**
  (was 16,410 / 1,018,745 / fe0c86ea…)
- v3-client 35,363 / 2,973,343 / bcb37fbc…; v3-style 2,481 / 203,802 / 5b331da7…; Help
  624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53… unchanged.

Refresh: app line pins 16410→16459 and tight gates 16411→16460 in 36 tests; app bytes/sha
refreshed; w801 extraction test net delta updated to 39 (APP_LINES_BEFORE stays 16498,
APP_LINES_AFTER 16459). Its effective route-table baseline updated for the two w805 owner routes:
app direct static registrations 793→795, effective 848→850, order digest
29fcccf9…→278bad798014904937c9e02510a614220441045045c445624eaaa74f62688234, sorted-set digest
b6c4d39b…→085e39db8b51f6babffa314fa9ddf39d084730d2813e1b3a07cafb0f1d1d6d68, byMethod
get 369 / post 438 / patch 25 / delete 13 / put 5. R05 w417/w434/w436/w480/w560/w570/w573 +
HISTORICAL_PINS via `reconciledByW678Round232`; ledger `inputPinRefreshW678Round232` chain
extended; build-observation appJsBytes 1021865/appJsLines 16459 + w549/this test sha, graph
digest, v146 domHooks.appJs and w683 doc line pin →16459 refreshed. No product source edit.

Allowlist: entry guard had exactly **2** unallowed findings, both host repository paths in
`device-b-git-gate-2026-12-25-r232/arm64/host-facts.json` and `.../r232/integration-result.json`.
Added reviewed exact-path **BG-522..BG-523** (historical-evidence). Guard now exit 0: 4,097
findings / 4,097 allowlisted / 0 unallowed / 523 entries / 0 unused/errors/expired. Policy tests
bounded BG-518..521 and added BG-522..523 block assertions.

### Verification at f669645f + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-232 changed tests (3 files) | 63 tests · 63 pass · 0 fail |
| all 38 modified/affected tests | 377 tests · 377 pass · 0 fail |
| `v7-p002-queue-goals-extraction` (strict <16500 gate) | 6 tests · 6 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 28 tests · 28 pass |
| legacy-brand guard | exit 0 · 4,097 findings all allowlisted · 523 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 50. Round 233 head bea9805d — w808 production merge-train provider; app.js 16,459, 1,022,101 B

Round 233 head bea9805d = ceef3038 ancestry + gated fourth Device B commit 81035bf0
(changeImpactPlanner new module/tests) + w810/w811 evidence and w808 production merge-train
provider (mergeTrainProviderRuntime/Routes, lifecycleIntegration/app changed; fail-closed provider,
no product/UI change). Actual pins:
- **app.js -> 16,459 lines / 1,022,101 bytes / `bff77bcf68a67d90bd2cf55f63accdae6759271479e0af5aeb51ddf235a95058`**
  (was 16,459 / 1,021,865 / 2518abc4…; line count unchanged)
- v3-client 35,363 / 2,973,343 / bcb37fbc…; v3-style 2,481 / 203,802 / 5b331da7…; Help
  624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across six tests; app line pins 16459, tight gates 16460, strict
v7-p002-queue-goals-extraction `<16500` gate and w801 route-table baseline (795 direct / 850
effective) verified unchanged after w808 explicitly restored the app gate. R05
w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round233`; ledger
`inputPinRefreshW678Round233` chain extended; build-observation appJsBytes 1022101/appJsLines
16459 + w549/this test sha, graph digest, v146 domHooks.appJs refreshed. No product source edit.

Allowlist: at entry guard exit 1 with **9** unallowed findings across **5** files: one test
fixture assertion in `apps/local-runtime/test/w808-merge-train-provider.test.js` (negative
HOME-path probe; compatibility-fixture) and host-worktree paths in four round-233 evidence files
(`device-b-dev-r233-change-impact/local-verify.txt` ×3, `device-b-git-gate-2026-12-25-r233/arm64/host-facts.json`,
`.../r233/integration-result.json`, `.../r233/x86_64/raw/local-verify.txt` ×3; historical-evidence).
Added reviewed exact-path **BG-524** (1 compatibility-fixture) and **BG-525..BG-528**
(4 historical-evidence). Guard now exit 0: 4,106 findings / 4,106 allowlisted / 0 unallowed /
528 entries / 0 unused/errors/expired. Compatibility count 159→160. Policy tests bounded prior
BG-522..523 batch and added BG-524..528 block assertions.

### Verification at bea9805d + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-233 changed tests (4 files) | 61 tests · 61 pass · 0 fail |
| all 11 modified/affected tests | 135 tests · 135 pass · 0 fail |
| `v7-routing-team-extraction` (795/850 baseline) | 5 tests · 5 pass |
| `v7-p002-queue-goals-extraction` (strict <16500 gate) | 6 tests · 6 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 30 tests · 30 pass |
| legacy-brand guard | exit 0 · 4,106 findings all allowlisted · 528 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 51. Round 234 head ecbf8891 — w815 extraction #2 (16,381 lines), w813 governed merge train, Device B cache policy

Round 234 head ecbf8891 = 75f59c67 ancestry + gated fifth Device B candidate b294191a
(ciCachePolicy new module/tests; secret-scan fixture fixed), w814/w816 evidence, w813 governed
composed-delivery merge-train fix (new files/route, lifecycle changes) and w815 extraction #2
(gameStudioRoutes.js, 39 routes). Actual pins:
- **app.js -> 16,381 lines / 1,009,084 bytes / `b337f50d382cd21b5c4adb99cd05bdc0c0d21e7009a39a7015ee0854b87674df`**
  (was 16,459 / 1,022,101 / bff77bcf…)
- v3-client 35,363 / 2,973,343 / bcb37fbc…; v3-style 2,481 / 203,802 / 5b331da7…; Help
  624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53… unchanged.

Refresh: app line pins 16459→16381 and tight gates 16460→16382 across 37 modified test files; app
bytes/sha updated; w815 extraction test kept `APP_LINES_BEFORE=16459` (not swept) with AFTER=16381
and delta 78. w815's own route baseline remains 756 direct / 795 effective + digest
b7c1f8d4…/3261ae73… and all 5 tests pass. The older w801/routing test's expansion baseline (v7
routing module only) was recomputed after the removal of 39 game-studio routes: direct 795→756,
effective 850→811, order digest → 3ed41b1c1cb9326cd12e33d12b626369b5d1e0d8b7e3de6df90909c45cafbc90,
sorted-set digest → f3b815c8b30011f06dc49c375865ab29674c9dfba1042b7ed1989839101c8fbf, byMethod
get 355 / post 413 / patch 25 / delete 13 / put 5, net delta 39→117. Strict
v7-p002-queue-goals-extraction `<16500` gate remains and passes 6/6.

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round234`; ledger
`inputPinRefreshW678Round234` chain extended; build-observation appJsBytes 1009084/appJsLines
16381 + w549/this test sha, graph digest, v146 domHooks.appJs and w683 doc line pin →16381
refreshed. No product source edit.

Secret scan: the rebrand security audit flagged the r234 gate README's verbatim quote of the old
private-key literal (`possible private-key`). Reworded that prose to "an RSA private-key header
literal" (the scanner rules and fixture were not changed) and updated the README digest in its own
`digests.json` (9f6e131a…→78a7e3d4e41a9795ef57d49d8813156fc33f2d76d20a932f71dfad5cc2aa8e98).

Allowlist: entry guard exit 1 with **11** unallowed findings in **9** new r234 evidence files (host
worktree paths: dev evidence base-transfer/evidence/local-verify + gate arm64 host-facts,
fetch.stdout, integration-result, x86 raw base-transfer/evidence/local-verify). Added reviewed
exact-path **BG-529..BG-537** (9 historical-evidence; 11 occurrences). Guard now exit 0: 4,117
findings / 4,117 allowlisted / 0 unallowed / 537 entries / 0 unused/errors/expired. Policy tests
bounded BG-524..528 and added BG-529..537 block assertions; compatibility count remains 160.

### Verification at ecbf8891 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 380 tests · 374 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-234 changed tests (5 files) | 126 tests · 126 pass · 0 fail |
| all 38 modified/affected tests | 381 tests · 381 pass · 0 fail |
| extraction / routing baseline / strict gate | 15 tests · 15 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 32 tests · 32 pass |
| legacy-brand guard | exit 0 · 4,117 findings all allowlisted · 537 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 52. Round 235 head b69e7356 — w817 previews extraction #3, w820/w821 audit fixes, w819 distributed CI

Round 235 head b69e7356 = 7c53afa8 ancestry + w820 adversarial audit, w821 F1/F2/F3
seal/freshness fixes, w817 previews extraction #3 (previewRoutes.js; 23 routes), w818 local-AI
concurrency evidence, w819 distributed CI runner/evidence. Actual pins:
- **app.js -> 16,332 lines / 1,000,346 bytes / `9553e940fa913e05c13f6101a2099664741071dc02772698aee39cfce227d07c`**
  (was 16,381 / 1,009,084 / b337f50d…)
- v3-client 35,363 / 2,973,343 / bcb37fbc…; v3-style 2,481 / 203,802 / 5b331da7…; Help
  624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53… unchanged.

Refresh: app line pins 16381→16332 and tight gates 16382→16333 across 38 modified test files; app
bytes/sha refreshed. w817's `APP_LINES_BEFORE=16381` and `<16381` drop check were restored after
the literal sweep (AFTER 16332, delta 49); w817's own 795-route global contract and digests pass.
w815 delta 78→127 after previews extraction; w801 delta 117→166. Both older extraction tests'
route expansion baselines recomputed: w815 direct 756→733, effective 795→772, order digest
9c384571…, sorted-set cf657d95…, byMethod get341/post398/patch21/delete11/put1; w801 direct
756→733, effective 811→788, order ecfa0d8b…, sorted-set f40f84bb…, byMethod
get349/post398/patch24/delete12/put5. Strict `v7-p002-queue-goals-extraction` `<16500` gate intact
(6/6).

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round235`; ledger
`inputPinRefreshW678Round235` chain extended; build-observation appJsBytes 1000346/appJsLines
16332 + w549/this test sha, graph digest, v146 domHooks.appJs and w683 doc line pin →16332
refreshed. No product source edit.

Evidence repair: `distributedCIRunner.test.js` exposed that `reports/evidence/distributed-ci-real-r235/raw/combined.log`
(the runner's stdout.tap + '\n' + stderr.txt output) was referenced by SHA256SUMS and
evidence-x86_64.json but missing from the tree. Reconstructed it byte-for-byte from those two
inputs (54,983 B, sha256 92f5d5bc7cb4d164354d420ea88cba7f195e8a8bd71dc083f5c02a4368755bcc, matching
both references) and force-added it (`.gitignore` has `*.log`).

Allowlist: entry guard exit 1 with **8** unallowed findings: seven historical-evidence host/legacy
path records in `device-b-local-ai-r235/tasks.json`, `distributed-ci-real-r235/{baseline/local-baseline.json,
run-summary.json, source/runner-check.json, source/source-sync.json, telemetry/ci-state-b.json,
telemetry/telemetry-a.json}`, plus the stable dev Application Support remote-worker state path at
`scripts/local/distributed-ci-runner.mjs:796`. Added exact-path **BG-538..BG-544**
(historical-evidence) and **BG-545** (`migration`; narrow technical data-directory compatibility
path for the existing w786 state store, not a blanket script exception). Guard now exit 0:
4,125 findings / 4,125 allowlisted / 0 unallowed / 545 entries / 0 unused/errors/expired. Policy
tests bounded BG-529..537 and added BG-538..545 block assertions (7 historical + 1 migration).

### Verification at b69e7356 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-235 changed tests (5 files) | 35 tests · 35 pass · 0 fail |
| all 39 modified/affected tests | 387 tests · 387 pass · 0 fail |
| extraction / routing baseline / strict gate | 20 tests · 20 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 34 tests · 34 pass |
| legacy-brand guard | exit 0 · 4,125 findings all allowlisted · 545 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 53. Round 236 head 78e4da4f — w822 extraction #4, w823 merge-train mission view, Device B ownership planner

Round 236 head 78e4da4f = 397fe040 ancestry + sixth Device B commit 1db46c91
(worktreeOwnershipPlanner module/tests) + w824/w825 evidence, w823 merge-train mission view
and w822 extraction #4 (v7 context 23 + backups 16 routes to v7ContextRoutes/v7BackupRoutes;
repeater `--expand-route-module` support). Actual pins:
- **app.js -> 16,148 lines / 988,685 bytes / `c7e429d428d7e9df8401cb37db9fd3eb347e6d91a068cf64cee9b6c0dc4223df`**
  (was 16,332 / 1,000,346 / 9553e940…)
- v3-client 35,363 / 2,973,343 / bcb37fbc…; v3-style 2,481 / 203,802 / 5b331da7…; Help
  624,421 / 0258c2a9… semantic d6a55877…; shell 199,742 / c6846d53… unchanged.

Refresh: app line pins 16332→16148 and tight gates 16333→16149 across 39 modified test files;
app bytes/sha refreshed. w822's own `APP_LINES_BEFORE=16332` was preserved (AFTER 16148, delta
184) and its full five-module expanded contract remains 850 routes with the same sorted-set
digest 085e39db… and order digest 278bad79… (byMethod 369/438/25/13/5). The older extraction
baselines were recomputed after removing context+backups: w817 previews (game+previews expansion)
local 733→694 direct / local-effective 756→717 and 795→756, new order/set digests
a5134bdf…/64b4f5fa…, byMethod 333/389/22/11/1, delta 233; w815 game-studio direct 694,
effective 733, order cc78433e…, set b8336cf2…, byMethod 327/374/21/10/1, delta 311; w801
routing direct 694, effective 749, order 15748f1a…, set 1ef56f4b…, byMethod 335/374/24/11/5,
delta 350. Strict `v7-p002-queue-goals-extraction` `<16500` gate unchanged (6/6).

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round236`;
ledger `inputPinRefreshW678Round236` chain extended; build-observation appJsBytes 988685 /
appJsLines 16148 + w549/this test sha, graph digest, v146 domHooks.appJs and w683 doc line pin
→16148 refreshed. No product source edit.

Allowlist: entry guard exit 1 with **9** unallowed findings in **5** new round-236 evidence files
(`device-b-dev-r236-worktree-ownership/base-transfer.txt`,
`device-b-git-gate-2026-12-25-r236/arm64/host-facts.json`, `.../r236/integration-result.json`,
`.../r236/refs-check.txt` ×5, `.../r236/x86_64/raw/base-transfer.txt` — all recorded host
worktree/repository paths). Added reviewed exact-path **BG-546..BG-550** (historical-evidence).
Guard now exit 0: 4,134 findings / 4,134 allowlisted / 0 unallowed / 550 entries / 0 unused/
errors/expired. Policy tests bounded BG-538..545 and added BG-546..550 block assertions.

### Verification at 78e4da4f + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-236 changed tests (3 files) | 122 tests · 122 pass · 0 fail |
| all 40 modified/affected tests | 394 tests · 394 pass · 0 fail |
| extraction / routing baseline / strict gate | 26 tests · 26 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 36 tests · 36 pass |
| legacy-brand guard | exit 0 · 4,134 findings all allowlisted · 550 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 54. Round 237 head 031c7ff6 — w826 mission-view API, w827 Mission Control UI, w828 distributed CI

Round 237 head 031c7ff6 = 27575530 ancestry + w826 owner mission-view API wiring (app.js
same-line only), w827 read-only merge-train Mission Control UI wiring in v3-client/v3-style and
live Chromium evidence, w828 distributed CI suite extension (385 tests at e3d06c62). Actual pins:
- **app.js -> 16,148 lines / 988,837 bytes / `4b441ffdf1622f63eacaaf5bc3c17ef550e13e3e4caeb5eee29e492f5cf5f712`**
  (was 16,148 / 988,685 / c7e429d4…; lines unchanged)
- **v3-client -> 35,910 lines / 3,016,237 bytes / `cf8c6f58bb5d66e62365369fff0c7080dbfab1b01943f0b273d7db182b251d85`**
  (was 35,363 / 2,973,343 / bcb37fbc…)
- **v3-style.css -> 2,498 lines / 204,670 bytes / `cbbc638dfd502c99aebb162829bb7462f8cb96ba1c00790c94d2534fc55789c4`**
  (was 2,481 / 203,802 / 5b331da7…)
- Help source 624,421 / 0258c2a9… semantic d6a55877… and shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha and v3-client line/byte/sha pins across six Help/QA tests; H08 validation
evidence `pinnedInputs.v3ClientSha256` → cf8c6f58… and `CURRENT_V3_CLIENT` 35910/3016237; added
`pinRefreshW678Round237` (W772 block kept historical at bcb37fbc…/2973343/35363 and its live
equality assertions rewired to the new block) in H08 + triggers + QA faultlab + QA permission.
H08 counts/trigger snapshot remained consistent (no count edit required); H08 and Help suites pass.
UX prefix pin → e2d66e25…; token independent audit logical-margin/padding mentions 59→61 after the
w827 CSS addition. Existing extraction/routing/game-studio/previews/w822 baselines remain 26/26
(w826 route is same-line/in module, no change to app-local counts/digests).

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round237`;
ledger `inputPinRefreshW678Round237`; build-observation appJsBytes 988837 + test sha, graph
digest, v146 domHooks.appJs refreshed (app lines 16148 unchanged; w683 doc line unchanged). No
product source edit.

Allowlist: entry guard exit 1 with **6** unallowed findings in six new
`reports/evidence/device-b-distributed-ci-r237/` evidence files (baseline/local-baseline.json,
run-summary.json, source/runner-check.json, source/source-sync.json, telemetry/ci-state-b.json,
telemetry/telemetry-a.json — recorded host worktree / legacy dev Application Support paths).
Added reviewed exact-path **BG-551..BG-556** (historical-evidence). Guard now exit 0: 4,140
findings / 4,140 allowlisted / 0 unallowed / 556 entries / 0 unused/errors/expired. Policy tests
bounded BG-546..550 and added BG-551..556 block assertions.

### Verification at 031c7ff6 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-237 changed tests (5 files) | 30 tests · 29 pass · 0 fail · 1 skip |
| all 17 modified/affected tests | 197 tests · 194 pass · 0 fail · 3 skip |
| extraction / routing baseline / strict gate | 26 tests · 26 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass · 0 fail |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 38 tests · 38 pass |
| legacy-brand guard | exit 0 · 4,140 findings all allowlisted · 556 entries |

No residual failures. R01 regenerated once from this candidate. No push.

## 55. Round 238 head 9d9bf367 — w830 requestAuthGate extraction #5 + w829 live Mission UI + Device B concurrency policy

Round 238 head 9d9bf367 = 88b290cd ancestry + w830 extraction #5 (request auth gate moved to
`requestAuthGate.js`: 1,494 lines / 83,327 B / cdfa096f…; app.js 16,148→14,733 lines),
w829 live Mission UI real-backend evidence e1c0f53d, seventh Device B commit 34c2503f
(localModelConcurrencyPolicy) + evidence 3ebe6e90/ce345366. Actual pins:
- **app.js -> 14,733 lines / 909,364 bytes / `9c6d6823f9eaa02fbb4b7c9e2820345fffff736636f92ae21a10c4c1768a15ed`**
  (was 16,148 / 988,837 / 4b441ffd…); **createApp 14,006 lines / 863,464 B** (was 15,422).
- v3-client 35,910 / 3,016,237 / cf8c6f58…; v3-style 2,498 / 204,670 / cbbc638d…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53… unchanged.

Refresh: app line pins 16148→14733 and tight gates 16149→14734 across 40 modified test files;
app bytes/sha refreshed. w830 `APP_LINES_BEFORE=16148` preserved (AFTER 14733, delta 1,415) and
its CREATE_APP 15,422→14,006 constants already in the new test. Older extraction deltas
recomputed against the post-#5 app: w822 1599, w817 1648, w815 1726, w801 1765. All route
baselines and digests remain unchanged (850 expanded; w830 says same digests; extraction group
32/32 including w830 and strict `<16500` gate).

One missed static relocation: `v7-a1-06-workspace-tree-ui.test.js` still asserted the
workspace-tree owner gate literal against app.js. It now reads `requestAuthGate.js` (where the
branch moved unchanged) and additionally asserts app.js no longer carries that literal — same
assertion strength, legitimate relocation like the w830-listed files (this file was in the
modified set via the app line pin). No product source edit.

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round238`;
ledger `inputPinRefreshW678Round238`; build-observation appJsBytes 909364 / appJsLines 14733 +
test sha, graph digest, v146 domHooks.appJs and w683 doc line pin →14733 refreshed.

Allowlist: entry guard exit 1 with **14** unallowed findings in **7** new r238 evidence files
(device-b-dev-r238-model-concurrency base-transfer.txt ×2, local-verify.txt ×1;
device-b-git-gate-2026-12-25-r238 arm64/host-facts.json, integration-result.json,
refs-check.txt ×6, x86_64/raw/base-transfer.txt ×2, x86_64/raw/local-verify.txt ×1 — all
recorded host worktree/repository paths). Added reviewed exact-path **BG-557..BG-563**
(historical-evidence). Guard now exit 0: 4,154 findings / 4,154 allowlisted / 0 unallowed / 563
entries / 0 unused/errors/expired. Policy tests bounded BG-551..556 and added BG-557..563 block.

### Verification at 9d9bf367 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-238 changed tests (19 files) | 231 tests · 229 pass · 0 fail · 2 skip |
| all 42 modified/affected tests | 410 tests · 410 pass |
| extraction / routing baseline / strict gate (incl. w830 + qge) | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 40 tests · 40 pass |
| legacy-brand guard | exit 0 · 4,154 findings all allowlisted · 563 entries |

Full local-runtime `node --test test/*.test.js` before the final allowlist/R01 refresh was
4,189 tests / 4,069 pass / 4 fail / 116 skip; the 4 were the expected R01 stale manifest and
three allowlist failures now fixed (allowlist 40/40). It also rewrote the unrelated
v64-app-bundle-updater evidence timestamps; that side effect was reverted uncommitted, not part
of this candidate. No residual failures. R01 regenerated once from this candidate. No push.

## 56. Round 239 head d52bef2f — w833 token accounting API, w834 token accounting UI, eighth Device B budgetForecast

Round 239 head d52bef2f = 81f49e7b ancestry + w833 owner-only token accounting API (new
`tokenAccountingApi.js` route `GET /api/v1/outcome-economics/token-accounting`, wired same-line
in app.js), w834 read-only Token accounting UI in Outcome Economics with live Chromium evidence,
and eighth Device B commit 14546409 budgetForecast + evidence e66c853a/ca14df7b. Actual pins:
- **app.js -> 14,733 lines (unchanged) / 909,646 bytes / `8b463a42baecb36ce1be9879a9bb34bbeac079a26a1ddcfc92666d13f672c428`**
  (was 14733 / 909364 / 9c6d6823…)
- **v3-client -> 36,574 lines / 3,061,370 bytes / `813fe132abb0f2cfbd6452a7077c51cd6c3f070a01bfa6158f28fb8fde47770e`**
  (was 35910 / 3016237 / cf8c6f58…)
- **v3-style.css -> 2,538 lines / 207,443 bytes / `f6f4aac95cf7cc5b9265979af90404bf2104c0b9ee2dc05d1bf41d584a65d7de`**
  (was 2498 / 204670 / cbbc638d…)
- Help source 624,421 / 0258c2a9… and shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across tests (lines unchanged, no gate shift). v3-client line/bytes/sha
pins across six Help/QA tests; H08 validation `pinnedInputs.v3ClientSha256` → 813fe132… and
CURRENT_V3_CLIENT 36574/3061370; added `pinRefreshW678Round239` (W772 and W237 blocks remain
historical at their old sha/bytes/lines; live equality assertions rewired to the new block) in
H08/triggers/QA-faultlab/QA-permission. H08 trigger/inventory snapshot unchanged; Help pass.

w833 adds the token-accounting GET through an imported module registrar on the existing
analytics line (no new app.js direct static literal); existing extraction/routing baselines are
unchanged and the group (w830/w822/w817/w815/w801/qge) passes 32/32. w834 adds a trailing CSS
block after the V10 block: `v10-ux-responsive-shell-independent-audit`, `v10-ux-mobile-polish`
and `vanthor-visual-a11y-acceptance` each now expect 3 @media rules (two historical + w834
token-accounting); token independent audit logical-margin/padding mentions 61→62. No product
source edit.

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round239`;
ledger `inputPinRefreshW678Round239`; build-observation appJsBytes 909646 / lines 14733 + test
sha, graph digest, v146 domHooks.appJs refreshed.

Allowlist: entry guard exit 1 with **17** unallowed findings in **7** new r239 evidence files
(`device-b-dev-r239-budget-forecast/{base-transfer.txt×2,local-verify.txt×3}`;
`device-b-git-gate-2026-12-25-r239/{arm64/host-facts.json,integration-result.json,refs-check.txt×5,x86_64/raw/base-transfer.txt×2,x86_64/raw/local-verify.txt×3}` — recorded host worktree
/ repository paths). Added reviewed exact-path **BG-564..BG-570** (historical-evidence). Guard
now exit 0: 4,171 findings / 4,171 allowlisted / 0 unallowed / 570 entries / 0 unused/errors/
expired. Policy tests bounded BG-557..563 and added BG-564..570 block assertions.

### Verification at d52bef2f + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-239 changed tests (4 files) | 99 tests · 98 pass · 0 fail · 1 skip |
| all 20 modified/affected tests | 222 tests · 217 pass · 0 fail · 5 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 42 tests · 42 pass |
| legacy-brand guard | exit 0 · 4,171 findings all allowlisted · 570 entries |

Full local-runtime `node --test test/*.test.js` before the final R01 refresh: 4,220 tests /
4,101 pass / 2 fail / 117 skip; failures were the expected stale R01 manifest and a second
style media-count assertion (`vanthor-visual-a11y-acceptance`, now 3) — both fixed. That run
rewrote the unrelated v64-app-bundle-updater evidence timestamps; reverted uncommitted. No
residual failures. R01 regenerated once from this candidate. No push.

## 57. Round 240 head 91e14712 — w838 Help human-review owner API, w837 token UI real-backend evidence, ninth Device B model broker

Round 240 head 91e14712 = 49f568e3 ancestry + w838 owner-only Help human-review API
(`helpReviewApi.js`, 618 lines; app.js same-line `registerHelpReviewRoutes(app, {...})` wiring),
w837 real-backend Token accounting UI live evidence (17 new evidence files only; no product
changes), and ninth Device B commit 1d025352 localModelWorkerBroker + evidence 7849c541/4cbd38ed.
Actual pins:
- **app.js -> 14,733 lines (unchanged) / 909,978 bytes / `ba990710edc82766076752ace4e51b125f5f04a23ef5e228ec13b72c0056129b`**
  (was 909646 / 8b463a42…; lines unchanged)
- v3-client 36,574 / 3,061,370 / 813fe132…; v3-style 2,538 / 207,443 / f6f4aac9…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across affected Help/QA/audit tests (lines unchanged, no gate shift).
No v3/pin/doc H08 count change was needed; Help/H08/H03 passes. w838's help-review routes are
registered through the imported `registerHelpReviewRoutes(app, ...)` on the existing helpRuntime
line (same-line, no new app.js direct literal); extraction/routing baseline group remains
unchanged and passes 32/32. App lines stay 14,733.

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round240`;
ledger `inputPinRefreshW678Round240`; build-observation appJsBytes 909978 / lines 14733 + test
sha, graph digest, v146 domHooks.appJs refreshed.

Allowlist: entry guard exit 1 with **15** unallowed findings in **9** new r240 evidence files
(`device-b-dev-r240-model-broker/{base-transfer.txt×2,evidence.json×1,local-verify.txt×1}`;
`device-b-git-gate-2026-12-25-r240/{arm64/host-facts.json,integration-result.json,refs-check.txt×5,x86_64/raw/base-transfer.txt×2,x86_64/raw/evidence.json×1,x86_64/raw/local-verify.txt×1}`
— recorded host worktree / repository paths). Added reviewed exact-path **BG-571..BG-579**
(historical-evidence). Guard now exit 0: 4,186 findings / 4,186 allowlisted / 0 unallowed / 579
entries / 0 unused/errors/expired. Policy tests bounded BG-564..570 and added BG-571..579 block.

### Verification at 91e14712 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-240 changed tests (3 files) | 88 tests · 86 pass · 0 fail · 2 skip |
| all 12 modified/affected tests | 155 tests · 155 pass |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 44 tests · 44 pass |
| legacy-brand guard | exit 0 · 4,186 findings all allowlisted · 579 entries |

Full local-runtime `node --test test/*.test.js` before the final R01 refresh: 4,233 tests /
4,113 pass / 1 fail / 119 skip; the one failure was the expected stale R01 manifest, now
regenerated. That run again rewrote unrelated v64-app-bundle-updater evidence timestamps;
reverted uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 58. Round 241 head 0e340dc4 — w841 Help review UI, w842 budget forecast API, w843 Device B CI r241

Round 241 head 0e340dc4 = d2a59466 ancestry + w841 owner-only Help human-review UI in Settings
(v3-client/v3-style + live Chromium evidence; Help source/store unchanged; H08 live inventory
not re-run, new controls off registry), w842 owner-only budget forecast API (new
`budgetForecastApi.js` route registered same-line in app.js), w843 Device B real distributed CI
r241 evidence (603/603 at f4a9d120). Actual pins:
- **app.js -> 14,733 lines (unchanged) / 910,353 bytes / `36df94481f5f25fad9a3c2cd58afea98017e173f96b0d9ecbba0ac46baa5fbba`**
  (was 909978 / ba990710…; lines unchanged)
- **v3-client -> 37,728 lines / 3,130,037 bytes / `5753e06f035d044ba233fb5057950ab705398dd7f9672a2d7ca9e5cf149a9a24`**
  (was 36574 / 3061370 / 813fe132…)
- **v3-style.css -> 2,630 lines / 215,442 bytes / `6ee5c03e62096d98b1a1448bed3c2e22a3cd734e2fe864e55ccdf8f1455e38ff`**
  (was 2538 / 207443 / f6f4aac9…)
- Help source 624,421 / 0258c2a9… and shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across affected Help/QA/audit tests (lines unchanged, no gate shift).
v3-client line/bytes/sha across six Help/QA tests; H08 `pinnedInputs.v3ClientSha256` →
5753e06f… and CURRENT_V3_CLIENT 37728/3130037; added `pinRefreshW678Round241` (W772/W237/W239
blocks stay historical at their old sha/bytes/lines; live equality assertions rewired to the new
block) in H08/triggers/QA-faultlab/QA-permission. H08 live inventory not re-run; new controls off
registry; H08 snapshot/counts unchanged; Help suite passes. w842 budget-forecast route goes
through imported registrar on its same-line call (no new app.js direct literal); extraction /
routing baseline group unchanged 32/32, no fixture/digest edit.

w841 style additions (Help review Settings card): UX audit block now has 4 @media rules
(updated three tests: UX responsive 3→4, UX mobile polish 3→4, vanthor-visual-a11y 3→4), token
audit RTL logical-margin/padding mentions 62→65, and UX geometry heights array adds the w841
18px/20px entries after the four 44px touch fixes. No product source edit.

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round241`;
ledger `inputPinRefreshW678Round241`; build-observation appJsBytes 910353 / lines 14733 + test
sha, graph digest, v146 domHooks.appJs refreshed.

Allowlist: entry guard exit 1 with **6** unallowed findings in six new
`device-b-distributed-ci-r241/` evidence files (`baseline/local-baseline.json`, `run-summary.json`,
`source/runner-check.json`, `source/source-sync.json`, `telemetry/ci-state-b.json`,
`telemetry/telemetry-a.json` — recorded host worktree / legacy dev state paths). Added reviewed
exact-path **BG-580..BG-585** (historical-evidence). Guard now exit 0: 4,192 findings / 4,192
allowlisted / 0 unallowed / 585 entries / 0 unused/errors/expired. Policy tests bounded
BG-571..579 and added BG-580..585 block.

### Verification at 0e340dc4 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-241 changed tests (4 files) | 46 tests · 45 pass · 0 fail · 1 skip |
| all 20 modified/affected tests | 226 tests · 221 pass · 0 fail · 5 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 46 tests · 46 pass |
| legacy-brand guard | exit 0 · 4,192 findings all allowlisted · 585 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,277 tests / 4,156
pass / 1 fail / 120 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 59. Round 242 head 74f9313e — w844 Budget forecast UI, w845 storage admission API

Round 242 head 74f9313e = cfc989fa ancestry + w844 read-only Budget forecast card in V7
Controls → Budget & hard limits (`#v3-budget-forecast`, v3-client/v3-style + live/evidence),
w845 owner-only read-only storage admission API (`storageAdmissionApi.js`, 587 lines; app.js
same-line route) and the related 16 tests. Actual pins:
- **app.js -> 14,733 lines (unchanged) / 911,188 bytes / `10d593c914813223023b251adc7576b5378bc7912fb06d4586625548eaa9e480`**
  (was 910353 / 36df9448…; lines unchanged)
- **v3-client -> 38,588 lines / 3,190,513 bytes / `b9dfc532e6f7e5089e257a6378bf90929761a6662789d1ca08c7914cb6095904`**
  (was 37728 / 3130037 / 5753e06f…)
- **v3-style.css -> 2,684 lines / 219,195 bytes / `2ab9cd176d02099dc1fad6c4ead0547febec084fbe46aa746ad3b778ff6d1f01`**
  (was 2630 / 215442 / 6ee5c03e…)
- Help source 624,421 / 0258c2a9… and shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across affected Help/QA/audit tests (lines unchanged, no gate shift).
v3-client line/bytes/sha across six Help/QA tests; H08 `pinnedInputs.v3ClientSha256` →
b9dfc532… and CURRENT_V3_CLIENT 38588/3190513; added `pinRefreshW678Round242` (W772/W237/W239/
W241 blocks stay historical at their old sha/bytes/lines; live equality assertions rewired to the
new block) in H08/triggers/QA-faultlab/QA-permission. H08 inventory snapshot/counts unchanged;
Help suite passes. w845 storage-admission route goes through imported registrar on its same-line
call (no new app.js direct literal); extraction/routing baseline group unchanged 32/32.

w844 style additions: UX audit block now has 6 @media rules (updated three tests: UX responsive
4→6, UX mobile polish 4→6, vanthor-visual-a11y 4→6); token audit RTL logical-margin/padding
mentions 65→66. No other UX geometry/height change was needed. No product source edit.

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round242`;
ledger `inputPinRefreshW678Round242`; build-observation appJsBytes 911188 / lines 14733 + test
sha, graph digest, v146 domHooks.appJs refreshed.

Allowlist: guard was already PASS at round 242 — 4,192 findings / 4,192 allowlisted / 0
unallowed / 585 entries / 0 unused/errors/expired. No new allowlist entries or policy edits
were needed.

### Verification at 74f9313e + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-242 changed tests (3 files) | 42 tests · 41 pass · 0 fail · 1 skip |
| all 18 modified/affected tests | 180 tests · 175 pass · 0 fail · 5 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 46 tests · 46 pass |
| legacy-brand guard | exit 0 · 4,192 findings all allowlisted · 585 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,319 tests / 4,197
pass / 1 fail / 121 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 60. Round 243 head 32001722 — w847 Storage admission UI, w846 real-backend Budget forecast evidence, tenth Device B pool controller

Round 243 head 32001722 = d76d8105 ancestry + w847 read-only Storage admission card in V7
Budget & hard limits after the budget forecast (v3-client/v3-style + live evidence), w846
real-backend Budget forecast OK live evidence (tests/docs only), and tenth Device B commit
99ae873f localModelPoolController + evidence 8ba8f9b4/e75f0846. Actual pins:
- **app.js unchanged — 14,733 lines / 911,188 bytes / `10d593c914813223023b251adc7576b5378bc7912fb06d4586625548eaa9e480`**
- **v3-client -> 39,549 lines / 3,258,693 bytes / `028515063f54b9f67f0196d4ed7191010d2dd05faabf05b4f1a273107160321a`**
  (was 38588 / 3190513 / b9dfc532…)
- **v3-style.css -> 2,763 lines / 226,074 bytes / `4af48d1ab01c54387e7f9abd04c1b238875a9ae43f8b8215ae7b546e092727d9`**
  (was 2684 / 219195 / 2ab9cd17…)
- Help source 624,421 / 0258c2a9… and shell 199,742 / c6846d53… unchanged.

Refresh: app lines/bytes/sha and R05/ledger/build-observation/graph/v146 unchanged (app hash
still matches the round 242 snapshot; validation passes). v3-client line/bytes/sha across six
Help/QA tests; H08 `pinnedInputs.v3ClientSha256` → 02851506… and CURRENT_V3_CLIENT
39549/3258693; added `pinRefreshW678Round243` (W772/W237/W239/W241/W242 blocks stay historical
at their old sha/bytes/lines; live equality assertions rewired to the new block) in
H08/triggers/QA-faultlab/QA-permission. H08 inventory snapshot/counts unchanged; Help suite
passes. No route change: w847 is UI only and w846 tests/docs only; extraction/routing group
unchanged 32/32.

w847 style additions: UX audit block now has 8 @media rules (updated three tests: UX responsive
6→8, UX mobile polish 6→8, vanthor-visual-a11y 6→8); token audit RTL logical-margin/padding
mentions 66→68. No other geometry/height assertion change was needed. No product source edit.

Allowlist: entry guard exit 1 with **17** unallowed findings in **11** new r243 evidence files:
`device-b-dev-r243-pool-controller/{README.md,base-transfer.txt×2,evidence.json,local-state-before.txt}`;
`device-b-git-gate-2026-12-25-r243/{arm64/host-facts.json,integration-result.json,refs-check.txt×5,x86_64/raw/README.md,x86_64/raw/base-transfer.txt×2,x86_64/raw/evidence.json,x86_64/raw/local-state-before.txt}`
— recorded host worktree / repository paths. Added reviewed exact-path **BG-586..BG-596**
(historical-evidence). Guard now exit 0: 4,209 findings / 4,209 allowlisted / 0 unallowed / 596
entries / 0 unused/errors/expired. Policy tests bounded BG-580..585 and added BG-586..596 block.

### Verification at 32001722 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-243 changed tests (4 files) | 95 tests · 91 pass · 0 fail · 4 skip |
| all 12 modified/affected tests | 144 tests · 139 pass · 0 fail · 5 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 48 tests · 48 pass |
| legacy-brand guard | exit 0 · 4,209 findings all allowlisted · 596 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,345 tests / 4,219
pass / 1 fail / 125 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 61. Round 244 head 959fce69 — w852 packaged Help review store fix, w850 storage real-statfs evidence, w851 Device B CI r244

Round 244 head 959fce69 = e17ceb92 ancestry + w852 packaged Help review store fix
(helpReviewApi.js, packaging helpers/scripts, app.js +4 lines), w850 storage admission
real-statfs live evidence (tests/docs only), w851 Device B real distributed CI r244 (674/674
at 437ac705). Actual pins:
- **app.js -> 14,737 lines / 911,521 bytes / `c06662960852ab94204fc47d37697bab7c26365fbc20e6a010c6fb391be7b04b`**
  (was 14733 / 911188 / 10d593c9…)
- v3-client 39,549 / 3,258,693 / 02851506…; v3-style 2,763 / 226,074 / 4af48d1a…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53… unchanged.

Refresh: app line pins 14733→14737 and tight gates 14734→14738 across 39 modified test files;
app bytes/sha refreshed. Cumulative extraction deltas updated after +4 lines: w822 1595, w817
1644, w815 1722, w801 1761; all route baselines/digests unchanged and extraction group 32/32.
w830 `APP_LINES_BEFORE` stays 16148 / AFTER 14737; w683 doc line →14737 (then audit passes).
No v3-client/style pin change; Help/H08 contract remains unchanged (Help source unchanged).

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round244`;
ledger `inputPinRefreshW678Round244`; build-observation appJsBytes 911521 / appJsLines 14737 +
test sha; graph digest; v146 domHooks.appJs refreshed. No product source edit.

Allowlist: entry guard exit 1 with **13** unallowed findings in **10** files: 7 historical
host-path findings in `device-b-distributed-ci-r244/{baseline/local-baseline.json,run-summary.json,source/runner-check.json,source/source-sync.json,telemetry/ci-state-b.json,telemetry/telemetry-a.json}`
and `storage-admission-ui-live-real-r244/live-smoke.json`; 1 `compatibility-fixture` at
`apps/local-runtime/test/w852-help-review-packaged-store.test.js` (synthetic temp packaged app
dir name); 2 `migration` docs (`docs/help/review/README.md`,
`docs/implementation/workstreams/w852-help-review-packaged-store.md`) documenting the stable
legacy per-user Application Support data-dir names. Added reviewed exact-path **BG-597..BG-606**
(597 fixture, 598-599 migration, 600-606 historical evidence) and raised the reviewed
compatibility-fixture count 160→161. Guard now exit 0: 4,223 findings / 4,223 allowlisted / 0
unallowed / 606 entries / 0 unused/errors/expired. Policy tests bounded BG-586..596 and added
BG-597..606 mixed-category block assertions.

### Verification at 959fce69 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-244 changed tests (4 files) | 19 tests · 17 pass · 0 fail · 2 skip |
| all 42 modified/affected tests | 420 tests · 420 pass |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 50 tests · 50 pass |
| legacy-brand guard | exit 0 · 4,223 findings all allowlisted · 606 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,356 tests / 4,228
pass / 1 fail / 127 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 62. Round 245 head 720e5681 — w853 storage inventory scanner, w854 Help review promotion CLI, eleventh Device B quality ledger

Round 245 head 720e5681 = 88f98752 ancestry + w853 bounded read-only storage inventory
scanner and admission API default scan (storageInventoryScanner.js, storageAdmissionApi.js),
w854 safe Help review store promotion CLI (`scripts/help-review-promote.mjs` + tests/docs) and
eleventh Device B commit 684b53b1 localModelQualityLedger + evidence 49d84825/7c2cdec4. Pins:
- **app.js -> 14,737 lines (unchanged) / 911,805 bytes / `866de49e18500d2999b725f7761cadbd3258df6f681983268e52a2c460279ed2`**
  (was 911521 / c0666296…; lines unchanged)
- v3-client 39,549 / 3,258,693 / 02851506…; v3-style 2,763 / 226,074 / 4af48d1a…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across affected tests only; line pins stay 14737 and tight gates 14738.
No route baseline change: w853 adds the scanner via the existing admission API/registrar, and
extraction/routing group remains 32/32. R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS
via `reconciledByW678Round245`; ledger `inputPinRefreshW678Round245`; build-observation
appJsBytes 911805 / appJsLines 14737 + test sha; graph digest; v146 domHooks.appJs refreshed.

Allowlist: entry guard exit 1 with **25** unallowed findings in **15** files. Added reviewed
exact-path **BG-607..BG-621**: 2 `migration` entries — `docs/implementation/workstreams/help-review-store-promotion.md`
(4 findings) and the --help examples in `scripts/help-review-promote.mjs` at lines 827-828
(2 findings), narrow technical stable per-user Application Support Dev/Stable store paths only;
13 `historical-evidence` entries — 19 host-path findings in `device-b-dev-r245-quality-ledger/`
(README.md, base-transfer.txt, evidence.json, local-state-before.txt×2, local-verify.txt) and
`device-b-git-gate-2026-12-25-r245/` (arm64/host-facts.json, integration-result.json,
refs-check.txt×5, x86_64/raw/README.md, base-transfer.txt, evidence.json,
local-state-before.txt×2, local-verify.txt). Guard now exit 0: 4,250 findings / 4,250
allowlisted / 0 unallowed / 621 entries / 0 unused/errors/expired. Policy tests bounded
BG-597..606 and added BG-607..621 block (2 migration + 13 historical).

### Verification at 720e5681 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 388 tests · 382 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-245 changed tests (6 files) | 107 tests · 105 pass · 0 fail · 2 skip |
| all 12 modified/affected tests | 163 tests · 163 pass |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 52 tests · 52 pass |
| legacy-brand guard | exit 0 · 4,250 findings all allowlisted · 621 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,387 tests / 4,259
pass / 1 fail / 127 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 63. Round 246 head d883a948 — w857 adversarial audit, w859 Help review store note UI, w858 Device B CI r246

Round 246 head d883a948 = 6ab8dcdb ancestry + w857 independent adversarial audit (new
tests/scripts/evidence/docs only; PASS_WITH_FINDINGS 7), w859 Help review store mode/note UI in
v3-client/v3-style (no backend change), w858 Device B CI r246 (734/734 at 46de4267). Pins:
- **app.js unchanged — 14,737 lines / 911,805 bytes / `866de49e18500d2999b725f7761cadbd3258df6f681983268e52a2c460279ed2`**
- **v3-client -> 39,602 lines / 3,264,255 bytes / `b620c627b0ab63468e948050a3ffee816ab5f8a396bb03fdc80d9d14527b6efe`**
  (was 39549 / 3258693 / 02851506…)
- **v3-style.css -> 2,771 lines / 226,928 bytes / `0bfebe5eda38fdf20218fb20cb90ceeed17526cd8768f18d7a1720895211c2f2`**
  (was 2763 / 226074 / 4af48d1a…)
- Help source 624,421 / 0258c2a9… and shell 199,742 / c6846d53… unchanged.

Refresh: v3-client line/bytes/sha across six Help/QA tests; H08 `pinnedInputs.v3ClientSha256` →
b620c627… and CURRENT_V3_CLIENT 39602/3264255; added `pinRefreshW678Round246` (W772/W237/W239/
W241/W242/W243 blocks stay historical at their old sha/bytes/lines; live equality assertions
rewired to the new block) in H08/triggers/QA-faultlab/QA-permission. H08 inventory snapshot/counts
unchanged; Help suite passes. w859's 8-line CSS addition did not change pinned media counts or
token-audit counts (audit passes). App unchanged, so R05/ledger/build-observation/graph/v146
needed no edits; extraction/routing baselines unchanged 32/32.

Allowlist: entry guard exit 1 with **7** unallowed findings: 1 synthetic packaged-layout path
fixture at `apps/local-runtime/test/w859-help-review-store-note.test.js` and 6 host-path findings
in `device-b-distributed-ci-r246/{baseline/local-baseline.json,run-summary.json,source/runner-check.json,source/source-sync.json,telemetry/ci-state-b.json,telemetry/telemetry-a.json}`.
Added reviewed exact-path **BG-622..BG-628**: 1 `compatibility-fixture` (W859 fixture) and 6
`historical-evidence`; compatibility-fixture count 161→162. Guard now exit 0: 4,257 findings /
4,257 allowlisted / 0 unallowed / 628 entries / 0 unused/errors/expired. Policy tests bounded
BG-607..621 and added BG-622..628 block.

### Verification at d883a948 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 405 tests · 399 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-246 changed tests (3 files) | 35 tests · 35 pass |
| all 8 modified/affected tests | 121 tests · 120 pass · 0 fail · 1 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 54 tests · 54 pass |
| legacy-brand guard | exit 0 · 4,257 findings all allowlisted · 628 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,420 tests / 4,292
pass / 1 fail / 127 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 64. Round 246 audit-fix head 90de7b1e — w860/w861/w862 W857 finding fixes, no app/UI pin change

Round 246 audit-fix head 90de7b1e = add66668 ancestry + w860 fixes (budgetForecastApi.js,
tokenAccountingApi.js, outcomeEconomics.js), w861 fixes (storageInventoryScanner.js,
storageAdmissionApi.js), w862 fixes (scripts/help-review.mjs, help-review-promote.mjs) with
tests/docs/evidence. Pins **unchanged**:
- app.js 14,737 lines / 911,805 bytes / `866de49e18500d2999b725f7761cadbd3258df6f681983268e52a2c460279ed2`
- v3-client 39,602 / 3,264,255 / b620c627…; v3-style 2,771 / 226,928 / 0bfebe5e…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53….

Refresh: no app/v3/help pin or help-trigger count changed; R05/ledger/build-observation/graph/
v146 needed no edit (validation passes). Extraction/routing baselines remain 32/32. New audit-fix
suites + w857 adversarial audit total 38/38 pass.

Allowlist: entry guard exit 1 with **4** unallowed host-path findings in two new evidence files:
`reports/evidence/scanner-storage-audit-fixes-w861/w857-repro-after-fix.txt` (2) and
`reports/evidence/w862-help-review-audit-fixes-r246/w857-repro-after-fix.txt` (2) — absolute
host worktree paths in captured stack traces. Added exact-path **BG-629..BG-630**
(historical-evidence). Guard now exit 0: 4,261 findings / 4,261 allowlisted / 0 unallowed / 630
entries / 0 unused/errors/expired. Policy tests bounded BG-622..628 and added BG-629..630 block.

### Verification at 90de7b1e (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 426 tests · 420 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| audit-fix changed tests (3 files) | 21 tests · 21 pass |
| new audit-fix + w857 audit suites | 38 tests · 38 pass |
| all 2 modified tests | 56 tests · 56 pass |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 56 tests · 56 pass |
| legacy-brand guard | exit 0 · 4,261 findings all allowlisted · 630 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,443 tests / 4,315
pass / 1 fail / 127 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 65. Round 247 head 75f09292 — w863 legacy outcome reader resilience, w864 post-fix audit recheck

Round 247 head 75f09292 = a4b10c01 ancestry + w863 legacy outcome reader resilience
(outcomeEconomics.js + app.js 1-line /usage route → listUsageWithCoverage) and w864 independent
post-fix verification (new audit script + evidence/docs; 71/71 checks F1–F7 FIXED, F6 ABA
residual). Pins:
- **app.js -> 14,737 lines (unchanged) / 911,795 bytes / `f2b73cd7e43353ec48d24a7f47debca6319a86bff4fe27dcdbed3c37ddd7dfcf`**
  (was 911805 / 866de49e…; lines unchanged)
- v3-client 39,602 / 3,264,255 / b620c627…; v3-style 2,771 / 226,928 / 0bfebe5e…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across affected tests; line pins stay 14737 and tight gates 14738.
No v3/help pin change; no route baseline change (extraction/routing group 32/32). R05
w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round247`; ledger
`inputPinRefreshW678Round247`; build-observation appJsBytes 911795 / lines 14737 + test sha;
graph digest; v146 domHooks.appJs refreshed. Independent w864 verification script exited 0
with ALL_FIXED_WITH_DOCUMENTED_RESIDUALS (F1 14, F2 11, F3 7, F4 8, F5 8, F6 10 + 1 residual,
F7 13 checks).

Allowlist: entry guard exit 1 with **4** unallowed host-path findings in 3 new evidence files:
`reports/evidence/audit-postfix-recheck-r247/w857-historical-repro.txt` (2),
`.../w864-verification.txt` (1), `reports/evidence/w863-outcome-reader-resilience/before-fix-w863-2-failure.txt`
(1). Added exact-path **BG-631..BG-633** (historical-evidence). Guard now exit 0: 4,265
findings / 4,265 allowlisted / 0 unallowed / 633 entries / 0 unused/errors/expired. Policy tests
bounded BG-629..630 and added BG-631..633 block.

### Verification at 75f09292 + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 426 tests · 420 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-247 changed tests (2 files) | 14 tests · 14 pass |
| all 12 modified/affected tests | 169 tests · 169 pass |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 58 tests · 58 pass |
| legacy-brand guard | exit 0 · 4,265 findings all allowlisted · 633 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,451 tests / 4,323
pass / 1 fail / 127 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 66. Round 248 head 7152bb3f — w865 usageCoverage warning UI, twelfth Device B task router

Round 248 head 7152bb3f = 74470b1d ancestry + w865 Outcome Economics usageCoverage warning UI
(v3-client/v3-style + live evidence) and twelfth Device B commit 21047311 localModelTaskRouter
+ evidence 0b345e30/a17c5575. Pins:
- app.js unchanged — 14,737 lines / 911,795 bytes / `f2b73cd7e43353ec48d24a7f47debca6319a86bff4fe27dcdbed3c37ddd7dfcf`
- **v3-client -> 39,782 lines / 3,276,905 bytes / `197f5d4059ad390dc0c71437cebbe350ada44bb8838d401406500f648fe1a310`**
  (was 39602 / 3264255 / b620c627…)
- **v3-style.css -> 2,799 lines / 228,853 bytes / `106d491127962fa1e7d559eab5a6ea2968b9a9e117a9ba9816eac936f612db0d`**
  (was 2771 / 226928 / 0bfebe5e…)
- Help source 624,421 / 0258c2a9… and shell 199,742 / c6846d53… unchanged.

Refresh: v3-client line/bytes/sha across six Help/QA tests; H08 pinnedInputs.v3ClientSha256
→ 197f5d40… and CURRENT_V3_CLIENT 39782/3276905; added pinRefreshW678Round248 (W772/W237/
W239/W241/W242/W243/W246 blocks stay historical at old sha/bytes/lines; live equality
assertions rewired to the new block) in H08/triggers/QA-faultlab/QA-permission. H08 inventory
snapshot/counts unchanged; Help suite passes. App unchanged, so R05/ledger/build-observation/
graph/v146 needed no edit; extraction/routing group remains 32/32.

w865 style additions: UX audit block now has 10 @media rules (updated three tests: UX responsive
8→10, UX mobile polish 8→10, vanthor-visual-a11y 8→10); token audit RTL logical-margin/padding
mentions 68→69. No other geometry/height change needed. No product source edit.

Allowlist: entry guard exit 1 with **24** unallowed host-path findings in **12** new r248 evidence
files: `device-b-dev-r248-task-router/{base-transfer.txt,evidence.json,local-verify.txt×3}`;
`device-b-git-gate-2026-12-25-r248/{arm64/host-facts.json,bundle-verify.txt,fetch.stdout.txt,integration-result.json,refs-check.txt×4,x86_64/raw/base-transfer.txt,x86_64/raw/evidence.json,x86_64/raw/local-verify.txt×3}`;
and `outcome-usage-coverage-ui-r248/w678-pin-probe.txt×6`. Added reviewed exact-path
**BG-634..BG-645** (all historical-evidence). Guard now exit 0: 4,289 findings / 4,289
allowlisted / 0 unallowed / 645 entries / 0 unused/errors/expired. Policy tests bounded
BG-631..633 and added BG-634..645 block.

### Verification at 7152bb3f + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 426 tests · 420 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-248 changed tests (3 files) | 94 tests · 93 pass · 0 fail · 1 skip |
| all 12 modified/affected tests | 156 tests · 151 pass · 0 fail · 5 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 60 tests · 60 pass |
| legacy-brand guard | exit 0 · 4,289 findings all allowlisted · 645 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,471 tests / 4,342
pass / 1 fail / 128 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 67. Round 249 head 4b8ef9ad — w869 storage runtime enforcement, w868 audit, w870 qualification, w871 Device B CI r249

Round 249 head 4b8ef9ad = 395bc303 ancestry + w869 default-on storage runtime admission
enforcement (new storageRuntimeAdmission.js, model install route seams), w868 runtime-integration
audit (docs/evidence/script only), w870 local-model qualification (new scripts/tests/docs/evidence
only) and w871 Device B CI r249 (810/810 at 4ce0e86d). Pins:
- **app.js -> 14,737 lines (unchanged) / 916,402 bytes / `d064b2e7934cc95faafa6fbdd45d9de604144d3bb5a2afcc6a7cf25539be75b5`**
  (was 911795 / f2b73cd7…; lines unchanged)
- v3-client 39,782 / 3,276,905 / 197f5d40…; v3-style 2,799 / 228,853 / 106d4911…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53… unchanged.

Refresh: app bytes/sha across affected tests; line pins stay 14737 and tight gates 14738; no
v3/help pin change. Extraction/routing baselines unchanged 32/32. R05
w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round249`; ledger
`inputPinRefreshW678Round249`; build-observation appJsBytes 916402 / lines 14737 + test sha;
graph digest; v146 domHooks.appJs refreshed. No app-source semantic edit.

**Packaging privacy fix (required):** after the pin refresh the full suite's packaging tests
rejected `scripts/local/local-model-inventory-r249.mjs` ("personal home path appears" — four
`/Users/shall/...` literals in the new w870 qualification helper). Replaced those four literals
with `path.join(os.homedir(), ...)` expressions (same paths on this host; still passes the w870
9/9 tests, and both development/stable packaging tests now pass 6/6). No product behavior change.

Allowlist: entry guard exit 1 with **24** unallowed host-path findings in **11** new r249 files:
`device-b-distributed-ci-r249` 6 files; `runtime-integration-audit-r249/{README.md,raw/quick-facts.txt×5,raw/swarm-admission-wiring-tests.txt×2}`;
`w869-storage-runtime-enforcement/app-line-pin-sweep.txt×9`; plus `docs/implementation/workstreams/w868-runtime-integration-audit.md`
×1. Added reviewed exact-path **BG-646..BG-656**: BG-646 one narrow `migration` doc entry for
the stable Application Support backup dir names; BG-647..BG-656 ten `historical-evidence`
entries (23 findings). Guard now exit 0: 4,313 findings / 4,313 allowlisted / 0 unallowed / 656
entries / 0 unused/errors/expired. Policy tests bounded BG-634..645 and added BG-646..656 block.

### Verification at 4b8ef9ad + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 426 tests · 420 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-249 changed tests (8 files) | 75 tests · 74 pass · 0 fail · 1 skip |
| all 12 modified/affected tests | 173 tests · 173 pass |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 62 tests · 62 pass |
| legacy-brand guard | exit 0 · 4,313 findings all allowlisted · 656 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,493 tests / 4,364
pass / 1 fail / 128 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted. No residual failures. R01 regenerated once from this candidate. No push.

## 68. Round 250 head df76392a — w872 G3 local token/cost capture, w873 G1 local admission, w874 heartbeat identity recovery

Round 250 head df76392a = 94630db8 ancestry + w874 remote heartbeat recovery, w872 G3 local
token/cost capture (localUsage.js and outcomeEconomics idempotency), w873 G1 local-AI runtime
admission + goalPromptWorker seam. Pins:
- **app.js -> 14,782 lines / 919,915 bytes / `0ac35a704d4bdc525f87393b054014a6a09814bd29610bc9aaca7add22ffc72a`**
  (was 14737 / 916402 / d064b2e7…)
- **goalPromptWorker.js -> 709 lines / 43,917 bytes / `28d281909a29e58267b3367ce274ace22b440081cc9819816d64ef54b953bf5b`**
  (changed by w873; no test pinned its line/sha; all semantic/goal-worker tests pass)
- v3-client 39,782 / 3,276,905 / 197f5d40…; v3-style 2,799 / 228,853 / 106d4911…;
  Help source 624,421 / 0258c2a9…; shell 199,742 / c6846d53… unchanged.

Refresh: app line pins 14737→14782 and tight gates 14738→14783 across 40 modified test files;
app bytes/sha refreshed. Extraction cumulative deltas recomputed after +45 lines: w822 1550,
w817 1599, w815 1677, w801 1716; all route baselines/digests unchanged and extraction 32/32.
w683 doc line →14782. R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via
`reconciledByW678Round250`; ledger `inputPinRefreshW678Round250`; build-observation
appJsBytes 919915 / appJsLines 14782 + test sha; graph digest; v146 domHooks.appJs refreshed.
No v3/help pin change.

Allowlist: entry guard exit 1 with **7** unallowed host-path findings in 4 new
`remote-worker-identity-recovery-2026-12-26/` evidence files (hashes-after.txt×3,
hashes-before.txt×1, launchagent-before.txt×2, sustained-verification.json×1). Added reviewed
exact-path **BG-657..BG-660** (all historical-evidence). Guard now exit 0: 4,320 findings /
4,320 allowlisted / 0 unallowed / 660 entries / 0 unused/errors/expired. Policy tests bounded
BG-646..656 and added BG-657..660 block.

### Verification at df76392a + pins (targeted, keychain-free)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 426 tests · 420 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| round-250 changed tests (8 files) | 123 tests · 123 pass |
| all 42 modified/affected tests | 434 tests · 434 pass |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| UX | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| allowlist policy tests | 64 tests · 64 pass |
| legacy-brand guard | exit 0 · 4,320 findings all allowlisted · 660 entries |

Full local-runtime `node --test test/*.test.js` before final R01 refresh: 4,540 tests / 4,411
pass / 1 fail / 128 skip; the one failure was the expected stale R01 manifest, now regenerated.
That run again rewrote unrelated v64-app-bundle-updater evidence timestamps; reverted
uncommitted.

**Residual standalone audit:** `node scripts/audit/w868-runtime-integration-audit.mjs` at this
head reports **FAILED checks=69 pass=63 fail=6**: its W872-era tip guard expects only W872 files
since 70d31fb4 (now w873/w874 exist), 4 "unwired runtime" checks now see
localAIRuntimeAdmission.js references, and its goalPromptWorker line anchors (277/512/568/234)
moved with w873. This is a stale w868-audit script after w873, not a pin regression; left
unchanged as out of pin-refresh scope and reported for the lead. No test-suite failures remain.
R01 regenerated once from this candidate. No push.

## 69. Round 251 — Vanthor rebrand + Operations Center integration pins

Fresh worktree `.worktrees/worker-678-r251-pins`, branch `swarm/current-validation-pins-ux-r251`,
lead head `43b5aa44eba049fb375174f38befd2285023698d` (w874 heartbeat recovery, w875/w877
Operations Center, w876/W872/W873 app.js injection, W879 canonical `Vanthor.app` packaging,
W880–W885 rebrand edits/evidence/audit, README/identity copy fixes). Pins:
- **app.js -> 14,962 lines / 932,740 bytes / `7954a9b19ecf38b02f8c10433bc6c3ad7d496de6cd469cd1329497e31db6b7e2`**
- `localAIAppInjection.js` 823 lines / 39,941 bytes / `207e135a034a64ac021959fd9bc4515e3e60752a93726b960b3d459c471c03f2`
- **v3-client -> 40,767 lines / 3,343,773 bytes / `f336ee93a2444e6960ff8d3a6cb44b32ac612209f204412ae44113b75cbcfe3b`**
- **v3-style.css -> 2,874 lines / 237,231 bytes / `73c14644dc3343b52c333039095b333068abea76ecb6f64d01d7e22e76c0798f`**
- goalPromptWorker.js unchanged 709 / 43,917 / `28d28190…`; Help source 624,421 / `0258c2a9…`;
  shell 199,742 / `c6846d53…`.

Refresh: app line pins 14782→14962 and gates 14783→14963; bytes/sha across 54 modified tests.
v3-client lines/bytes/sha across Help/QA/H08 tests; H08 `pinnedInputs.v3ClientSha256` →
`f336ee93…` (39,782/3,276,905 → 40,767/3,343,773) with new `pinRefreshW678Round251` block
(round248 kept historical) in H08/triggers/QA-faultlab/QA-permission. Style-token counts:
UX @media 10→12 in three tests; token audit logical margin/padding mentions 69→76. Extraction
deltas after +180 app lines: w822 1370, w817 1419, w815 1497, w801 1536; all extraction/routing
32/32. w683 doc line →14962. Docs-identity test now checks canonical `Vanthor.app` /
`Vanthor Dev.app` names plus the migration-alias-only note (the docs intentionally no longer
present the retired filename as a stable token); rebrand-security audit reads the plist from
`packaging/macos/Vanthor.app/Contents/MacOS/Shall` instead of the moved template. No product
source edit; app/W876/W877 behavior/audits not altered.

R05 w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS reconciled via
`reconciledByW678Round251`; ledger `inputPinRefreshW678Round251`; build-observation
appJsBytes 932740/appJsLines 14962 + test sha; graph digest; v146 domHooks.appJs refreshed.

**Updater evidence refresh:** running the real `v64-app-bundle-updater` suite after W879 now
regenerates `reports/evidence/v64-app-bundle-updater-2026-12-22.json` against the canonical
`packaging/macos/Vanthor.app` template (17 changed lines: timestamps/template path/digests/payload
bytes). That refreshed output no longer contains any retired-brand hit, so **BG-150** was pruned
and the refreshed evidence is included; otherwise every full run makes BG-150 unused and the
allowlist policy tests fail mid-run. This is the only scope beyond the six requested prunes.

Allowlist at 43b5aa44 before edits: guard exit 2, 4,335 findings / 4,327 allowlisted / 8
unallowed in 5 files / 659 entries / 653 matched / 6 unused / 1 error (BG-431 recorded the
moved template launcher path). Reconcile: **BG-431 repointed** to
`packaging/macos/Vanthor.app/Contents/MacOS/Shall` (JSON-escaped final token; covers the launcher
line 49 finding). **BG-661..BG-664** added: BG-661 w876 brand-followups test and BG-662 w877
Ops Center UI test as `compatibility-fixture`; BG-663 w876 G1 injection workstream and BG-664
w877 live-run evidence as `historical-evidence`. Pruned **BG-207, BG-282, BG-376, BG-440,
BG-443, BG-457** (unused) plus **BG-150** (unused after updater evidence refresh) and
**BG-141** (unused after the post-candidate R01 evidence refresh dropped 3 manifest hits). Policy tests
updated: compatibility block 155→153 (minus BG-207/282), baseline 111→107 (minus BG-376/440/443/457),
original historical block 198→196 (minus BG-150 and BG-141), bounded round-250 filters and new
round-251 block test. Final guard exit 0 (after R01 refresh): **4,329 findings / 4,329
allowlisted / 0 unallowed / 656 entries / 656 matched / 0 unused / 0 errors / 0 expired**;
categories historical-evidence 398, migration 95, compatibility-fixture 162, guard-self-test 1. Policy tests 66/66. W878 inventory test
validates the committed historical snapshot at 7e4c4a4e and still passes unchanged; no audit
report was edited.

### Verification at 43b5aa44 + pins (targeted)

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 433 tests · 406 pass · **21 fail** · 6 skip (pre-existing, see residual) |
| Help + H08 + H03 | 170 tests · 161 pass · **1 fail** · 8 skip (pre-existing help-pwr assertion) |
| Round-251 new/rebrand/OpsCenter suite (12 files) | 93 tests · 93 pass |
| Rebrand security independent audit | 18 tests · 18 pass |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| Ledger | 17 tests · 17 pass |
| UI token/UX/visual a11y group | 116 tests · 109 pass · 0 fail · 7 skip |
| UX only | 96 tests · 91 pass · 0 fail · 5 skip |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| R03 | 34 tests · 34 pass |
| pwr/stop-control/p012/a1-06 group | 204 tests · 187 pass · 0 fail · 17 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| packaging/updater/native/app-bundle/game/relay relevant (local) | 189 tests · 182 pass · 0 fail · 7 skip |
| remote-relay suite | 29 tests · 29 pass |
| shall-inference + shall-product package suites | 2,717 tests · 2,717 pass |
| allowlist policy tests | 66 tests · 66 pass |
| legacy-brand guard | exit 0 · 4,329 findings all allowlisted · 656 entries, 0 unused/errors |

Focused pin work is clean. The full local-runtime suite still has **pre-existing failures at the
lead head** (reproduced on a clean temporary baseline worktree at 43b5aa44, not caused by pin
edits; the pin sweep fixed the stale line/sha assertions in this set):
- `v10-help-pwr-v145-independent.test.js` 1: exact source string for same-view reload now has
  the new `!result.opsClosed` guard (F3 behavior assertion).
- `v65-resource-wire.test.js` 1: app-installed balanced profile caps not reached in 4000ms;
  `v65-tool-restrictions.test.js` 1: `opsCenterReset is not defined`.
- `v7-p001-real-evidence.test.js` 4, `v7-p005-integration-fixes.test.js` 3, plus schedule/
  night-shift families are blocked by the new governed local-AI admission default
  (`model_qualification_unknown (model_digest_unknown)`) or time out waiting for workers:
  `v7-nightshift-execution` 10, `v7-schedule-retry-backoff` 2, `v7-schedules-defect-fixes` 6,
  `v7-schedules-executor-independent` 19, `v7-schedule-run-now` 1, `v7-schedule-run-now-approval` 1.
- These are outside pin/allowlist scope and untouched. Focused suites without those files are
  green. Full local-runtime Node summary before final R01 refresh: **4,609 tests / 4,430 pass /
  51 fail / 128 skip** (51 = 50 above + stale R01; R01 regenerated once after this candidate).
  Full run rewrites the refreshed v64 updater evidence timestamps; reconciled with `git checkout`.
  No push.

## 70. Round 251b — W887 G1 regression fixes + W886 Ops UI fixes v3-client pin refresh

Fresh worktree `.worktrees/worker-678-r251b-pins`, branch `swarm/current-validation-pins-ux-r251b`,
head `f5f211f873d06654241312df9db280d2028d1f98` (includes round 251 final 57f80f17).
Pins:
- app.js unchanged 14,962 / 932,740 / `7954a9b1…`; v3-style unchanged 2,874 / 237,231 / `73c14644…`;
  goalPromptWorker 709 / 43,917 / `28d28190…`; Help source 624,421 / `0258c2a9…`; shell unchanged.
- **v3-client -> 40,788 lines / 3,345,176 bytes / `9d95591fe8abcbf596a059f33bfd924b18361e7d9ff515356ff545e1884e7c96`**
  (was 40,767 / 3,343,773 / `f336ee93…`; W886 Ops Center chrome restore + `opsCenterReset` guard;
  W887 only adds tests/fixtures, no production change).

Refresh: v3-client lines/bytes/sha across eight test files (H08 validation, Help triggers,
help-pwr-v145 AUDIT-01/AUDIT-09, QA-faultlab/QA-permission, v7-help-pwr-v144, w873 worker and
runtime admission tests). H08 `pinnedInputs.v3ClientSha256` → `9d95591f…` and new
`pinRefreshW678Round251b` block (round251 kept historical) in H08/triggers/QA-faultlab/
QA-permission. app unchanged, so app line/bytes pins, R05 (108/105/3), ledger (17/17),
build-observation, graph, v146 and H08 inventory counts required no evidence edits and pass.
Guard unchanged: exit 0, 4,329 findings / 4,329 allowlisted / 0 unallowed / 656 entries /
656 matched / 0 unused/errors, categories historical 398 / migration 95 / compatibility 162 /
guard-self-test 1; no allowlist edit.

**Test-only slice repair (needed for full green):** W886's new inline guard
`if (typeof opsCenterReset === 'function') opsCenterReset();` inside `resetWorkspaceMemory`
made `v64-switch-live-e2e.test.js` find the `'function '` string literal as the next function
boundary, truncating the reset slice before `state.messages = []`. Changed the boundary to the
next top-level `\nfunction ` declaration; product code untouched; `v64-switch-live-e2e` now
2 tests / 1 pass / 1 skip.

### Verification at f5f211f8 + pins

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 433 tests · 427 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| Ledger | 17 tests · 17 pass |
| build-observation / graph / help-pwr-v145 | 33 tests · 33 pass |
| `v64-switch-live-e2e` | 2 tests · 1 pass · 1 skip |
| `v65-playwright-live` alone | 4 tests · 4 pass |
| legacy-brand guard | exit 0 · 4,329 findings all allowlisted · 656 entries, 0 unused/errors |

Full local-runtime pre-commit run: 4,615 tests / 4,484 pass / 3 fail / 128 skip. The three were
(a) the expected stale R01 evidence test, (b) the pre-existing test-slice bug above (fixed),
and (c) `v65-playwright-live` timing out at 30,000 ms under full-suite load (passes 4/4 alone
in 1.3 s). Final run after R01 refresh recorded in the handoff; R01 regenerated once from this
commit. No product source edit; no push.

## 71. Round 251c — W888 deploy migration PID fix R01 refresh

Fresh worktree `.worktrees/worker-678-r251c-pins`, branch `swarm/current-validation-pins-ux-r251c`.
The pre-created branch pointed at stale `746928e1`; since it was clean and that tip is an ancestor
of the assigned head, fast-forwarded it to **d87456af77a9be160755f729219c49c6b5ec0b50**
(contains 16f5e114 + W888 af12ac0e). No source edits from this worker.

W888 changed only deployment/install scripts and their tests (`scripts/deploy-macos-dev.sh`
806 / 43,171 / `91d6bfc8…`; `scripts/local/deploy-macos-dev-helpers.mjs` 1,109 / 48,969 /
`50a89d36…`; `scripts/install-macos-app.sh` 327 / 15,074 / `e8ee2576…`; new
`vanthor-run-pid-migration.test.js`; modified `vanthor-about-deploy.test.js` and
`v63-installer.test.js`). Pins unchanged: app.js 14,962 / 932,740 / `7954a9b1…`; v3-client
40,788 / 3,345,176 / `9d95591f…`; v3-style 2,874 / 237,231 / `73c14644…`; goalPromptWorker
709 / 43,917 / `28d28190…`; Help 624,421 / `0258c2a9…`; shell 199,742 / `c6846d53…`.

Validation: affected W888 tests 40/40 pass (PID migration, about-deploy, v63 installer). Full
local-runtime at head before R01 refresh: 4,628 tests / 4,499 pass / 1 fail / 128 skip; the only
failure was the expected stale R01 manifest. No app/R05/HISTORICAL/test pin changes needed.
Guard unchanged exit0: 4,329 findings / 4,329 allowlisted / 0 unallowed / 656 entries / 656
matched / 0 unused/errors/expired. R01 regenerated once from this documentation commit and
committed reports-only; full run's timestamp-only rewrite of refreshed v64 updater evidence was
reverted. No product source edit; no push.

## 72. Round 252 — W889 G2 qualification pipeline, W891 Ops Approvals Center, W892 overview API

Fresh worktree `.worktrees/worker-678-r252-pins`, branch `swarm/current-validation-pins-ux-r252`,
head `af45d3b9aea761f670e0fe5cb0c1b1cd4512b6a4`. Pins:
- **app.js -> 14,979 lines / 935,036 bytes / `799f02fb6a8b0bf8d98cdf81a1c6d42f73fca6ed16005588a42019d31f96a166`**
- **v3-client -> 41,427 lines / 3,389,624 bytes / `0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3`**
- **v3-style.css -> 2,930 lines / 242,493 bytes / `4f7c7f01922c3e3f88a1871a2d7a59473b2d4aae5f7ee70ec8d7a74e02493033`**
- new `localAIQualificationStore.js` 1,491 lines / 76,026 bytes / `facd190775b4e34dea62b3151238b889d887b87bdaa8ce18b5afca48a7d05b34`;
  new `operationsCenterOverview.js` 803 lines / 36,147 bytes / `e74c44996c525d7cd0e96232869fb19c59fe251e2f22370a2eb718f7ab808234`;
  goalPromptWorker unchanged 709 / 43,917 / `28d28190…`; Help 624,421 / `0258c2a9…`; shell unchanged.

Refresh: app line pins 14962→14979/gates 14963→14980 and bytes/sha across tests; v3-client
40,788→41,427 lines, 3,345,176→3,389,624 bytes, sha `9d95591f…`→`0e9e6d2c…` across 8 tests;
H08 `pinnedInputs.v3ClientSha256`→`0e9e6d2c…` with new `pinRefreshW678Round252` block in
H08/triggers/QA-faultlab/QA-permission (round251b kept historical). W891 already updated the
UX/token counts in two tests; the remaining visual-a11y @media pin 12→14 was refreshed (token
logical mentions 79 unchanged from W891). Extraction cumulative deltas after +17 lines: w822
1353, w817 1402, w815 1480, w801 1519; extraction/routing 32/32. w683 doc→14979. R05
w417/w434/w436/w480/w560/w570/w573 + HISTORICAL_PINS via `reconciledByW678Round252`; ledger
`inputPinRefreshW678Round252` and validation supersession; build-observation appJsBytes 935036 /
appJsLines 14979 + test sha; graph digest; v146 domHooks.appJs refreshed. R01 regenerated after
this candidate includes the new W889/W892 source files in its source entries.

Allowlist before: guard exit 1, 4,332 findings / 4,330 allowlisted / **2 unallowed** in 2 files
(`apps/local-runtime/test/w891-ops-approvals-center.test.js:230`, `reports/evidence/w891-ops-approvals-center/live-run.txt:3`)
/ 656 entries / 656 matched / 0 unused / 0 errors. Added reviewed exact-path **BG-665**
(w891 Ops Approvals Center VM test `compatibility-fixture`) and **BG-666** (w891 live-run
`historical-evidence`). Policy tests bounded round251, added round252 block, updated totals
(compatibility-fixture 162→163, all matched 658). Final guard exit 0: **4,332 findings / 4,332
allowlisted / 0 unallowed / 658 entries / 658 matched / 0 unused / 0 errors / 0 expired**;
categories historical-evidence 399, migration 95, compatibility-fixture 163, guard-self-test 1.

### Verification at af45d3b9 + pins

| Check | Result |
|---|---:|
| Broad `*validation*.test.js` | 638 tests · 615 pass · 0 fail · 23 skip |
| `*independent*` + `*audit*` | 433 tests · 427 pass · 0 fail · 6 skip |
| Help + H08 + H03 | 170 tests · 162 pass · 0 fail · 8 skip |
| token + UX + visual-a11y group | 110 tests · 103 pass · 0 fail · 7 skip |
| R05 | 108 tests · 105 pass · 0 fail · 3 skip |
| ledger | 17 tests · 17 pass |
| R02 | 216 tests · 201 pass · 0 fail · 15 skip |
| extraction / routing baseline / strict gate | 32 tests · 32 pass |
| new W889/W890/W891/W892 suite | 35 tests · 35 pass |
| allowlist policy tests | 68 tests · 68 pass |
| legacy-brand guard | exit 0 · 4,332 findings all allowlisted · 658 entries, 0 unused/errors |

Full local-runtime before final R01 refresh: **4,665 tests / 4,536 pass / 1 fail / 128 skip**;
the only failure was the expected stale R01 manifest. After R01 regeneration the final run is
recorded in the handoff (expected 4,665 tests / 4,537 pass / 0 fail / 128 skip). Full run again
rewrote refreshed v64 updater evidence timestamps; reverted. No product source edit; no push.
