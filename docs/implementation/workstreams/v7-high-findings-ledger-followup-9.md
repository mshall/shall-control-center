# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 939638b0 (SW-557 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-557 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-9`
> **Base / merged main:** `939638b0fd8acd73cee3c23c3766d7a2cbe3a6e8` (`939638b0`)
> **Previous ledger snapshot:** `56d2a476eab514cb857f07230353d52e61617782` (`56d2a476`; 70 rows; SW-546; 56/12/2)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-557 / P0-12 · **As of:** 2026-12-23T15:10:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test; merged round-127 evidence since `56d2a476` (w548–w556); CP-339 context; git history of `939638b0`.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `56d2a476` to
`939638b0`. Every row was re-evaluated against the merged evidence since `56d2a476`.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 8 | 1 | 0 | 0 | 25 |
| Medium | 38 | 4 | 1 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **56** | **12** | **2** | **0** | **0** | **70** |

**No matrix flip at `939638b0`.** The matrix is unchanged from `56d2a476`: 70 rows, **56
FIXED_VERIFIED / 12 PARTIAL / 2 OPEN** (High 16/8/1, Medium 38/4/1, legacy Low 2/0/0). The only
open High is `W350-R02-RESIDUAL`; the only open Medium is `SW-357-F2`. No row added or removed.

**W378-G4 (Medium) stays PARTIAL with a new phase-2 evidence string (not a matrix flip):**

- w549 `122640b9` (merged `eaea4553`) — NEW `apps/local-runtime/src/runtimeBuildInfo.js` and
  server-owned wiring: the release-provenance route can now observe build / commit / channel /
  artifact SHA-256 / package-manifest SHA-256 / buildTime from the fixed
  `<runtimeRoot>/runtime-build-info.json` **or** the trusted `createApp({ runtimeBuildInfo })`
  option (never request query/body/header data). `releaseProvenanceAdapter` maps them into the
  installed+running seed; `releaseRoute` adds a sanitized top-level `observedBuild` (or `null`);
  conflicts become contradictions → `Mismatched`; unknown/path/secret/signing keys are dropped;
  absent/invalid ⇒ `null`, never defaults. `app.js` 16276 lines / **999901 bytes** (999858 → 999901,
  +43). 9 tests.
- w554 `ee4dafa4` (merged `20eadb3f`) — independent **14/14 tests PASS**: whitelist/channels,
  fixed-file only, option authority, source checkout stays `Unknown`/never `Verified`, real
  `createApp` owner route fills running build/commit/channel/artifact/manifest from the trusted
  option, query/header/cookie/body tamper ignored, three channels accepted, conflicts `Mismatched`,
  503 on unobservable root, no write/network/child-process, no producer/signing claim. Found
  **Low W554-F1** (latent adapter-level false `package_manifest_disagreement` when the realistic
  manifest carries `source`/`signing`), **Low W554-F2** (stale core limitation text), **Info
  W554-O1** (nested `packageManifest.sha256` ignored when top-level present).
- w556 `d7bcf5f1` (merged `939638b0`) — fixes **W554-F1** (`manifestClaimsConflict` compares only
  the 7 overlapping whitelisted claim fields; `signing`/`source` never part of the build-info
  compare) and **W554-F2** (the single stale `RELEASE_PROVENANCE_LIMITS` entry refreshed; array
  still 8). 6 tests; focused provenance 225 tests (222 pass, 3 skipped); product 1464/1464.
  **No independent post-fix audit yet.**
- **STILL ABSENT:** no producer emits build-info (`scripts/v64-package-helpers.mjs` CHANNELS still
  stable/development only, `channelPlan("beta")` throws; no beta artifact/profile/port/DMG);
  the build-info is an **unsigned server-owned declaration** (validity is not authenticity); no
  real artifact bytes / install / signing / codesign / notarization / test receipt is verified;
  `channelIsolation` stays Unknown (no executablePath); the route still reports `Unknown` / never
  `Verified` for a source checkout; `observedBuild` is API-visible only (UI not rendered).

**Low-only / non-matrix changes (all recorded in ledger §7.2 unless stated):**

| ID | Severity | Before → after | Evidence |
|---|---|---|---|
| `W541-O1` | Low (defense-in-depth) | OPEN → **FIXED_VERIFIED** | w548 `3181aa43` (merged `b38e336c`) — `v3-client.js` only: CI `current` is tied to latest-per-workflow (exactly one current per workflow, must be latest by ISO observedAt, equal timestamps break by greater run id, null lowest), all seven CI selection counts and `ci_evidence_missing` iff runs empty are tied to the same selection. 4 new tests; 17/17 W541-O1 pre-fix accepts → 0. Independent w553 `3dba3ffb` (merged `bc2f96b3`) PASS **12 tests**; own **59-probe** matrix **59/59 refused by fixed, 49/59 accepted by pre-fix `ac8a380f`**; 14 CI + 11 delivery real-evaluator positives accepted; 600/600 seeded randomized reports. v3-client `1d14cca5…` / 2,526,888 B. |
| delivery-category tally residual | Low | OPEN → **FIXED_VERIFIED** | w548 `3181aa43` (merged `b38e336c`) — the browser tally now counts delivery rows with null observedAt (undated) or observedAt > `report.evaluatedAt` (future) as undated/future only (never fresh/stale), validates each row's observedAt is null or ISO, and ties `delivery.counts.undated/.future` to the rows. 6/6 delivery probes rejected by the fixed checker (4 accepted pre-fix); independently confirmed by **w553** `3dba3ffb` (merged `bc2f96b3`): 11 delivery real-evaluator scenarios accept/reconcile, 13 delivery probes (9 pre-fix leaks), 600/600 randomized. |
| `W553-O1` | Low (defense-in-depth; documented limit re-confirmed) | **new OPEN** | w553: freshness is shape-only, not recomputed from age — a stale CI run (ageHours 50 vs policy 24) can be relabelled `freshness:'fresh'` while staying `current:true` (CI stale counter/audit cleared, `freshEvidenceCount` 4→5) and is accepted; `report.evaluatedAt` is trusted for delivery future classification and not tied to `report.freshness.evaluatedAt`. Same documented limit #2 of SW-548 ("ages are not recomputed from the clock"), not a regression of W541-O1. Suggested hardening: derive fresh/stale from observedAt/ageHours against report.policy + evaluatedAt and require `report.evaluatedAt === report.freshness.evaluatedAt`. |
| `W553-O2` | Info | **new observation** | w553: ancillary CI arrays/outcome counters are not tied to the current selection — emptying `dimensions.ci.latestWorkflowRuns` / `staleRunIds` on a coherent report is accepted (seven selection counts and tally stay right). Pre-existing, out of W541-O1/SW-548 scope. |
| `W554-F1` | Low | OPEN → **FIXED by w556 (fix tests only; no independent post-fix audit yet)** | w554: build-info `packageManifest` claims were compared whole-object against the adapter manifest projection (which includes `signing`/`source`) while `runtimeBuildInfo.js` whitelists only schema, version, build, channel, bundleId, profileName, port → false `package_manifest_disagreement`/Mismatched even when the manifest SHA-256 matched (latent adapter-level; the route does not pass `packageManifestPath`). **w556** `d7bcf5f1` (merged `939638b0`) adds `BUILD_INFO_MANIFEST_CLAIM_FIELDS` + `manifestClaimsConflict()` comparing only the 7 overlapping whitelisted fields; absent field is not a conflict; conflicting overlapping field still `package_manifest_disagreement`/Mismatched. 6 new tests. |
| `W554-F2` | Low (docs/limitation) | OPEN_DOC → **FIXED by w556** | w554: pure evaluator `RELEASE_PROVENANCE_LIMITS` (and the 56d2a476 ledger) still said no runtime route observes build info. **w556** `d7bcf5f1` refreshed the last `RELEASE_PROVENANCE_LIMITS` entry (array still 8): server-owned runtime-build-info observation (trusted createApp option or fixed file) can supply running build/commit/channel/artifact/manifest/build-time, but **no producer emits it**, it is an **unsigned declaration only** that verifies no real artifact bytes/build output/signing/install, unobserved values remain caller attestation, W378-G4 open/partial. Three tests pinning the old wording updated. **Older docs/dated snapshots may still be stale (W544-F1 OPEN_DOC).** This ledger also refreshed. |
| `W554-O1` | Info | **new observation** | w554: a conflicting nested `packageManifest.sha256` is silently ignored when top-level `packageManifestSha256` exists (`raw.packageManifestSha256 ?? manifestRaw?.sha256`; top-level wins). Conflicting nested channel/version/build/placement claims are still validated by the pure evaluator; only the sha alias. Non-blocking hardening note. |
| `W544-F1` | Low (docs) | **OPEN_DOC** (unchanged residual class) | Older provenance docs/dated evidence snapshots still describe beta as unsupported / `channel_unsupported` / stable-development only (not edited here). w556 refreshed the core `RELEASE_PROVENANCE_LIMITS` sentence; **this ledger is corrected**. Follow-up: update live older docs; leave dated snapshots as history. |
| `W544-O1` | Info | observation | Exported `RELEASE_CHANNEL_PLAN` key order (cosmetic; key sets/values identical). |
| `SW-542-O1`, `SW-542-O2` | Info | observations | w542 plugin-health wired-route audit Info only (long `connectionId` redacted on the wire; `{now}` limitation text scrubbed). |
| `W543-DL1`, `W543-DL2` | documented limits | re-observed, not new | w543 project-graph anchor/share limits (authorized-workspace project→workspace tamper accepted; direct project-read share exposes parent workspace context). |

**Round-127 pin refreshes / checkpoint context (no source claim):**

- **w550** `22f405c8` (merged `dce524db`): R05 four evidence JSONs + tests and w543
  `BASE_SOURCE_DIGESTS` refreshed after w549's app.js move (999858 → 999901). 36/36 scoped
  (w417 8/8 · w434 13/13 · w436 6/6 · chain 9/9) + 109/109 related + w543 16/16; 48 fingerprints
  recompute (22 changed, 26 unchanged); facts/digests/mappings/observedAt/counts/verdict unchanged.
- **w551** `96c3312a` (merged `bfcff74b`): help pins after w548 — v3-client `1d14cca5…` /
  2,526,888 B; all 7 inputs current; validation 10 tests (9 pass, 1 opt-in skip); 21 help files
  **122 tests · 111 pass · 0 fail · 11 skip**; H08 **935/898/37 · 96.04% RED**, 102 `?` triggers,
  264 specs unchanged; help source v1.4.1 455747 B / `fbe11368…` unchanged; `reviewed:false`,
  18 critical / 0 independent.
- **w552** `63b331ce` (merged `359bf11a`): ledger validation 10/10 + consistency 7/7 at the
  `56d2a476` ledger; 3 of 11 audit input pins re-pinned (w417/w436/w480 evidence JSON), 8 unchanged.
- **CP-339** `5ef15761` at `6e40b048`: full suite 26 workspace blocks — **4873 tests · 4795 pass ·
  1 fail · 77 skipped** (only stale `v10-r01-real-source-manifest` evidence); R01 manifest
  refreshed at `ac8a380f` (6/6; gate blocked / valid:false / 8 blocks; all six flags false).
  **No full-suite rerun after w548–w556**; w556's full suite was intentionally stopped/skipped
  after a real macOS Keychain prompt.

**High unchanged: 16/8/1** — only open High `W350-R02-RESIDUAL`; partial High = six w350 rows +
`W378-G1` + `W378-G2`.
**Medium 38/4/1** — open Medium only `SW-357-F2`; partial Medium = `V10-R02-F07/F09/F10` + `W378-G4`.
**Legacy Low 2/0/0** unchanged.

## 2. Gates retained (verified at 939638b0)

- **R05 strict faultLab: FAIL** — **3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9
  blocked, 40 blocking blockers**; w417 still fail (1/9, 8/31, 23 missing, 46 blockers). Latest pin
  refresh w550 `22f405c8` (merged `dce524db`) after w549's app.js 999901: **36/36 scoped + 109/109
  related** tests + w543 16/16, **48 fingerprints** recompute, facts/digests unchanged. w552
  re-pinned the ledger-validation audit inputs. `faultLab` pure/unwired.
- **R02 / C4 restore: blocked** — exactly **2 `account_manifest_missing`** blockers; w489 is
  design-only (13 owner decisions OD-1…OD-13); isolated-restore service not runtime-wired;
  `W350-R02-RESIDUAL` **OPEN High**.
- **Help: RED** — **18 critical articles pending independent review (0/18)**; `reviewed:false`;
  coverage 27/27 screens · 80/80 actions; benchmark 262 unreviewed. Help source **v1.4.1**
  **455747 B / `fbe11368…`**; **26 articles / 18 critical / 127+127 sections / 52 examples**;
  **H08 935 controls / 898 hooked / 37 missing / 96.04% RED, 102 `?` triggers, 264 specs**;
  v3-client `1d14cca5…` / 2,526,888 B (after w548, re-pinned by w551); **122 help tests 111 pass /
  0 fail / 11 skip**. **SW-525-F1 FIXED_VERIFIED** (w538 + independent w545); **W487-F1 content
  FIXED_VERIFIED** but Help gate still RED; **SW-487-F2 fixed** with residual
  `aria-describedby`→help 0.
- **0 real qualification days** — all windows fixture arithmetic.
- **W378-G2 remains PARTIAL** — owner content-update routes only gated (w484; w495 independent PASS
  8 tests); CLI/direct engine ungated; no production key; no codesign/notarization/Authenticode.
  **W378-G1 remains PARTIAL.**
- **W378-G3 FIXED_VERIFIED** — w517/w519/w526 + independent w540 PASS 8 tests.
- **W378-G4 PARTIAL** — beta channel modelled by w539 + independent w544; phase-2 runtime build
  observation by w549 (`122640b9`, merged `eaea4553`) + independent w554 (`ee4dafa4`, merged
  `20eadb3f`; PASS 14 tests) + w556 low fixes (`d7bcf5f1`, merged `939638b0`; 6 tests). **No
  producer, unsigned declaration only, no real artifact/install/signing, beta packaging absent,
  route still Unknown/never Verified.** Caveats: W544-F1 older docs stale, W544-O1 Info key order,
  W554-O1 Info nested sha precedence; W554-F1/F2 fixed by w556 (no independent post-fix audit).
- **Project Health:** W541-O1 + delivery tally residual fixed by w548 + independently confirmed by
  w553 (`3dba3ffb`, merged `bc2f96b3`; 12 tests PASS; 59/59 forged refused vs 49/59 pre-fix); new
  Low **W553-O1 OPEN** (freshness enum shape-only; age not recomputed against policy; evaluatedAt
  trusted), Info W553-O2 (ancillary CI arrays untied).
- **Wiring:** plugin-health owner route wired by w521 (`d1a7f94b`) and independently validated
  post-wiring by w542 (13 tests PASS; 2 Info SW-542-O1/O2); project-graph owner route wired by w531
  (`8f6fa92b`) and independently validated post-wiring by w543 (16 tests / 64 evaluations PASS; 2
  documented limits W543-DL1/DL2). `app.js` 16276 lines / **999901 bytes** after w549.
  `faultLab` pure/unwired.
- **5/40 plugins live-verified is a dated catalog-snapshot as of 2026-12-21** — not fresh vendor check.
- **Defaults OFF; no GO.** Boundary facade / w366 G1 remain opt-in; no flag enabled for this evidence.
- **Full suite:** CP-339 at `6e40b048` (docs `5ef15761`) — 26 workspaces, **4873 tests · 4795 pass
  · 1 fail · 77 skipped**, only failure stale R01 evidence; R01 real-source manifest refreshed at
  `ac8a380f` (**6/6**; gate blocked / `valid:false` / 8 blocks; all six flags false). **No
  full-suite rerun after w548–w556 at 939638b0**; w556 full suite skipped to avoid a real macOS
  Keychain prompt. Only focused tests are claimed green at 939638b0 (ledger 7/7).

## 3. Stale-later: w552 validation test (NOT edited here)

`apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` (and the w490/w498/w505/w511/
w530/w535/w537/w547/w552 audit evidence) was refreshed by w552 (`359bf11a`) to pin the
**`56d2a476` ledger** (10/10 validation + 7/7 consistency, read before this refresh). This refresh
did **not** edit that test or its audit docs (scope is the ledger MD/JSON/test + this report).
Running the unchanged validation test against the refreshed ledger now reports **tests 10 ·
pass 4 · fail 6**; the failures are the stale snapshot pins (counts, base ancestry, evidence
path/verification counts, FIXED_VERIFIED caveat predicate, W490-F2 pin, negative controls). This
is expected stale-later, not a ledger finding: **a follow-up validation pin refresh is required**
before that test is green again. It remains a valid historical record of the `56d2a476` snapshot;
do not read its pins as current.

## 4. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Header/metadata to `939638b0`; headline + matrix kept at 56/12/2 with no flip; §1/§2/§4 (G4 runtime observation; W541-O1 fixed; new lows); new §5.9 (w548–w556 evidence); rebuilt register rows for W378-G1/G2/G3/G4 and SW-447-F1/F2/F4; §7.1 gate table (R05 w550/w552 pins, Help v3-client 1d14cca5, CP-339 baseline, Project Health, Release provenance G4, Active lanes 939638b0); §7.2 low table (W541-O1 + delivery residual FIXED_VERIFIED, new W553-O1/O2, W554-F1/F2/O1, W544-F1 update); §8–§10 verify/limits/delta. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `939638b0…`, `previousBaseCommit` `56d2a476…`, branch `…-followup-9`, `asOf` `2026-12-23T15:10:00+04:00`, `refreshTaskId` `SW-557 / P0-12`, `activeWorkstreams` `[]`; W378-G4 PARTIAL evidence adds w549 fix doc/test/commit + w554/w556 verdicts/sources and caveats; SW-447-F1/F2/F4 limitations/notes cite w548 + w553 + W553-O1/O2; W378-G1/G2/G3 G4 sentences refreshed; matrix unchanged (70 rows, 56/12/2; High 16/8/1, Medium 38/4/1, Low 2/0/0). |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins to `939638b0`, previous `56d2a476`, branch `…-followup-9`, as-of `15:10`, refreshTaskId SW-557, no other active lane; counts 56/12/2 unchanged; W378-G4 phase-2 pins (w539+w549 fixWorkstream, w549 122640b9 / eaea4553, w554 ee4dafa4 / 20eadb3f, w556 d7bcf5f1 / 939638b0, 9/14/6 tests, no producer, unsigned, never Verified, W554-F1/F2/O1); SW-447 rows pins for W541-O1/w548/w553 fixes and W553-O1/O2; round-127 markdown pins; same 7 tests. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-9.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint, or
w490/w498/w505/w511/w530/w535/w537/w547/w552 validation test/audit evidence was edited. No merge,
rebase or push.

## 5. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js
# 10 tests · pass 4 · fail 6 — expected stale-later (pins the 56d2a476 ledger); NOT edited here

npm run secret-scan
# see §5.1 result recorded below

git diff --check
# clean
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches JSON and Markdown, the register matches the JSON in order, named open/partial High rows and
caveats are pinned, the round-127 w548–w556 facts are pinned, and the derivation does not use the
clock.

### 5.1 Secret scan / working tree

`node scripts/secret-scan.mjs` after staging the four scope files: **passed — 2090 tracked text
files · 0 findings (current tree only)** (exit 0). `git diff --check` clean; only the four scope
files changed, all staged. The focused ledger test was rerun after the last content edit:
**7 tests · 7 pass · 0 fail**.

## 6. Limits

- Docs/evidence verification only: no independent audit, full product suite or Chromium run was
  re-run by this refresh beyond the focused static ledger test, the expected-stale validation test
  and the secret scan. It trusts the merged handoffs/tests and records where only fix-commit tests
  or independent validations exist.
- **W378-G4 stays PARTIAL, not closed:** the w549/w554 runtime build observation is a server-owned
  **unsigned declaration**, there is **no producer** (v64 packaging helpers still
  stable/development only), no beta artifact/profile/port built or installed, no real
  signing/notarization/install proof, and the route stays Unknown/never Verified for a source
  checkout. W556 fixes are its own 6 tests with no independent post-fix audit yet. **W544-F1 Low
  OPEN_DOC** older docs/dated evidence snapshots remain stale; **W554-O1 Info** sha precedence.
- **W553-O1 Low OPEN** (freshness enum shape-only; age not recomputed against policy;
  evaluatedAt trusted); **W553-O2 Info** ancillary CI arrays untied; browser digest still not
  recomputed (route does); W541-O1 and the delivery tally residual are fixed-verified (w548 +
  independent w553).
- **W554-F1/F2 fixed by w556 (fix tests only; no independent post-fix audit yet).**
- **Help gate RED**: 18 critical articles pending independent review (0/18), `reviewed:false`,
  benchmark unreviewed; v1.4.1 455747 B / `fbe11368…`; counts 26/18/127+127/52 unchanged; H08
  935/898/37 96.04% RED, 102 triggers, 264 specs; v3-client `1d14cca5…`; 122 help tests 111 pass /
  0 fail / 11 skip. No content review and no Help pass.
- **No full-suite rerun at 939638b0** after w548–w556; CP-339 at `6e40b048`
  (4873/4795/1/77, only stale R01) is the latest full-suite baseline and predates these merges;
  R01 manifest at `ac8a380f` (6/6; gate blocked / valid:false / 8 blocks) also predates them.
  w556 full suite was intentionally skipped after a real macOS Keychain prompt.
- **Ledger-validation test now stale-later** (10 tests · pass 4 · fail 6) — pins the 56d2a476
  ledger; follow-up pin refresh required.
- Active lane list is empty at assignment (`activeWorkstreams: []`): all w548–w556 merged at
  939638b0; this SW-557 refresh is docs/evidence/test only.
- R05 / R02 / Help / qualification remain blocked as recorded; no gate was promoted and no GO is
  claimed. No merge, rebase or push was performed; the lead is the integrator.
