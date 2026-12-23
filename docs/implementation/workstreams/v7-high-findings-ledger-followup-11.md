# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 6292561c (SW-618 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency/validation tests only. No product source edits.**
> **Task:** SW-618 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-11`
> **Base / merged main:** `6292561cdb15aa002b9d3acffc6075aa42cc8941` (`6292561c`)
> **Previous ledger snapshot:** `3aa3f4028d135e5749968e0a8c08d04ffd51a4ae` (`3aa3f402`; follow-up 10 source base; 70 rows; 66/4/0)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-618 / P0-12 · **As of:** 2026-12-23T18:40:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test, the 3aa3f402 follow-up 10 snapshot (merged at `ba57c91b`), the post-delivery-review wave w599–w617, the audit evidence/MD, git history of 6292561c.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json`, the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` and the independent validation-test pins
(plus its audit evidence JSON/MD) from `3aa3f402` to `6292561c`. Every row was re-evaluated against
the merged evidence since 3aa3f402.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 23 | 2 | 0 | 0 | 0 | 25 |
| Medium | 41 | 2 | 0 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **66** | **4** | **0** | **0** | **0** | **70** |

**No matrix flip at 6292561c** — the row-for-row counts are unchanged from the 3aa3f402 snapshot
(High 23/2/0, Medium 41/2/0, Low 2/0/0). **Still PARTIAL:** `W378-G1` and `W378-G2` (High),
`W378-G4` and `SW-357-F2` (Medium). No production key/artifact/producer exists; SW-357 still wires
only `evidenceGate`; no evidence supports a flip. **No row added or removed.**

## 2. What the post-3aa3f402 wave (w599–w617) changed

| Area | Fix / evidence (merged) | Independent verification / limits |
|---|---|---|
| R05 current-validation pins (W573-F1 Medium, W573-F2 Low) | **w601** `2b390565` → `115717d2`: 48 fingerprints recompute (25 changed / 23 unchanged), w417 8/8, w434 13/13, w436 6/6, w480 9/9, 116/116 targeted; W573-F1 fixed, W573-F2 amended. **w617** `08d74713` → `6292561c`: 48 fingerprints (15 changed / 33 unchanged), 195 tests 194 pass / 1 opt-in skip; app.js 16284 / 1,003,465 B / `4aa56885…`; v3-client 33,562 / 2,755,499 B / `42308fa9…`. | No fact, mapping, count, plan/report digest or verdict changed; w570 strict report still evidence-level PASS 9/9 · 31/31 · 31/31 negative controls; historical w417/w436 reports byte-unchanged and still fail. No live qualification. |
| W572-O1 / W572-O2 Low | **w608** `78bc9fd6` → `67c77d9c`: abandon fenced by `expectedAttempt` + `expectedWorkerId`; durable Goal-gate `dispatch_blocked` with idempotent receipt; 4 tests (40/40 targeted, 81 tests 80 pass / 1 skip). | Fix-commit tests only; no separate independent post-fix audit. |
| W598-F1 Medium / W598-F2 Low | **w604** `46664c53` → `fa85734e`: revoked fully terminal (all capabilities false; honest `accountTerminal`/`lifecycleState` 403 + `/auth/status`; localized signed-out terminal landing; no dead Delete; direct delete from non-terminal retained); Arabic/RTL account-security + Steer. | **w613** `aefbd764` → `43174f96`: independent validation **8/8** (4 real HTTP/temp-SQLite + 4 headless Chromium), pre-fix f7863895 fails 7/8; new W613-F1/F2/F3 Low. |
| W613-F1/F2/F3 Low | **w614** `7c34e210` → `6b9ae133`: `/api/v1/auth/me` terminal cookie keeps cookie + returns `accountTerminal`/`lifecycleState`; terminal landing settle; Arabic terminal Help label; terminal heading focus + `role=alert` live region; 4 tests. | w613 validation re-run 8/8; 261 help tests 248 pass / 0 fail / 13 skip; no separate independent post-fix audit. |
| Help v1.4.3 (W607-F01..F07 fixed) | **w611** `fd3fcd37` → `65012952` + **w614** `7c34e210` → `6b9ae133`: source **544,947 B / `aab487ec…`**, semantic `5c014b49…`; **29 articles / 18 critical / 150+150 sections / 58 examples / 62 interactive entries / 72 errorCodes**; rich live wording, `steer/*` codes, remote pairing limits, isolated restore, EN+AR account-security article + 7 helpIds; live embeds synced (62 contextual / 114 extra), 17 account-security hook specs (11 triggers). | **w607** `ec1ee3a9` → `fc419ba8` independent v1.4.2 content/a11y audit: **13 Chromium PASS**, **7 findings (1 high W607-F01, 4 medium F02–F05, 2 low F06–F07)** — all fixed by w611 (+ w614 live sync); **reviewed:false, 18 critical / 0 independent, benchmark 262 unreviewed; no independent re-audit or human acceptance of v1.4.3; Help RED**. H08 at 6292561c: **995 controls / 957 hooked / 38 missing / 96.18% RED**, **128 `?` triggers**, **324 expanded specs / 95 triggers / 140 helpIds**, 443 DOM hooks, 78 surfaces. |
| Workspace-tree pointer DnD + Arabic/RTL | **w610** `9b402ba0` → `3d6c355d`: pointer DnD (projects/repos/folders/chats), hover-expand preview, logical indicators, optimistic move + exact 409 rollback/focus/live region, cross-scope impact keep, pin reorder/unpin, Arabic/RTL 1440+390; 9 tests + 9 screenshots; no server route/model change. **w616** `96cd5932` → `0c113267` fixes W615-F1/F2/F3. | **w615** `298e592a` → `ea4ea684` independent PASS with **W615-F1 Medium** ordering tie-break, **W615-F2 Medium** repo reparent ownership split, **W615-F3 Low** stale-menu focus; w616 fixes verified by w615 live **7/7**, 3 new tests, 58 tree tests 50 pass / 0 fail / 8 opt-in skip; no separate independent post-fix audit. |
| Migration-0069 release-provenance identity | **w602** `4a6a96f2` → `54944d9d`: head vs head, count vs count; `databaseMigrationVersion` = canonical head `0069_v10_account_security`, `databaseMigrationCount` = 68 applied; new `database_migration_count_inconsistent`; 180/180 focused tests. | Fixture-only; not a W378 flip. |
| PWR pure synthetic model | **w606** `d5fcf16d` → `612a83fe`: pure `packages/shall-product/src/powerRecovery.js` (2,018 lines) + 37 tests — injected-fact readiness, honest states/WoL truth, capability gates/step-up/drain/replay, thresholds/watchdog/transfer/relay/matrix. | **PWR-01/03/05/06/09 progress only; NOT wired; synthetic only; not a matrix row.** |
| CP-341 / R01 / final pins | **w603** `2a9f9a2a` → `658f9ad2` CP-341 docs at `115717d2`; **f7863895** R01 real-source manifest refresh on the CP-341 tree `658f9ad2` — **1,861 files / 60,666,917 B / digest `sha256:8f43258d…`**, 6/6; gate valid:false / blocked / releaseReady:false / 8 block codes; all six flags false. | Manifest predates the w604–w617 source merges (stale again). No full suite rerun (CP-339 `6e40b048`: 4873 / 4795 / 1 / 77 is the last; Keychain stop); w617 195 tests 194 pass / 1 opt-in skip. |

## 3. Gates retained (verified at 6292561c)

- **R05 strict faultLab: PASS — evidence-level only.** w570 9/9 · 31/31 criteria · 31/31 negative
  controls detected · 0 blockers; independent w573 9 tests PASS. **W573-F1 fixed by w601** and
  **W573-F2 amended by w601**; w617 re-pins. Historical w417 (1/9 · 8/31 · 23 missing · 46 blockers)
  and w436 (3/9 · 11/31 · 20 missing · 40 blockers) remain fail. `faultLab` still pure/unwired; no
  live qualification; no R05 qualification.
- **R02/C4: genuine model pass 0 blockers — NOT qualified.** Legacy/account-free fixture still
  blocked exactly 2 `account_manifest_missing`; wired + hardened 19 tables + independent
  w581/w598; **W598-F1/F2 fixed by w604 and independently validated by w613 (8/8 incl. 4 Chromium);
  W613-F1/F2/F3 fixed by w614**; W581-F2 unkeyed SHA-256 seals, W581-F3 column-name-only credential
  scan, W581-F4 other metadata rows remain open; no independent acceptance; no production release.
- **Help: RED.** `reviewed:false`, 18 critical / 0 independent, v1.4.3 29/18/150+150/58; H08
  995/957/38 96.18% RED / 128 triggers / 324 specs / 140 helpIds; w607 findings fixed w611+w614;
  **no independent re-audit or human acceptance of v1.4.3**.
- **0 real qualification days**; all windows fixture arithmetic; optional flags default OFF; **no GO**.
- **W378-G2 PARTIAL** — no production key/codesign/notarization/Authenticode/cert chain/TSA.
  **W378-G4 PARTIAL** — no producer, unsigned, no beta artifact; **W378-G1 PARTIAL**; **W378-G3
  FIXED_VERIFIED**; **SW-357-F2 PARTIAL** (only evidenceGate wired; verificationDossier,
  ownerReadinessReport, permissionRehearsal, faultLab unwired).
- **Full suite not rerun at 6292561c** (CP-339 4873/4795/1/77 at `6e40b048`; explicit Keychain stop;
  targeted keychain-free only). R01 manifest f7863895 at 658f9ad2 is stale after w604–w617.

## 4. Scope files (only these seven)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Header/metadata to `6292561c`; no-flip headline; §5.11 wave; §7.1 gates (Help v1.4.3, W598/W572/W573 closed, DnD, CP-341); §7.2 new low findings; §8/§9/§10 refreshed; R02/W378 limitation text corrected. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | base/previous/branch/asOf/refreshTaskId (SW-618); activeWorkstreams `[]`; scopeNote; 14 row limitations updated (base label + closed W598-F1/F2). Matrix unchanged 66/4/0. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins to `6292561c`; 0 active lanes; Help v1.4.3/H08 995 pins; new low rows; 7 tests. |
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | Independent validation pins to the `6292561c` snapshot; 11 inputs re-pinned (6 changed / 5 unchanged); cumulative delta history; negative controls; 10 tests. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | `inputs` re-pinned (6 changed), `inputPinRefreshW618` block, `snapshotAudit` 179 JSON tokens / 363 MD commit tokens / 346 commits / 1,261 path refs / 291 paths / 100 verification test files / 9 caveated rows / 17 digest prefixes, `newFilesSha256`. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | New §19 SW-618 pin-refresh record. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-11.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint or other workstream
doc/evidence/test was edited. No merge, rebase or push.

## 5. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js
# 10 tests · 10 pass · 0 fail · 0 skipped · exit 0

node scripts/secret-scan.mjs
git diff --check
```

Result at final staged tree: ledger consistency **7 tests · 7 pass · 0 fail**; independent validation
**10 tests · 10 pass · 0 fail** (17/17 combined); secret scan **passed — 2251 tracked text files · 0
findings (current tree only)**; `git diff --check` clean. The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every
evidence path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a
fix commit + fix doc + verification doc/test, OPEN rows carry no fix commit, the matrix
recomputation matches JSON and Markdown, the register matches the JSON in order, named partial rows
and caveats are pinned, wave facts are pinned and the derivation does not use the clock.

## 6. Limits

- Docs/evidence verification only: no independent audit, full product suite or Chromium run was
  re-run by this refresh beyond the focused static ledger tests (7 + 10) and the secret scan. It
  trusts the merged handoffs/tests and records where only fix-commit tests or independent
  validations exist.
- **R02/C4 is NOT qualified/accepted**; W598-F1/F2 and W613 lows fixed, W581-F2/F3/F4 still open;
  legacy blocked 2; no production release.
- **R05 strict pass is evidence-level only**; W573-F1/F2 closed by w601, w617 pins current;
  `faultLab` pure/unwired; no live qualification.
- **Help RED**; v1.4.3 fixes w607 findings but has no independent re-audit or human acceptance.
- **No full-suite rerun at 6292561c**; CP-339 baseline predates the wave; R01 manifest is stale
  after w604–w617; explicit Keychain stop; only targeted keychain-free runs.
- **No independent post-fix audit** for w604/w608/w611/w614/w616 fixes (w613 independently validated
  the w604 behaviour; w615 re-ran the fixed DnD paths in live Chromium).
- No merge, rebase or push was performed; the lead is the integrator.
