# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 9bc5ccd1 (SW-536 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-536 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-7`
> **Base / merged main:** `9bc5ccd15f08bf4914b02f66f7f16538d70e4322` (`9bc5ccd1`)
> **Previous ledger snapshot:** `87cc1ced895b792799eea1c44ce62c2898e344d1` (`87cc1ced`; 70 rows; SW-510; 53/12/5)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-536 / P0-12 · **As of:** 2026-12-23T13:10:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test; merged evidence since `87cc1ced` (w509, w511–w535); merged CI/validation handoffs; git history of `9bc5ccd1`.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `87cc1ced` to
`9bc5ccd1`. Every row was re-evaluated against the merged evidence since `87cc1ced`.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 8 | 1 | 0 | 0 | 25 |
| Medium | 38 | 3 | 2 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **56** | **11** | **3** | **0** | **0** | **70** |

**Three matrix flips at `9bc5ccd1`** (from 53/12/5 at 87cc1ced):

| ID | Severity | Before → after | Evidence |
|---|---|---|---|
| `W374-F2` | Medium | OPEN → **FIXED_VERIFIED** | w513 `36dd795c` (merged `f3c1d5c5`) + independent w523 `eb0e2d69` (merged `1f0153e8`): **4 tests PASS**, pre-fix **1 pass / 3 fail**. Execute-deny no longer blocks safety-reducing permission admin (revoke 200, revoke-all 200 `revoked:2`, proposal reject 200); grant create / approve stay 403 `policy_denied`; auth and facade-OFF unchanged. |
| `W374-O1` | Medium | OPEN → **FIXED_VERIFIED** | w514 `8d9f1906` (merged `00a535e0`) + independent w518 `b517e94b` (merged `3a80e030`): **9 tests PASS**. Egress approval consumed at allow (id + digest + operation + channel), replay denied `deny_approval_consumed`, wrong-binding deny leaves approval unconsumed, concurrency allows exactly once; pre-fix sensitivity confirmed. **W374-O2 remains a documented OPEN limit** (policy approval consumed before the egress gate denies; zero provider calls). |
| `W378-G3` | Medium | PARTIAL → **FIXED_VERIFIED** | w517 `b3ec010f` (merged `60bbdf46`) normalizes `teamIdentifier`/`signerId`, cross-team/signer Mismatched, optional trusted allowlists; **w519** `dd84b8fe` (merged `c0e051b6`) independent core **16 tests PASS** (pre-fix 6/8 leaks → 0) with **Low W519-F1/F2/F3**; **w526** `cd4fb886` (merged `68c568bb`) fixed all three (**11 tests**, focused 137/137). **Caveat: no independent post-fix audit of w526.** |

**High unchanged: 16/8/1** — only open High `W350-R02-RESIDUAL`; partial High = six w350 rows +
`W378-G1` + `W378-G2`. **Medium 38/3/2** — open Medium `SW-357-F2`, `W378-G4`; partial Medium
`V10-R02-F07/F09/F10`. **Legacy Low 2/0/0** unchanged.

**Low-only / non-matrix changes (all recorded in ledger §7.2 unless stated):**

| ID | Severity | Before → after | Evidence |
|---|---|---|---|
| `W374-O3` | Low | OPEN → **FIXED_VERIFIED** | w513 + independent w523 PASS (injected `v7Now` clock boundaries). |
| `W374-O2` | Low | stays **documented OPEN limit** | confirmed observed by w518 (W518-C9). |
| `W491-O1` | Low | fixed w504 → **FIXED_VERIFIED (independently confirmed)** | w509 `c28c5cf4` (merged `bbb642e0`): **13 tests PASS**; 83-case matrix 70/83 pre-fix leaks → 0; live w491 gate 2/2. |
| `W509-O1`, `W509-O2` | Low | new w509 → **FIXED_VERIFIED** | w515 `bd70f7da` (merged `f2393abc`, 12 tests) + independent w524 `25394ed6` (merged `0e786318`): **15 tests PASS**, 23/23 forgeries → 0; 9 evaluator scenarios reconcile. |
| `W524-O1`, `W524-O2` | Low | new w524 → **FIXED (fix-commit tests only)** | w532 `45bd57b0` (merged `d06b9077`): **10 tests**, 11/11 forgeries refused. **No independent post-fix audit.** |
| `W519-F1`, `W519-F2`, `W519-F3` | Low | new w519 → **FIXED (fix-commit tests only)** | w526 `cd4fb886` (merged `68c568bb`): 11 tests; w519 probes now assert refusal. **No independent post-fix audit.** |
| `SW-487-F2` | Low | OPEN → **FIXED (fix-commit tests + live H08 inventory)** | w527 `e6532bcb` (merged `2ed28065`): 5 dedicated `ui.v7.*` entries + `?` triggers + Project Health select hook; H08 **935/898/37 · 96.04% RED / 102 `?` triggers / 264 specs**. **Residual: `aria-describedby` still targets read-only notes; `ariaDescribedByHelpControls` 0.** No independent post-fix audit. |
| `SW-525-F1` | Low | **new OPEN** | w525: CQ Help wording says the KPI "stays at zero" while the shipped UI shows "not observed" (body + both examples; EN+AR). Documentation accuracy only. |
| `SW-525-F2` | Low | **RESOLVED** | pre-existing v3-client pin drift at `cea42fb1`, resolved by w522/w527/w534 pin refreshes. |
| `W487-F1` | Medium (not a matrix row) | content **FIXED_VERIFIED**, Help gate RED | w516 `872b8e9e` (merged `1577f600`): help v1.4.0 3 dedicated EN+AR articles (`release-provenance`, `context-quality`, `project-health`; 26 articles / 127+127 sections / 52 examples) + w525 `adb63e61` (merged `b9241734`) independent **11 tests PASS**. `reviewed:false` / **0/18 critical**, benchmark unreviewed, Help gate **RED**. |

Still open Info: `W491-O2`, `W469-O2`. `W454-F1`, `W460-R1`, `SW-453-F1`, `W469-O1`, `W477-O1/O2`,
`SW-500-F1`, `W480-F2` remain fixed-verified from prior snapshots.

## 2. Gates retained (verified at 9bc5ccd1)

- **R05 strict faultLab: FAIL** — **3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked,
  40 blocking blockers**; w417 still fail (1/9, 8/31, 23 missing, 46 blockers). w533 `0742e8df`
  (merged `1d33c7cd`) refreshed the pins after w531: **36/36 scoped** (w417 8/8, w434 13/13,
  w436 6/6, chain 9/9), **109/109 related**, **48 fingerprints**; facts/digests unchanged.
  Chain: w520 → w529 → w533 (after w513/w521/w531 app.js 999014 → 999517 → 999858 bytes).
  `faultLab` remains pure/unwired.
- **R02 / C4 restore: blocked** — exactly **2 `account_manifest_missing` blockers**; w489 is
  design-only (13 owner decisions OD-1…OD-13); isolated-restore service not runtime-wired;
  `W350-R02-RESIDUAL` **OPEN High**.
- **Help: RED** — **18 critical articles pending independent review (0/18)**; `reviewed:false`;
  coverage 27/27 screens · 80/80 actions; benchmark 262 unreviewed. **H08 935 controls / 898 hooked /
  37 missing / 96.04% RED, 102 `?` triggers, 264 expanded specs (63 triggers / 122 helpIds)** from w527;
  re-pinned by w534 `c38e38d6` (merged `9bc5ccd1`; v3-client `6430b63c`; 113 help tests 102 pass /
  0 fail / 11 skipped; H08 validation 9 pass / 1 skipped). **W487-F1 content FIXED_VERIFIED** but
  Help gate still RED; **SW-525-F1 Low OPEN**; **SW-487-F2 fixed** (aria-describedby→help residual 0).
- **0 real qualification days** — all windows are fixture arithmetic.
- **W378-G2 remains PARTIAL** — owner content-update routes (`check`/`preview`/`apply`) gated by
  detached Ed25519, missing trust 503, w495 independent PASS (8 tests, 0 new findings); CLI/direct
  `scripts/shall-updates.mjs` engine ungated (residual case 8); no production key; no
  codesign/notarization/Authenticode; cert chain/revocation/TSA absent.
- **W378-G4 remains OPEN** — no runtime build/commit/channel/artifact observation; beta unsupported.
- **Wiring:** plugin-health owner route **wired by w521** (`dbe15314`, merged `d1a7f94b`; 9 tests;
  owner-only `GET /api/v1/plugins/health`, real 40-row report; app.js 999517 bytes at merge)
  and project-graph owner route **wired by w531** (`8556bcb6`, merged `8f6fa92b`; 12 tests; owner
  `GET /api/v1/v7/projects/:projectId/graph`, project-read gate, trusted server-derived
  `expectedProjectScope` anchor; app.js 999858 bytes). **Both are now reachable**; no independent
  post-wiring audit (fix-commit tests only). `app.js` 16276 lines / 999858 bytes.
- **5/40 plugins live-verified is a dated catalog-snapshot as of 2026-12-21** — not a fresh vendor check.
- **Defaults OFF; no GO.** Boundary facade / w366 G1 remain opt-in; no flag enabled for this evidence.
- **CP-337 at `ddafe51d`: full suite green 4661 tests / 4584 pass / 0 fail / 77 skipped** (26 workspace
  blocks; merged `65bd6392`); R01 real-source manifest refreshed at `139107d5` (6/6; gate blocked /
  valid false / 8 blocks; all six flags false). **No full-suite rerun after w513–w535**; the R01
  manifest predates those source merges. Intermediate branch full runs: w519 4686/4608/1/77,
  w523 4690/4610/3/77, w526 4722/4642/3/77 (main-branch guard / stale pins only). No full-suite
  green claim at `9bc5ccd1`.

## 3. Stale-later: w490/w498/w505/w511/w530/w535 validation test (NOT edited here)

`apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` (and the w490 audit
evidence/JSON + w498/w505/w511/w530/w535 addenda) still pin the **`87cc1ced` ledger merged at
`754a8a29`** — exact counts 53/12/5, one active lane `w509`, ledger byte/SHA pins and the
`At 87cc1ced` wording. This refresh did **not** edit those files (ownership: w490/w498/w505/w511/w530/w535;
scope is the ledger MD/JSON/test only). Running the unchanged validation test against the refreshed ledger
now reports **tests 10 · pass 3 · fail 7**: failures are the stale snapshot pins (counts, base
ancestry, path/verification counts, active-lane list, `At 87cc1ced` wording, input byte pins,
negative controls). This is expected stale-later, not a ledger finding: **a follow-up validation pin
refresh is required** before the independent validation test is green again. It remains a valid
historical record of the 87cc1ced snapshot; do not read its pins as current.

## 4. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Header/metadata to `9bc5ccd1`; headline + matrix reconfigured to 56/11/3; §4 medium; new §5.7 (w509–w535 evidence); register rows for W374-F2/O1/O3, W378-G3/G1/G2/G4, SW-447, SW-382, SW-440, SW-357-F2, W350, V10-R02-F01, SW-452-F1, W480-F1 updated; §7.1 gates; §7.2 low table; §8–§10 limits/delta. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `9bc5ccd1…`, `previousBaseCommit` `87cc1ced…`, branch `…-followup-7`, `asOf` `2026-12-23T13:10:00+04:00`, `refreshTaskId` `SW-536 / P0-12`, `activeWorkstreams` `[]`; rows/matrix recomputed (56/11/3; High 16/8/1; Medium 38/3/2; Low 2/0/0); newly cited fix/validation docs, tests and commits for the three flips and wiring. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins to `9bc5ccd1`, `87cc1ced` previous, branch, as-of, refreshTaskId, no other active lane; counts 56/11/3; new assertions for the three flips, W374-F2/O1/O3 and W518 evidence, W378-G3/W519/W526, W509/W524 lows, W491-O1 independent, W487-F1/SW-487-F2/SW-525-F1, wiring w521/w531, and updated stale phrase pins. Same 7 tests. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-7.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint, or
w490/w498/w505/w511/w530/w535 validation test/audit evidence was edited. No merge, rebase or push.

## 5. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js
# 10 tests · pass 3 · fail 7 — expected stale-later (pins the 87cc1ced ledger); NOT edited here

npm run secret-scan
# secret scan passed: 2049 tracked text files, 0 findings (current tree only), exit 0
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches JSON and Markdown, the register matches the JSON in order, named open/partial High rows and
caveats are pinned, the new w509–w535 facts are pinned, and the derivation does not use the clock.

## 6. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test and the secret scan. It trusts the merged handoffs/tests
  and records where only fix-commit regression tests exist.
- **W378-G3 → FIXED_VERIFIED**: w519's independent validation PASSed only the w517 core contract
  and left three Low residuals (W519-F1/F2/F3). w526 fixed all three with 11 tests, but there is
  **no independent post-fix audit of w526**; the row says so. W378-G2 stays PARTIAL, G4 OPEN.
- **W524-O1/O2** and **W519-F1/F2/F3** fixed with fix-commit tests only (w532, w526) — no
  independent post-fix audit. **W487-F2 fixed by w527** — fix-commit tests + live H08 inventory,
  no independent post-fix audit; the `aria-describedby`→help count stays 0 (residual).
- **W487-F1 content fixed but Help gate RED**: 18 critical articles remain unreviewed (0/18),
  `reviewed:false`, benchmark unreviewed. **SW-525-F1 Low wording drift stays OPEN**.
- **Wiring w521/w531** is fix-commit-tested (9 tests / 12 tests) with no independent
  post-wiring audit; app.js 16276 lines / 999858 bytes. 5/40 live-verified is a dated
  catalogue snapshot (2026-12-21).
- **No full-suite rerun at 9bc5ccd1** after w513–w535; CP-337 at `ddafe51d` (4661/4584/0/77) is
  the latest full-suite baseline and predates those merges; its R01 manifest (`139107d5`) predates
  them too. Only focused tests are claimed green at `9bc5ccd1` (ledger 7/7; help 113·102/0/11;
  R05 36/36 + 109/109).
- **Ledger-validation test now stale-later** (10 tests · pass 3 · fail 7) — pins the 87cc1ced
  ledger; follow-up pin refresh required.
- Active lane list is empty at assignment (`activeWorkstreams: []`): all w509–w535 are merged at
  9bc5ccd1; this SW-536 refresh is docs/evidence/test only.
- R05 / R02 / Help / qualification remain blocked as recorded; no gate was promoted and no GO is
  claimed.
- No merge, rebase or push was performed; the lead is the integrator.
