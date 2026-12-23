# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 86f37fc5 (SW-483 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-483 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-2`
> **Base / merged main:** `86f37fc5f5414f1643c9e3adbaa47ef05ddf7ca7` (`86f37fc5`)
> **Previous ledger snapshot:** `a3a8a204517bb6a3d42215905808841c8d7b4d6e` (69 rows; SW-475; 51/11/7)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-483/P0-12 · **As of:** 2026-12-23T10:20:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test, merged workstream docs since `a3a8a204` (w468, w469, w470, w472, w473), CP-331 (`19a4a533` / `86f37fc5`), CP-330, README, and `git log a3a8a204..86f37fc5`.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `a3a8a204` to
`86f37fc5`. Every one of the 69 rows was re-evaluated against the merged evidence since
`a3a8a204`. **No new matrix rows were added**; the only new observations are low-only
(`W469-O1`, `W469-O2`) recorded in §7.2 of the ledger.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 7 | 2 | 0 | 0 | 25 |
| Medium | 34 | 3 | 5 | 0 | 0 | 42 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **52** | **10** | **7** | **0** | **0** | **69** |

Delta from `a3a8a204`: Medium FIXED_VERIFIED 33 → 34, PARTIAL 4 → 3; overall 51 / 11 / 7 →
52 / 10 / 7. High, Low, total and by-source counts unchanged.

## 2. Flip at this refresh

| ID | From → To | Fix (merged) | Honest verification |
|---|---|---|---|
| `SW-395-F01` | Medium PARTIAL → **FIXED_VERIFIED** | w473 `a898508c` (merged `8a28ccaf`) — `apps/local-runtime/src/v7PluginActionWiring.js` wires `POST /api/v1/plugins/:id/action` through `executePluginActionBoundary` (w402 classifier → `v7SinkGate` → egress → `invoke`) **only when `v7BoundaryFacadeOn === true`**; OFF returns the legacy body unchanged; `app.js` stays 16,276 lines | w473's own 10 tests (real loopback runtime ON/OFF + helper fakes): unknown → 403 `plugin_action_boundary/egress_unknown` before gate/invoke; remote → 403 `classification_remote_prohibited` before egress/invoke; local read_only + host-metadata local_mutation → one gate → invoke once; requires_approval → 403, exact approval → 200 once, replay 403. **No independent post-fix audit.** |

**Why FIXED_VERIFIED with caveats (not a P0-11 closure):** the original finding was that the
plugin-action route had no egress final decision. On the flag-ON path it now has one: unknown
quarantined before side effects, remote classified to its exact origin and denied before egress,
local gated once and invoked once only after allow, side-effect approval preserved (one-shot).
The closure is **fail-closed only**:

- only with `SHALL_V7_BOUNDARY_FACADE=1` / `createApp({v7BoundaryFacade:true})`; **default OFF**
  leaves the legacy route unchanged;
- **no real-runtime remote allow path / no egress approval allow enabled** (policy returns
  `classification_remote_prohibited` for the `confidential` route content view before the egress
  gate); the remote gate→`attemptRemote`→invoke order is proven only on the wiring helper with
  injected fakes;
- **no production host-metadata map** (`pluginActionHostMetadata` createApp option defaults null):
  `docker.*` / `kubernetes.deployments.list` stay `unknown` → 403; only the 7 built-in
  local-adapter profiles (11 actions) are classified; Playwright subresources/redirects beyond the
  requested origin remain the adapter's responsibility;
- flag-ON remote plugin actions previously allowed by the local gate are now blocked (intended);
- fix-commit tests only (10), no separate independent re-audit; **P0-11 is not complete**.

## 3. Other merged facts recorded (no matrix status change)

| Item | Merged fact |
|---|---|
| `SW-396-F1` (Medium, already FIXED_VERIFIED) | w469 `5ec2e5a8` (merged `63834e99`) independent real-Chromium audit of the Context Quality UI **PASS**: 2/2 live tests, 16 check groups; zero CQ requests before click, one on-demand zero-input GET, read-only report (0 actions), 9 forged 200 payloads rejected, **real** corrupt-state 503 clears stale, observer 0 requests, contrast/a11y/RTL/mobile/no-external pass. Low **W469-O1** KPI wording observation OPEN; Info **W469-O2** RTL numeric bidi. Persisted-state-only limits unchanged. |
| Low `W454-F1` | Fixed by w468 `b6d4f358` (merged `b93e035b`): `v7CheckedReleasePayload` cross-checks top-level status/verified with the nested report and every check; forged nested Verified rejected (0 badges, invalid alert, stale KPI cleared), honest source-checkout Unknown/false preserved; 4 always-run tests + live Chromium gate 2/2 PASS. **w477 independent re-audit pending.** |
| Low `W460-R1` | Fixed by w470 `e2fc5c4c` (merged `84a4d5d8`): any response string/key beginning with `/` (incl. bare `/workspace`, `/Users`, `/tmp`, `/etc`, `/`, `/workspace/x`) is withheld with 500 `unsafe_response`; 9 tests (79 related pass). **w476 independent re-audit pending.** Route still UNWIRED. |
| Low `SW-453-F1` | Independently confirmed fixed by w472 `77d4e773` (merged `caabf402`): 8 tests, 40/40 route tests; `scope.workspaceId`/`asOf` echoes scrubbed, valid ids/ISO unchanged, no new findings. Route handler still UNWIRED (0 app.js references). |
| `SW-440-F1..F4` (already FIXED_VERIFIED) | w470 fix details added to rows; route still UNWIRED. |
| w465 / w475 counts | `a3a8a204` snapshot 69 rows = 51/11/7 is the previous baseline; this refresh is 52/10/7. |

## 4. Unchanged gates / caveats (verified current)

- **R05 strict faultLab: FAIL** — 3/9 scenarios pass, 11/31 criteria passed, 20 missing,
  6/9 scenarios blocked, 40 blocking blockers (w471 fingerprints refreshed, counts unchanged);
  faultLab still pure/unwired.
- **R02/C4 restore: blocked** with exactly **2** `account_manifest_missing` blockers;
  isolated-restore service not runtime-wired; **W350-R02-RESIDUAL OPEN**; six High w350 findings
  stay PARTIAL.
- **Help: RED** — 18 critical articles, **0/18 independent review**, benchmark unreviewed.
- **0 real qualification days**; **W378-G2 OPEN** (update signing gate); W378-G1 PARTIAL; G3/G4 OPEN.
- **Default flags OFF** — boundary facade and w366 G1 integration approval are opt-ins; no flag
  was enabled for this evidence.
- **Unwired routes** — `pluginHealthRoute` and `projectGraphRoute` have **0 references in
  `app.js`**; `v7PluginActionWiring` is imported (line 78) and called (line 11963) behind the ON flag.
- **No GO.**
- Low `W469-O1` (KPI wording) is an OPEN observation; `W469-O2` is Info. Low-only findings are
  not matrix rows.

## 5. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Re-based metadata to `86f37fc5`; counts 52/10/7; new §5.2 (w473 flip, w469 audit, w470, w472); added w468/w469/w470 anchors; updated §7.1 gate table (Context Quality UI, Plugin-action boundary; Plugin Health, Project Graph, Release provenance), §7.2 low table (W454-F1, W460-R1, SW-453-F1 fixed; W469-O1/O2 new), limits and next-refresh list. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `86f37fc5…`, `previousBaseCommit` `a3a8a204…`, branch `…-followup-2`, asOf, `refreshTaskId` `SW-483 / P0-12`; `SW-395-F01` PARTIAL → FIXED_VERIFIED (w473 commit/docs/tests, caveats); w468/w469/w470/w472 anchors/notes added to `W378-G1`, `SW-396-F1`, `SW-440-F1..F4`; snapshot base mentions updated; matrix recomputed 52/10/7 (Medium 34/3/5). |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins: base `86f37fc5`, branch, as-of, previous base, counts 52/10/7 + High/Medium splits; `SW-395-F01` flip pins (w473 commit/docs/test, flag-ON fail-closed caveats); w468/w469/w470/w472 anchors; low-table assertions for W454-F1 / W460-R1 / SW-453-F1 fixed and W469-O1/O2; R05/help/R02 caveats retained. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-2.md` | This record. |

No product source, migration, dependency, lockfile, route, UI or other test was edited.

## 6. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

npm run secret-scan
# secret scan passed: 1936 tracked text files, 0 findings (current tree only), exit 0
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches the JSON and Markdown matrices, the register matches the JSON in order, named
open/partial High rows and caveats are pinned, and the derivation does not use the clock.

## 7. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test and the secret scan. It trusts the merged handoffs/tests
  and records where only fix-commit regression tests exist.
- `SW-395-F01` closure is **flag-ON fail-closed only** (no real-runtime remote allow, no egress
  approval allow, no production metadata map, no independent post-fix audit); it is not P0-11
  completion and no flag is enabled.
- Low-only findings stay outside the matrix. R05 / R02 / Help / qualification remain blocked as
  recorded; no gate was promoted and no GO is claimed.
- No merge, rebase or push was performed; the lead is the integrator.
