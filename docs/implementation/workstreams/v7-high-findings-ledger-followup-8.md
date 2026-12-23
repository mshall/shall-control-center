# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 56d2a476 (SW-546 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-546 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-8`
> **Base / merged main:** `56d2a476eab514cb857f07230353d52e61617782` (`56d2a476`)
> **Previous ledger snapshot:** `9bc5ccd15f08bf4914b02f66f7f16538d70e4322` (`9bc5ccd1`; 70 rows; SW-536; 56/11/3)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-546 / P0-12 · **As of:** 2026-12-23T14:00:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test; merged evidence since `9bc5ccd1` (w538–w545); merged CI/validation handoffs; git history of `56d2a476`.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `9bc5ccd1` to
`56d2a476`. Every row was re-evaluated against the merged evidence since `9bc5ccd1`.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 8 | 1 | 0 | 0 | 25 |
| Medium | 38 | 4 | 1 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **56** | **12** | **2** | **0** | **0** | **70** |

**One matrix flip at `56d2a476`** (from 56/11/3 at 9bc5ccd1):

| ID | Severity | Before → after | Evidence |
|---|---|---|---|
| `W378-G4` | Medium | OPEN → **PARTIAL** | w539 `f554281b` (merged `7c7af8c2`) makes beta a first-class `releaseProvenance` channel alongside stable/development: three distinct frozen plans (`stable`/`beta`/`development`; beta `com.shall.controlcenter.beta` / `shall-control-center-beta` / port `3999`, evaluator declaration only); beta aliases normalize; complete beta attestation Verified with beta placement; newer beta candidate → `update.kind=upgrade` → Limited pending exact-candidate test; same-version different artifact → Mismatched `same_version_different_artifact`; beta↔stable/development candidates → Mismatched `channel_change`; beta claim with stable/development placement → Mismatched placement findings, channel stays `beta`, **never `channel_unsupported`**; unknown channels stay `channel_unsupported`; colliding `policy.channelPlan` overrides (bundleId/profileName/port shared by any two channels, including unused channels) throw `release-provenance/invalid-policy`. 9 tests. Independent w544 `90fbcc25` (merged `8d321586`) PASS **14/14 tests**; focused 176 tests (174 pass, 2 opt-in skipped); pre-fix leaks confirmed (beta `channel_unsupported` → Verified; silent collision acceptance → `invalid-policy`). **Stays PARTIAL with caveat:** still **no runtime build/commit/channel/artifact observation** (health/diagnostics report version 0.1.0 only; no route calls releaseProvenance; a same-version rebuilt binary is indistinguishable); beta is caller-attested only and **no beta artifact is produced** (`scripts/v64-package-helpers.mjs` CHANNELS still exposes stable/development only; `channelPlan("beta")` throws); no beta profile/port/app built or installed; no real signing. **Low W544-F1** older docs/dated evidence snapshots still say beta `channel_unsupported` / stable/development only (not edited here; ledger wording corrected); **Info W544-O1** exported `RELEASE_CHANNEL_PLAN` key order (stable, development, beta vs stable, beta, development elsewhere; cosmetic). |

**Low-only / non-matrix changes (all recorded in ledger §7.2 unless stated):**

| ID | Severity | Before → after | Evidence |
|---|---|---|---|
| `SW-525-F1` | Low | OPEN → **FIXED_VERIFIED** | w538 `8c7a0a47` (merged `53973518`) — Help source v1.4.0 → **v1.4.1**: Context Quality EN+AR body and both examples now say label `Current requirements observed` / value `not observed` with reported count only in the sub-line; old "stays at zero" wording gone; honesty caveat kept. Source **455747 B / `fbe11368d12ed703bb32badf544cd072ea2d0e05bb38dd8a4d9825ee3a4802ad`**, semantic `607cd49e…`. Counts unchanged **26 articles / 18 critical / 127+127 sections / 52 examples**; `reviewed:false`; **18 critical / 0 independent**; benchmark 262 unreviewed; Help gate **RED**. H08 **935/898/37 · 96.04% RED / 102 `?` triggers / 264 specs**; v3-client stays `6430b63c…`; 113 help tests 102 pass / 0 fail / 11 skipped. Independent w545 `921eceac` (merged `46a39cd1`) PASS **9 tests**; v1.4.0→v1.4.1 diff exactly version/reviewNote/CQ bodies/examples; 11-row search parity; H08 unchanged; pre-fix sensitivity; no findings. |
| `W519-F1`, `W519-F2`, `W519-F3` | Low | FIXED (audit caveat) → **FIXED_VERIFIED (independently confirmed)** | Independent w540 `eccd4dae` (merged `ed365f46`) PASS **8 tests**, 145/145 focused provenance, `@shall/shall-product` 1463/1463: **55/55 manifest-inconsistency cases + 60/60 role signing-conflict cases Mismatched**; adapter conflicts flagged (packageInfo 8/8, packageManifest 7/7, attestations 35/35) with no alias collapse; pre-fix leaks reproduced; no residual findings; caller-attested strings only. |
| `W524-O1`, `W524-O2` | Low | FIXED (audit caveat) → **FIXED_VERIFIED (independently confirmed)** | Independent w541 `4b86de6d` (merged `56d2a476`) PASS **15 tests**; **43/43** W524-O1/O2 forgeries accepted by the unfixed `46310499` block are refused **0/43** by the fixed block; w478 fixture + nine coherent real-evaluator scenarios accepted and reconcile; 4-file focused 52/52. |
| `W541-O1` | Low (defense-in-depth) | **new OPEN** | CI `current` is a strict boolean but is not tied to latest-per-workflow: a coherent stale-CI report is accepted after setting `current:false`, clearing the stale evidence/count/summary and `state:"fresh"`; empty CI runs with rebalanced fresh count accepted. Same defense-in-depth trust boundary as the documented digest non-recompute (route recomputes the digest before serving). Not a re-opening of W524-O1. |
| delivery-category tally residual | Low | **pre-existing OPEN residual** | Evaluator `finalizeFreshness` puts `delivery` undated/future rows into evidence arrays/counts, but the browser tally excludes delivery → a real evaluator report with undated/future delivery is rejected `ui/unexpected-shape` (pre-fix and fixed; not caused by w532). |
| `W544-F1` | Low (docs) | **OPEN_DOC** | Older provenance docs (`v7-p010-release-provenance-adapter.md`, `v7-p010-release-provenance-runtime.md`, `v7-p012-update-signing-provenance-gate.md`) and dated evidence snapshots still describe beta as unsupported / `channel_unsupported` / stable-development only. Not edited here (scope is the ledger MD/JSON/test + this report); **the ledger is corrected**. Follow-up: update older live docs; leave dated snapshots as history. |
| `W544-O1` | Info | observation | Exported `RELEASE_CHANNEL_PLAN` key order differs from `RELEASE_CHANNELS`/report echo (cosmetic; key sets/values identical). |
| `SW-542-O1`, `SW-542-O2` | Info | observations | w542 plugin-health wired-route audit: canonical `providers[].connectionId` (`conn_<uuid>`, 41 chars) is `[redacted]` on the wire (key by `providerId`); adapter limitation `{ now }` is scrubbed to `[structured details omitted]`; 2 Info only, no blocking findings. |
| `W543-DL1`, `W543-DL2` | documented limits | re-observed, not new | w543 project-graph wired-route audit: authorized-workspace project→workspace tamper accepted by the trusted anchor; direct project-read share exposes the persisted parent workspace context to a recipient who cannot read that workspace via `accessibleIds`. Server-derived allowlists, not signed claims; same class as w450/w531. |

**Helper wired-route audits (no matrix row, no source edits):**

- **plugin-health w542** `7da2f613` (merged `4fabba9d`) — **13 tests PASS**: real `createApp` + temp SQLite 67 migrations + loopback IdP; owner 200 before `:id`; 40 canonical rows in order (implementation 7/8/25); canonical Verified only `github`; default **5/40 dated 2026-12-21** catalog snapshot, explicit receipts 1/40 and 0/40 honest; auth 401/403, 405 `Allow: GET`, foreign scope 404, no-store; read-only with zero vault/fetch/probe calls. 2 Info only (SW-542-O1/O2).
- **project-graph w543** `54e17381` (merged `fe5e6f37`) — **16 tests / 64 evaluations PASS**: real `createApp` + temp SQLite 67 migrations + loopback owner/observer/non-member/foreign; exact project-`read` gate + trusted server-derived `expectedProjectScope` anchor, direct-share fallback, honest empty graph, 503 corrupt/unavailable, 405, unsafe labels 500, read-only DB/WAL unchanged, no leaks; no new defect; two documented limits re-observed (W543-DL1/DL2).

**High unchanged: 16/8/1** — only open High `W350-R02-RESIDUAL`; partial High = six w350 rows + `W378-G1` + `W378-G2`.
**Medium 38/4/1** — open Medium only `SW-357-F2`; partial Medium = `V10-R02-F07/F09/F10` + `W378-G4`.
**Legacy Low 2/0/0** unchanged.

## 2. Gates retained (verified at 56d2a476)

- **R05 strict faultLab: FAIL** — **3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked,
  40 blocking blockers**; w417 still fail (1/9, 8/31, 23 missing, 46 blockers). Latest pin refresh
  w533 `0742e8df` (merged `1d33c7cd`): **36/36 scoped** (w417 8/8, w434 13/13, w436 6/6, chain 9/9),
  **109/109 related**, **48 fingerprints**; facts/digests unchanged. `faultLab` pure/unwired.
- **R02 / C4 restore: blocked** — exactly **2 `account_manifest_missing`** blockers; w489 is
  design-only (13 owner decisions OD-1…OD-13); isolated-restore service not runtime-wired;
  `W350-R02-RESIDUAL` **OPEN High**.
- **Help: RED** — **18 critical articles pending independent review (0/18)**; `reviewed:false`;
  coverage 27/27 screens · 80/80 actions; benchmark 262 unreviewed. Help source **v1.4.1**
  **455747 B / `fbe11368…`**; **26 articles / 18 critical / 127+127 sections / 52 examples** (unchanged);
  **H08 935 controls / 898 hooked / 37 missing / 96.04% RED, 102 `?` triggers, 264 specs**; v3-client
  `6430b63c…` unchanged; 113 help tests 102 pass / 0 fail / 11 skipped.
  **SW-525-F1 FIXED_VERIFIED** (w538 + independent w545); **W487-F1 content FIXED_VERIFIED** but
  Help gate still RED; **SW-487-F2 fixed** with residual `aria-describedby`→help 0.
- **0 real qualification days** — all windows fixture arithmetic.
- **W378-G2 remains PARTIAL** — owner content-update routes only gated (w484; w495 independent PASS
  8 tests); CLI/direct engine ungated; no production key; no codesign/notarization/Authenticode.
  **W378-G1 remains PARTIAL**.
- **W378-G3 FIXED_VERIFIED** — w517/w519/w526 + independent w540 PASS 8 tests (55/55 manifest +
  60/60 role conflicts Mismatched; adapter conflicts flagged; pre-fix leaks; no new findings).
- **W378-G4 PARTIAL** — beta channel modelled by w539 (`f554281b`, merged `7c7af8c2`) and
  independently validated by w544 (`90fbcc25`, merged `8d321586`; 14 tests PASS; pre-fix leaks);
  runtime build/commit/channel/artifact observation still absent; **v64 packaging stable/development
  only, no beta artifact**. Caveats: W544-F1 (older docs stale-later), W544-O1 Info key order.
- **Wiring:** plugin-health owner route wired by w521 (`d1a7f94b`) and **independently validated
  post-wiring by w542** (`7da2f613`, merged `4fabba9d`; 13 tests PASS; 2 Info SW-542-O1/O2);
  project-graph owner route wired by w531 (`8f6fa92b`) and **independently validated post-wiring by
  w543** (`54e17381`, merged `fe5e6f37`; 16 tests / 64 evaluations PASS; 2 documented limits
  W543-DL1/DL2). `app.js` 16276 lines / 999858 bytes unchanged. `faultLab` pure/unwired.
- **Project Health:** W524-O1/O2 independently validated by w541 (`4b86de6d`, merged `56d2a476`;
  15 tests PASS; 43/43 pre-fix leaks → 0); new Low **W541-O1 OPEN** + pre-existing delivery-category
  tally residual OPEN.
- **5/40 plugins live-verified is a dated catalog-snapshot as of 2026-12-21** — not fresh vendor check.
- **Defaults OFF; no GO.** Boundary facade / w366 G1 remain opt-in; no flag enabled for this evidence.
- **Full suite:** CP-338 at `8309bb6c` (docs `a2c5aaa5`) — 26 workspaces, **4788 tests · 4710 pass ·
  1 fail · 77 skipped**, only failure stale R01 evidence; R01 real-source manifest refreshed at
  `5ff0e8ee` (**6/6**; gate blocked / `valid:false` / 8 blocks; all six effective flags false).
  **No full-suite rerun after w538–w545 at 56d2a476**; the R01 manifest predates those merges
  (help source v1.4.1, releaseProvenance beta).

## 3. Stale-later: w537 validation test (NOT edited here)

`apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` (and the earlier
w490/w498/w505/w511/w530/w535 audit evidence) was refreshed by w537 (`8309bb6c`) to pin the
**`9bc5ccd1` ledger** (10+7 tests; 70 rows 56/11/3; 212 commits / 842 paths verified). This
refresh did **not** edit that test or its audit docs (ownership: w490/w498/w505/w511/w530/w535/w537;
scope is the ledger MD/JSON/test + this report). Running the unchanged validation test against the
refreshed ledger now reports **tests 10 · pass 4 · fail 6**; the failures are the stale snapshot pins
(counts, base ancestry, evidence path/verification counts, FIXED_VERIFIED caveat predicate,
W490-F2 pin, negative controls). This is expected stale-later, not a ledger finding: **a follow-up
validation pin refresh is required** before the independent validation test is green again. It
remains a valid historical record of the `9bc5ccd1` snapshot; do not read its pins as current.

## 4. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Header/metadata to `56d2a476`; headline + matrix reconfigured to 56/12/2; §3 matrix; §4 partial-medium text; new §5.8 (w538–w545 evidence); register rows for W378-G1/G2/G3/G4, W386-V1, SW-382-F1/F2, SW-440-F1..F4, SW-447-F1/F2/F4 updated; §7.1 gates; §7.2 low/section rows; §8–§10 limits/delta. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `56d2a476…`, `previousBaseCommit` `9bc5ccd1…`, branch `…-followup-8`, `asOf` `2026-12-23T14:00:00+04:00`, `refreshTaskId` `SW-546 / P0-12`, `activeWorkstreams` `[]`; W378-G4 → PARTIAL with w539 fix docs/tests, w544 verification docs/tests, commits and caveats; rows and matrix recomputed (56/12/2; High 16/8/1; Medium 38/4/1; Low 2/0/0); new verification docs/tests/commits cited for w540/w541/w542/w543. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins to `56d2a476`, `9bc5ccd1` previous, branch, as-of, refreshTaskId, no other active lane; counts 56/12/2; W378-G4 PARTIAL assertions (w539/w544 docs/tests/commits, 14 tests PASS, runtime observation absent, no beta artifact, W544-F1/W544-O1); W519/W524/SW-525 status assertions; new wave pins; same 7 tests. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-8.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint, or
w490/w498/w505/w511/w530/w535/w537 validation test/audit evidence was edited. No merge, rebase or push.

## 5. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js
# 10 tests · pass 4 · fail 6 — expected stale-later (pins the 9bc5ccd1 ledger); NOT edited here

npm run secret-scan
# secret scan passed: 2072 tracked text files, 0 findings (current tree only), exit 0

git diff --check
# clean
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches JSON and Markdown, the register matches the JSON in order, named open/partial High rows and
caveats are pinned, the w538–w545 facts are pinned, and the derivation does not use the clock.

## 6. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test, the expected-stale validation test and the secret scan.
  It trusts the merged handoffs/tests and records where only fix-commit tests or independent
  validations exist.
- **W378-G4 → PARTIAL, not closed:** beta is a declared caller-attested model only. No runtime
  build/commit/channel/artifact observation exists; no beta artifact/profile/port is built or
  installed (v64 packaging helpers still stable/development only); no real signing.
  **W544-F1 Low OPEN** older docs/dated evidence snapshots remain stale (not edited here);
  **W544-O1 Info** key order only.
- **W541-O1 Low OPEN**: browser CI `current` strict boolean is not tied to latest-per-workflow;
  coherent stale-CI report accepted after flag flip — defense-in-depth; the route recomputes and
  checks the digest before serving. **Pre-existing delivery-category undated/future tally
  over-rejection residual OPEN**. Browser digest non-recompute limit remains. No source fix here.
- **W519-F1/F2/F3 independently confirmed** by w540 (8 tests; 55/55 + 60/60 Mismatched; adapter
  conflicts flagged; pre-fix leaks) — no residual findings in scope; caller-attested strings only,
  no certificate/codesign identity.
- **W524-O1/O2 independently confirmed** by w541 (15 tests; 43/43 pre-fix forgeries → 0).
- **Help gate RED**: 18 critical articles pending independent review (0/18), `reviewed:false`,
  benchmark unreviewed; v1.4.1 is 455747 B / `fbe11368…`; counts 26/18/127+127/52 unchanged; H08
  935/898/37 96.04% RED, 102 triggers, 264 specs. **SW-525-F1 fixed-verified**, **W487-F1 content
  fixed-verified**, still no content review and no Help pass.
- **Wiring audits:** plugin-health w542 PASS 13 tests (2 Info: SW-542-O1 connectionId redacted on
  wire, SW-542-O2 `{now}` limitation scrubbed); project-graph w543 PASS 16 tests (2 documented
  anchor/share limits W543-DL1/DL2 re-observed). No new defect; no source edits.
- **No full-suite rerun at 56d2a476** after w538–w545; CP-338 at `8309bb6c` (4788/4710/1/77, only
  stale R01) is the latest full-suite baseline and predates these merges; R01 manifest at
  `5ff0e8ee` (6/6; gate blocked / valid:false / 8 blocks) also predates them. Only focused tests
  are claimed green at 56d2a476 (ledger 7/7).
- **Ledger-validation test now stale-later** (10 tests · pass 4 · fail 6) — pins the 9bc5ccd1
  ledger; follow-up pin refresh required.
- Active lane list is empty at assignment (`activeWorkstreams: []`): all w538–w545 merged at
  56d2a476; this SW-546 refresh is docs/evidence/test only.
- R05 / R02 / Help / qualification remain blocked as recorded; no gate was promoted and no GO is
  claimed. No merge, rebase or push was performed; the lead is the integrator.
