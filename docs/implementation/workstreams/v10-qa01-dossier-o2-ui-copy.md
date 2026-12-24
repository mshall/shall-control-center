# V10 QA-01 / SW-357-F2 — W646-O2 fix: qualification-evidence UI copy names the three wired cores

> **Status:** **FIXED_LOCALLY · FIXTURE_TESTED** — W646-O2 (Low, UI copy) fixed; **168 targeted keychain-free tests pass, 1 opt-in live test skipped** (qualification/dossier 76 + pure dossier core 16 + Help/H08 current pin tests 52 pass/1 skip + ledger/CI governance 24). **Local commit only** — no push / PR / merge / remote / Kiorly. **3/5 cores; no QA-01 / R02 / C4 / R04 / R05 / R07 acceptance; no GO; not a release qualification.**
> **Task:** `QA01-DOSSIER-O2-UI-COPY` (w648) · **Branch:** `swarm/v10-qa01-dossier-ui-copy` · **Base:** `b38f0102a38b993a8035d4eb03e61e14764f3d7b` · **Worktree:** `.worktrees/worker-648-qualification-ui-copy` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS
> **Scope:** copy only in `apps/local-runtime/src/v3-client.js`; no runtime behavior, route, auth, schema, producer/UI wiring, Help source/content, ledger, CP, README, R01 manifest or `app.js` change.

---

## 1. The defect (W646-O2)

After w645 wired `verificationDossier` from the persisted `v7.qualification.dossier.v1` bundle, the
qualification-evidence panel still said:

- `v7QualificationEvidenceStatusLabel('pass')` ⇒ **“Passed — lifecycle evidence gate only”**
  (`apps/local-runtime/src/v3-client.js`, around the old `:18347`), even though the top-level
  status is now the three-wired-core aggregate (`evidenceGate` + `ownerReadinessReport` +
  `verificationDossier`).
- The panel intro (around the old `:18440`) named only “persisted lifecycle runs and persisted
  qualification state” and did not name `verificationDossier`.
- The section comment and honesty note still described the first lifecycle-only slice / “four unwired”
  wording.

It was latent only because an overall `pass` is currently unreachable (owner readiness stays NO-GO),
but the copy was false for the now-three-core read-only wiring.

## 2. Fix — copy only

All production changes are inside the QA qualification-evidence presentation block of
`apps/local-runtime/src/v3-client.js`:

| Piece | New truthful copy/behaviour |
|---|---|
| Pass status label | Data-driven from the response `cores`: `Passed — all three wired cores evaluated and passed` only when `evidenceGate`, `ownerReadinessReport` and `verificationDossier` are each `wired:true` and `status:'pass'`. A `pass` string without that core evidence paints `Not a qualification pass — response status pass without all three wired cores evaluated/pass`. `blocked` ⇒ `Blocked`; anything else ⇒ `Not run`. |
| Panel intro | Names all three wired pure cores and their sources: `evidenceGate via lifecycleEvidenceAdapter over persisted lifecycle runs`; `ownerReadinessReport over verified persisted qualification state`; `verificationDossier over the persisted v7.qualification.dossier.v1 bundle`. States an absent bundle is `not_run / not wired in that response`; `permissionRehearsal and faultLab remain unwired`; `a pass requires all three wired cores to be evaluated and pass`; and that this is never a QA-01 / R04 / R05 / R07 pass or a release qualification. |
| Honesty note | Keeps the data-driven `wired — …; not wired or not evaluated — …` core rows, says a wired core can still be blocked and wiring is not a pass, repeats the absent-dossier `not_run / not wired` truth and that there is no producer route or UI for that row yet, and keeps `Owner readiness NO-GO / LIMITED and dossier NO-GO / LIMITED are never a release qualification` plus the existing no-QA-01 / no-release-qualification sentence. |
| Comment | The block comment now describes the three wired cores, the two unwired cores and the three-core pass rule instead of “lifecycle evidence gate only / four unwired”. |

No runtime logic changed: `v7QualificationEvidenceCheckedPayload` is untouched, no route/auth/schema
change, no gate is run and no evidence is written. The data-driven pass label only reads the already
rendered `cores`/`status`; it does not change the server's aggregate status or its inputs.

## 3. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **EDIT (copy only)** — qualification-evidence comment, data-driven pass label, intro and honesty note; 1,495 bytes / 10 lines added net. |
| `apps/local-runtime/test/v7-p012-qualification-ui.test.js` | **EDIT** — fixture moved to `scope: 'wired_qualification_cores_read_only'` with a wired/blocked `verificationDossier` core and top-level `verificationDossier`; new assertions for the three-core intro/honesty copy; new pass (all-three-pass label, plus a `pass` status with one blocked core never gets the pass label), no-dossier (`not_run / not wired`), and all-not_run scenarios; static assertions that the old label is gone. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **EDIT** — current `pinnedInputs.v3ClientSha256` moves to the W648 identity; new `pinRefreshW648` assertions; frozen w635 assertions unchanged. |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | **EDIT** — current pin moves to W648; w635 after-SHA is now explicitly historical; new `pinRefreshW648` assertions; frozen w487 audit untouched. |
| `apps/local-runtime/test/v7-help-pwr-v144.test.js` | **EDIT** — current v3-client identity becomes W648 `33239 / 2830838 / df8708fc…`; the frozen v1.4.6 evidence/`pinRefreshW635` assertions keep their own separate `6c3bc6b6… / 2829343 / 33229` historical identity. |
| `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js` | **EDIT** — same split: current client constants after W648; v1.4.6 evidence assertions use the frozen `V146_V3_SHA` historical identity. |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | **EDIT** — current `pinnedInputs.v3ClientSha256` ⇒ W648 SHA; new `pinRefreshW648` block; `verdict.pinsRefreshedByW648`; note in `helpReview.note`. Every earlier pinRefresh block (w527→w635) and every sealed w487/v1.4.4/v1.4.5/v1.4.6 record stays frozen. |
| `docs/implementation/workstreams/v10-qa01-dossier-o2-ui-copy.md` | **NEW** — this record. |

Not edited: `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v7QualificationWiring.js`, the
w645/w646 audit docs/tests/evidence, Help source/contextual content, H08 inventory (1039/997/42,
95.96% RED, 164 `?` triggers), ledger rows, CP, README, R01 manifest. No dependency/worktree/branch
change; no merge/rebase/fetch/push.

## 4. Verification (targeted, keychain-free, from this worktree)

| Command (from `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v7-p012-qualification-ui.test.js test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js test/v10-qa01-qualification-evidence-wiring.test.js test/v10-qa01-verification-dossier-wiring.test.js test/v10-qa01-verification-dossier-wiring-independent-audit.test.js test/v10-qa01-dossier-o1-fix.test.js` | **76 tests · 76 pass · 0 fail** |
| `node --test ../../packages/shall-product/test/verificationDossier.test.js` | **16 tests · 16 pass · 0 fail** |
| `node --test test/v10-help-new-ui-triggers.test.js test/v10-h08-help-ui-inventory-validation.test.js test/v7-help-pwr-v144.test.js test/v10-help-pwr-v145-independent.test.js test/v10-help-new-ui-content-validation.test.js` | **53 tests · 52 pass · 0 fail · 1 skipped** (the opt-in live Chromium H08 rerun was not run) |
| `node --test test/v10-high-findings-ledger.test.js test/v10-high-findings-ledger-validation.test.js test/v10-ci-governance.test.js` | **24 tests · 24 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root) | **passed — 2302 tracked text files, 0 findings** |
| `git diff --check` | **clean** |

The qualification UI suite now proves the new label and copy: blocked, not_run (all cores unwired),
no-dossier (`verificationDossier` not_run/not wired), and all-three-pass scenarios; the inverted
negative control flips one wired core to blocked while `status:'pass'` and asserts the label never
says all three passed. No full `npm test`, no Keychain/SecureStore/credentials test, no network,
no live Chromium rerun; the H08 live rerun remains opt-in and skipped.

## 5. W648 pin refresh

New current v3-client identity: **33,239 lines · 2,830,838 B ·
`df8708fc38d29bc5cf8b85d85aa9a837600cde0bd0251f40bfb54da6c8f8eac3`** (was 33,229 / 2,829,343 /
`6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e`).

`pinRefreshW648` records by `w648-qualification-ui-copy`, task `QA01-DOSSIER-O2-UI-COPY`, branch
`swarm/v10-qa01-dossier-ui-copy`, worktree `.worktrees/worker-648-qualification-ui-copy`, base
`b38f0102a38b993a8035d4eb03e61e14764f3d7b`, `changedPins: ['v3ClientSha256']`, and the before/after
SHA, bytes and lines. `helpContentEdited:false`, `noUiHookChanges:true`,
`h08InventoryUnchanged:true`, `reviewUnchanged` RED / 18 critical / reviewed:false, `noGoClaimed:true`.
Unchanged pins: Help source SHA/version 1.4.6, H08 inventory SHA, w487 audit evidence/doc, H08
refresh/inventory docs. The frozen w635 (v1.4.6) block, v1.4.4/v1.4.5/v1.4.6 evidence JSONs and the
w646 audit evidence remain untouched as history; only current-pin assertions moved.

After the refresh, the only remaining `lifecycle evidence gate only` strings are historical records
(w646 audit doc/evidence, older w564/w647 docs) and negative assertions in the updated UI test.
The only remaining `6c3bc6b6…` references are frozen history, the new `beforeSha256`, and explicit
historical assertions in the updated tests. **No stale current validation pin remains found.**

## 6. Remaining limits and follow-ups (not claimed by this fix)

| Item | State |
|---|---|
| Dossier input producer | Still **none** — no write route, UI, scheduler or CLI seeds `v7.qualification.dossier.v1`; the copy only states the existing not_run/not wired truth. |
| Core coverage | Still **3/5** cores wired (evidenceGate, ownerReadinessReport, verificationDossier); `permissionRehearsal` and `faultLab` stay `wired:false / not_run`. |
| Overall `pass` | Still **unreachable** via current wiring (ownerReadinessReport remains NO-GO); the data-driven label is defensive copy, not a new capability. |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; 0 real qualification days; **no GO**; not a release qualification. |
| Audit docs | W646 audit doc/test/evidence left as the historical finding record (W646-O2 recorded there was open at that base); this new record points at the copy fix. |
| Full suite / R01 | Full `npm test` not run; R01 manifest, ledger, CP, README and Help content intentionally untouched. |
