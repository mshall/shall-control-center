# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 3aa3f402 (SW-600 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency/validation tests only. No product source edits.**
> **Task:** SW-600 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-10`
> **Base / merged main:** `3aa3f4028d135e5749968e0a8c08d04ffd51a4ae` (`3aa3f402`)
> **Previous ledger snapshot:** `939638b0fd8acd73cee3c23c3766d7a2cbe3a6e8` (`939638b0`; follow-up 9 source base; 70 rows; 56/12/2)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-600 / P0-12 · **As of:** 2026-12-23T17:05:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test, the 939638b0 previous snapshot, the merged delivery-review wave w560–w601 (CP-340 w567), the audit evidence/MD, git history of 3aa3f402.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json`, the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` and the independent validation-test pins
(plus its audit evidence JSON/MD) from `939638b0` to `3aa3f402`. Every row was re-evaluated against
the merged evidence since 939638b0.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 23 | 2 | 0 | 0 | 0 | 25 |
| Medium | 41 | 2 | 0 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **66** | **4** | **0** | **0** | **0** | **70** |

**11 matrix flips at 3aa3f402 (70 rows kept row-for-row, none added or removed):**

| ID | Before → after | Evidence |
|---|---|---|
| `W350-R02-RESIDUAL` | OPEN → **FIXED_VERIFIED** | merged R02 model + hardening + wiring + independent w581/w598; limits kept explicit (NOT R02/C4 qualified) |
| `V10-R02-F01`, `F02`, `F03`, `F04`, `F06`, `F08` | PARTIAL → **FIXED_VERIFIED** | six w350 Highs: genuine account ledger (w562), hardening (w574+w582), owner restore API/UI (w575), owner account API/UI (w585/w592), independent w581 (6 tests/95 matrix) and w598 (10/10 incl. 4 Chromium) |
| `V10-R02-F07`, `F09`, `F10` | PARTIAL → **FIXED_VERIFIED** | three w350 Mediums resolved by the same wired/hardened isolated restore path |
| `SW-357-F2` | OPEN → **PARTIAL** | w564 wires ONE core (`evidenceGate` via `lifecycleEvidenceAdapter`) + owner-only qualification evidence route/UI; four pure cores remain unwired |

**Stays PARTIAL High (2):** `W378-G1` (route+UI wired, installed/tested/testReceipt/signing facts absent;
w549/w554 build observation is server-owned, unsigned, no producer) and `W378-G2` (w484 owner route
gate + w565 CLI/direct engine parity; independent w571 8/8 PASS; still no production key/codesign).
**Stays PARTIAL Medium (2):** `W378-G4` (no producer, no beta artifact, route Unknown/never Verified)
and `SW-357-F2` (four pure cores unwired). **No OPEN row remains in the matrix.**

## 2. What the delivery-review wave changed

**R02 / C4 (w562, w574+outbox follow-up+w582, w575, w585, w592; independent w581/w598):**

- **w562 `946850c8` (merged `96b55eb7`)** — migration `0069_v10_account_security` (3 tables, append-only
  audit/revocation, epoch/revision triggers), explicit consent/revocation transitions (grant, withdraw,
  revoke, delete), sealed `shall.isolated-full-restore.account-manifest.v2` with `product-db/present`
  provenance and authoritative DB re-derivation. A clean post-0069 restore makes `restoreDrill`
  **pass with 0 blockers**; a legacy/account-free fixture stays **blocked with exactly 2
  `account_manifest_missing`** (no inference/zero-fill). 5 tests.
- **w574 `630cce85` (merged `fd02da16`) + outbox follow-up `5af0ab85` (merged `fc7e0b30`) + w582
  `eec147a1` (merged `b0644ca5`)** — real target hardening: 19 tables, 12 sealed durable-job
  collections, blocking controls (emergency stops preserved fail-closed), credential scrub, active
  grant revocation, outbox neutralization; second-generation restore idempotent.
- **w575 `6bf7b37b` (merged `5e25571a`)** — owner-only GET `/api/v1/v7/restore/readiness`, POST
  `preview`, POST `apply` (explicit confirm + single-use body-bound digest) + Settings V7 Data &
  Memory UI; no auto-run, target outside live data, restored runtime never started. 8 API + 4 UI tests.
- **w585 `9e4d9cc0` (merged `c416f364`) + w592 `017ad73a` (merged `560d50dc`)** — owner account-security
  API/UI: GET status + explicit grant/withdraw/revoke/delete with literal confirm, expectedRevision,
  recent-auth, commandId idempotency; W590-F1 Steer focus fix. 8 tests; 22 targeted + 3 Chromium.
- **w581 `bba42305` (merged `738310e1`, reconciled `a90322cd`)** — independent validation 6 tests /
  95-test matrix PASS: real temp `createApp`, loopback IdP, own fixtures; genuine ledger pass 0
  blockers, 19-table hardening, 12 collections, outbox non-dispatchable, legacy blocked 2, account
  gates 7/7 fail-closed, 20 rows intentional loss / 0 unintended.
- **w598 `e385d425` (merged `6318fa79`)** — independent account API/UI validation 10/10 incl. 4
  headless-Chromium PASS (auth matrix, explicit transitions, stale 409, commandId replay after restart,
  recent-auth, terminal monotonicity, W590-F1 pre-fix-sensitive).
- **Open limits:** W581-F2 unkeyed SHA-256 seals; W581-F3 column-name-only credential scan (a
  token-shaped JSON value survived); W581-F4 other metadata rows copied (`preview_sessions.status='active'`);
  **W598-F1 Medium** terminal-session gate makes revoked→deleted unreachable and post-revoke UI shows
  a misleading Owner-only state; **W598-F2 Low** English-only/RTL; legacy account-free archive stays
  blocked 2. **R02/C4 is NOT qualified, NOT independently accepted, no production release. No GO.**

**Other wave outcomes (all recorded in the ledger §5.10/§7.1/§7.2):**

| Area | Fix / evidence (merged) | Independent verification / limits |
|---|---|---|
| R05 strict unified report | w570 `7f064c38`→`58f1f4f1`: **9/9 scenarios, 31/31 criteria, 31/31 negative controls detected, 0 blockers**, pass; 8 tests | w573 `5d2988f4`→`a5c563dd`: 9 tests PASS, plan `sha256:488b5374…`, report `sha256:f765243e…`; **W573-F1 Medium** stale provenance pins after w568 (w417 7/8, w434 12/13; v7Runtime 98011→99017) — **w601 active**; **W573-F2 Low** stale limit text; `faultLab` pure/unwired; evidence-level only |
| Watchdog recovery | w560 `0d2d07a2` (durable checkpoint/fence/receipts, 5 tests) + w568 `f40241ab`→`3de37c89` (runtime + worker wiring, 5 tests) | w572 `2d43dddd`→`9eaffc95`: 14 tests PASS, 12/12 claims; **W572-O1/O2 Low OPEN** |
| Queue/HTTP/Steer | w577 `9334bf9e`→`d5aaa64e` (6 tests; **W577-F1** send-now Stop fix) + w583 `a2724880`→`bab8b14c` (owner-only Steer route + queue UI; 3 HTTP + 17 UI + Chromium) | w590 `5868463e`→`3de4bf41`: 5/5 PASS (4 HTTP + 1 Chromium), pre-fix 0/5; **W590-F1 fixed w592 + verified w598**; **W590-F2 fixed w588** |
| Backup/stop | w561 `01f86637`→`55001ff5`: 5 tests; **W561-F1** losses reported; **W561-F2** idempotent backup create | G-W561-1/2 addressed by w577/w583; **G-W561-3 Low OPEN** |
| Workspace tree | w578 `440f7939`→`8ea58e88` (21 new + 22 related), w580 `03d8a065`→`3073b943` (5 API + 5 UI + live), w595 `053f777b`→`e834ced5` (3 tests + 96 related) | w591 `ae29d54e`→`84d5079f`: 4/4 incl. live Chromium/touch; 31/31 existing; **W591-G1 fixed by w595** (archived destination server gate) |
| Rich responses | w579 `69fe7e41`→`109c804b` (77 tests), w586 `4a4fe62c`→`899e6e8a` (live wiring; 7 static + 77 renderer; 60 Chromium screenshots), w596 `36c20098`→`3aa3f402` (**W594-F2** instant scroll fix) | w594 `3bf68b10`→`941e30e5`: 6/6 PASS, 16-shot matrix; **W594-F1 Info**; **W594-F2 fixed w596** |
| Help v1.4.2 | w588 `4f7d74c3`→`14aaf629`: 510770 B / `b47bf338…`, semantic `9b41938a…`; **28 articles / 18 critical / 141+141 sections / 56 examples / 55 interactive entries**; w596 adds +43 specs/+21 triggers → **975 controls / 937 hooked / 38 missing / 96.10% RED, 119 `?` triggers, 307 specs / 133 helpIds** | **RED**: `reviewed:false`, 18 critical / **0/18 independent**, benchmark 262 unreviewed; **17 stale help pins in 7 files → w599 active**; H08 validation evidence still historical 935/898/37 |
| Context Quality | w566 `0cc58567`→`4d1680e7` journey 1 test/14 steps; w569 `1906f536`→`18934d82`: **SW-566-F1 fixed** (persisted current requirements observed, contentHash only), 6 tests | **SW-566-F2/F3 Low OPEN** |
| CLI update parity | w565 `e88cc8ea`→`0065c24e`: 8 new + 147 targeted; owner routes + CLI/direct engine gate | w571 `ab0dfbb4`→`7bf4938e`: 8/8 tests PASS, 0 new findings; **W378-G2 stays PARTIAL** (no production key/codesign/cert chain/TSA; releaseProvenance not consulted; inline signing rejected) |
| CP-340 / lanes | w567 CP-340 docs `bc923b86` at 939638b0 (docs only) | active at assignment, NOT merged at 3aa3f402: **w599**, **w601** — no status/count claim |

## 3. Gates retained (verified at 3aa3f402)

- **R05 strict faultLab: PASS — evidence-level only.** w570 9/9 · 31/31 criteria · 31/31 negative
  controls detected · 0 blockers; independent w573 9 tests PASS. Historical w417 (1/9 · 8/31 · 23
  missing · 46 blockers) and w436 (3/9 · 11/31 · 20 missing · 40 blockers) remain fail. Open
  W573-F1 Medium (stale pins; w601 active) + W573-F2 Low; `faultLab` still pure/unwired; not live
  qualification; no R05 qualification.
- **R02/C4: genuine model pass 0 blockers — NOT qualified.** legacy/account-free blocked exactly 2
  `account_manifest_missing`; wired + hardened 19 tables + independent w581/w598; W581-F2/F3/F4,
  W598-F1 Medium, W598-F2 Low open; no independent acceptance; no production release.
- **Help: RED.** `reviewed:false`, 18 critical / 0 independent, v1.4.2 28/18/141+141/56; H08
  975/937/38 96.10% RED/119 triggers; 17 stale help pins (w599 active).
- **0 real qualification days**; all windows fixture arithmetic.
- **W378-G2 PARTIAL** — CLI parity closed by w565 + w571 but no production key/codesign.
  **W378-G4 PARTIAL** — no producer, unsigned, no beta artifact; **W378-G1 PARTIAL**; **W378-G3
  FIXED_VERIFIED**.
- **CP-339** at `6e40b048`: 4873 tests · 4795 pass · 1 fail · 77 skipped (only stale R01) — no
  full-suite rerun at 3aa3f402 (explicit Keychain stop; targeted keychain-free only). R01 manifest
  `ac8a380f` predates the wave. No GO; flags default OFF.

## 4. Scope files (only these seven)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Header/metadata to `3aa3f402`; headline/matrix 66/4/0; 11 flips; register; new §5.10; §7.1/§7.2 gates and lows; limits/delta. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | base/previous/branch/asOf/refreshTaskId/activeWorkstreams; 10 R02 rows + SW-357-F2 + W378-G2 + SW-396-F1 updated; matrix. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins to `3aa3f402`; 7 tests. |
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | Independent validation pins to the `3aa3f402` snapshot; 10 tests. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | Re-pinned 3 of 11 `inputs` (ledger MD/JSON/consistency test), `inputPinRefreshW600` block, `newFilesSha256`. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | New §18 SW-600 pin-refresh record. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-10.md` | This record. |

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

Result at final staged tree: ledger consistency **7 tests · 7 pass · 0 fail**; independent validation **10 tests · 10 pass · 0 fail**; secret scan **passed — 2217 tracked text files · 0 findings (current tree only)**; `git diff --check` clean. The focused ledger test validates exact
schema/task/branch/as-of/base, unique rows, every evidence path exists, every cited commit is an
ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix commit + fix doc + verification doc/test,
OPEN rows carry no fix commit, the matrix recomputation matches JSON and Markdown, the register
matches the JSON in order, named partial rows and caveats are pinned, wave facts are pinned and
the derivation does not use the clock.

## 6. Limits

- Docs/evidence verification only: no independent audit, full product suite or Chromium run was
  re-run by this refresh beyond the focused static ledger tests (7 + 10) and the secret scan. It
  trusts the merged handoffs/tests and records where only fix-commit tests or independent
  validations exist.
- **R02/C4 is NOT qualified/accepted** despite 10 FIXED_VERIFIED row flips: legacy fixture still
  blocked 2; W581-F2/F3/F4 limits; W598-F1 Medium + W598-F2 Low open; no production release.
- **R05 strict pass is evidence-level only**; W573-F1/F2 open (w601 active); `faultLab` pure/unwired;
  no live qualification.
- **Help RED** with 17 stale help pins (w599 active); no content review.
- **No full-suite rerun at 3aa3f402**; CP-339 baseline predates the wave; R01 manifest predates it;
  explicit Keychain stop; only targeted keychain-free runs.
- **Active lanes w599/w601** are unmerged at `3aa3f402` and contribute no status or count.
- No merge, rebase or push was performed; the lead is the integrator.
