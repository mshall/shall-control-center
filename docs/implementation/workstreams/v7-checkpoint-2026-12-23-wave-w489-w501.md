# V7.1 checkpoint CP-334 — merged state at main 4dc52504 (wave w489–w501)

> **Status:** DOCUMENTATION ONLY — evidence snapshot for checkpoint CP-2026-12-23-334 at main `4dc52504cc8ea905d0e03cb17b0f684720e95661`, superseding CP-2026-12-23-333 at `0c0ee759`. No source, test or ledger file changed; no merge, rebase or push.
> **Task:** SW-501 / P0-12 · **Branch:** `swarm/v7-checkpoint-readme-cp334` · **Worktree:** `.worktrees/worker-501-checkpoint-334` · **Base/main:** `4dc52504cc8ea905d0e03cb17b0f684720e95661`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-501 / P0-12**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** CP-333, `README.md`, first-parent history since `0c0ee759`, and merged handoffs for w489/w490/w494/w496.
> **Labels:** MERGED · FIXTURE_TESTED · INDEPENDENT_READ_ONLY_AUDIT where the cited handoff says so; **no live qualification, no release GO**.

## 0. Base note — main advanced from 0c0ee759 to 4dc52504

CP-332 (w493) was merged as `0c0ee759`; CP-333 (w497) was merged as this base `4dc52504`. Merged between them, in first-parent order: **w489** R02 account-model analysis `bf4842c4`, **w490** ledger accuracy audit `3d82d077`, **w496** R05 final evidence pin refresh `1ce9bd79`, **w494** H08 help inventory refresh `7afad40e`. CP-334 supersedes CP-333 and carries the earlier merged state, not a re-audit.

## 1. Verification state at 4dc52504

| Check | Result |
|---|---|
| Full workspace suite | **Not rerun at 4dc52504.** Last recorded full baseline at `0c0ee759`: **26 workspace summaries · 4602 tests · 4521 pass · 6 fail · 75 skipped · 0 cancelled**, exit 1. It is not a green claim for this base. |
| Help lane after w494 | The w494 handoff reports focused help suite **81 tests · 70 pass · 0 fail · 11 skipped**, secret scan 1960 files / 0, and the expected-RED coverage gate unchanged. |
| R05 lane after w496 | **36/36** focused four-file tests (w417 8/8 · w434 13/13 · w436 6/6 · chain 9/9), **109/109** related tests, **48** current fingerprints match. No source edit. |
| Known red at 4dc52504 | **R01 source manifest stale**, plus main-generated evidence branch guard on this topic branch; **w490 ledger-validation NC-7** has three stale R05 evidence input pins. These are not waived and no full-suite total is asserted. |
| R01 detail | Recorded source manifest: **1521 files / 49,761,445 B** at main `af52946e`; already stale at `0c0ee759` against a read-only path/size probe of **1653 files / 54,106,774 B** (25 changed, 132 added). Refresh still pending. |
| w490 pin detail | The w490 audit recorded R05 input fingerprints at audit HEAD `15c40a36`: w417/remaining/chain JSON were 50,906 / 45,680 / 24,301 B. After w488/w496 they are 57,824 / 50,826 / 40,918 B, so the audit's NC-7 byte/SHA loop is stale until w498. |
| App size and wiring | `apps/local-runtime/src/app.js` is **16276 lines / 998704 bytes**. `projectGraphRoute` and `pluginHealthRoute` have **0 references** in `app.js` — still unwired. |
| Secret scan | Passed on the staged doc-only tree: **1976 tracked text files · 0 findings** (current tree only). |

## 2. Merged state by workstream

### 2.1 R02 account consent/revocation epoch model — w489 (merged `bf4842c4`)

Read-only analysis and proposed design only; **no source, migration, schema, test, route or UI change**. The real synthetic restore → adapter → restoreDrill verdict remains **blocked with exactly 2 `account_manifest_missing` blockers** (`sourceBefore.account` and `targetAfter.account`). The product persists no account-scoped consent/revocation epoch state, and the isolated full-DB restore removes every account row.

The handoff proposes **3 tables** — `shall_account_security_state`, `shall_account_revocation`, `shall_account_security_audit` — and lists **13 owner decisions** (OD-1…OD-13), including archive inclusion, consent scope, epoch semantics, stale-backup policy and revocation-list scope. Nothing is applied or allocated; **W350-R02-RESIDUAL stays OPEN**.

### 2.2 HIGH/MEDIUM findings ledger accuracy audit — w490 (merged `3d82d077`)

Independent read-only audit, **10 new tests**. It reproduced **69 rows — 52 FIXED_VERIFIED · 10 PARTIAL · 7 OPEN** (High 25 = 16/7/2, Medium 42 = 34/3/5, 2 legacy Low fixed) and verified **108 distinct cited commits** are ancestors of both `3dd1b201` and audit HEAD `15c40a36`, plus **734 path references / 188 distinct files** exist. All 52 FIXED_VERIFIED rows have merged fix commit, docs and a real verification test.

Open findings, none changing the matrix:

- **W490-F1 Medium** — R05 progress prose is wrong: w417 is **1/9** (only `duplicate_events`), not 2/9; w436/w442 pass **`process_loss_during_write`, `network_interruption`, `disk_pressure`**, not `model_exhaustion`/`duplicate_events`.
- **W490-F2 Medium** — ledger is stale on arrival: w474/w480/w481/w485 were already merged at `15c40a36`; w481 independently PASSed SW-395-F01, and W480-F1/F2 are missing from the ledger.
- **W490-F3 Low** — `V10-R02-F01` Markdown still says `86f37fc5` while its JSON row says `3dd1b201`.
- **W490-F4 Low** — `W359-F1/F2/G1` omit the promised “no separate independent post-fix re-audit” caveat (w366 flipped the pre-fix probes).

**w492 ledger follow-up 4 is active**; the ledger itself is unchanged at `3dd1b201` and still records W378-G2 OPEN. w490's artifacts are audit evidence, not a ledger refresh.

### 2.3 R05 final evidence pin refresh — w496 (merged `1ce9bd79`)

Provenance-only repair after w484 changed `app.js` from 997382 to **998704 bytes** (`16276` lines). No product source edit. All **48** current fingerprints match, and the chain now covers W426 → W434 → W471 → W482 → W488 → W496 for w417.

| Run | Result |
|---|---|
| w417 / w434 / w436 / chain | **8/8 · 13/13 · 6/6 · 9/9 = 36/36** |
| Related watchdog/offline set | **109/109** |
| w496 secret scan | **1967 tracked text files · 0 findings** (current tree at its handoff) |

**W480-F1/F2 remain fixed** (all 16 w417 observedAt values at `2026-12-23T10:00:09.000Z`; w417 doc supersession note retained). Counts, observations, plan/report digests, mappings and strict verdicts did not change. **R05 still BLOCKED:** w436 **fail 3/9 scenarios · 11/31 criteria · 20 missing · 40 blocking blockers**; w417 **fail 1/9 · 8/31 · 23 missing · 46 blockers**; `faultLab` remains pure/unwired.

### 2.4 H08 help inventory refresh — w494 (merged `7afad40e`)

Fresh live Chromium inventory on a temp runtime (`SHALL_V10_HELP_UI_INVENTORY=1`); no product source or help content edits. It refreshes the committed inventory and stale pins that made the two w487 Help tests fail at `0c0ee759`.

| Measure | Refreshed at `45713ed2` (now merged) |
|---|---:|
| Visible controls | **931** |
| Controls with help hook | **893** |
| Missing help hooks | **38** |
| Hook coverage | **95.92% — RED** |
| Expanded hook specs / `?` triggers | **261 / 98** |
| Surfaces / with controls / with any hook | 74 / 73 / 69 |

The 38th missing control is Project Health's Project `<select>` (`data-v7ph-project`); the w478 Check Project Health button is hooked but maps to the generic `diagnostics.check`. **SW-487-F3 resolved** by the refresh. Still open: **SW-487-F1 Medium** — no dedicated Help content for Release Provenance or Context Quality (Project Health also absent, recorded as an observation); **SW-487-F2 Low** — new controls are `data-help-id`-only, no `?` trigger/ARIA help semantics. Help gate remains **RED: 18 critical articles unreviewed, 0/18 independent, `reviewed=false`**; no content review is claimed. **w500 audit active.**

### 2.5 Checkpoint docs — w493 and w497

CP-332 was merged at `0c0ee759` (w493) and CP-333 at `4dc52504` (w497). Both were docs-only; CP-334 supersedes them and changes only `docs/implementation/CURRENT_CHECKPOINT.md`, `README.md` and this new wave snapshot.

## 3. Still blocked / undelivered at 4dc52504

| Gate | State |
|---|---|
| **R05 fault lab** | strict **fail: 3/9 scenarios · 11/31 criteria · 20 missing · 40 blocking blockers**; w417 also fail **(1/9 · 8/31 · 23 missing · 46 blockers)**; faultLab pure/unwired. Pin refresh is not a pass. |
| **R02 restore** | blocked with **exactly 2 `account_manifest_missing` blockers**; w489 is design only and awaits 13 owner decisions. |
| **Help H01–H08** | gate **RED: 18 critical unreviewed (0/18 independent review)**; w494 makes the inventory current at **931/893/38 (95.92% RED)**; F1 Medium and F2 Low remain open. |
| **P0-12 real qualification** | **0 real qualification days** — fixture clocks only. |
| **W378-G2** | mitigated at owner `POST /api/v1/updates/{check,preview,apply}` routes only (w484; no production key → 503); CLI/direct engine ungated; G3 partial, G4 open; **w495 validation active**. |
| **Route wiring** | `pluginHealthRoute` and `projectGraphRoute`: **0 `app.js` references — unwired**. |
| **Flags** | all opt-in V7/V10 runtime flags remain **default OFF**. |
| **Ledger** | unchanged **69 rows / 52 FIXED_VERIFIED / 10 PARTIAL / 7 OPEN** at `3dd1b201`; W378-G2 still OPEN; W490-F1..F4 open; w492 active. |
| **Release** | **No release GO**; signing/live/external qualification not claimed. |

## 4. Active named lanes at 4dc52504

**w491** Project Health UI audit · **w492** ledger follow-up 4 · **w495** signing gate audit · **w498** ledger validation pins · **w499** UI low cleanup · **w500** H08 inventory audit · **w501** this checkpoint/README (docs only).

## 5. Limits

- This is a **documentation snapshot** of merged handoffs plus direct tree/git checks at `4dc52504`; it is not a new independent audit. The full workspace suite was not rerun at this base; only the earlier `0c0ee759` baseline is recorded and is not a green claim.
- The five stale pins owned by w494 and w496 are refreshed at their lanes; **R01 source manifest and w490's NC-7 input pins remain known red**. No full-suite total or green claim is inferred from focused lane results. `w498` owns refresh of the w490 pins; a later full run must re-check every workspace.
- R05/R02/help/qualification/ledger/W378 values are latest recorded merged evidence, not fresh live qualification. No GO, real qualification day, live credential, external access or signing/notarization is claimed.
