# V10 R01 / SW-416/R01 — real checkout source-to-build manifest evidence refresh

> **Status:** **BUILT · REAL_CHECKOUT_HASHED · FIXTURE_TESTED · BLOCKED — not release-ready, not merged.** Refreshes the SW-404/R01 evidence after the SW-401 readiness refactor; the real manifest was regenerated on a clean tracked tree. No runtime/app.js edit.
>
> **Branch:** `swarm/v10-r01-source-manifest-refresh` · **Base:** `3786fe16` (main) · **Worktree:** `.worktrees/worker-416-source-manifest-refresh`
> **Task:** `SW-416/R01` (refresh of `SW-404/R01`) · **Timeline tree:** `tree-5b69afa374319480` (no per-leaf id supplied)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · Apple M5 Pro

---

## 1. Red premise → fix

After SW-401 (`eb4da531`) refactored execution readiness, the SW-404/R01 evidence
slice went red on main even though the runtime change was correct:

| Red premise | Root cause after SW-401 | Fix in this refresh |
|---|---|---|
| `real-source-manifest/readiness-flags-unreadable: v7ReadinessFlags() region was not found in app.js` | the old parser ended its scan at `const v7ReadinessBackupObservation`; SW-401 moved that function into `apps/local-runtime/src/v7ReadinessWiring.js` | the parser now brace-matches the actual `v7ReadinessFlags` function body (strings, template literals and comments are skipped), so no neighbour identifier is used as an end anchor |
| the budget flag id disappeared from the parsed set | SW-401 emits it via `push(v7BudgetReadinessFlag({ ... }))`; its `id` is no longer an inline object literal in app.js | ids are read from inline object literals **plus** the body of a locally imported `push(helper(...))` helper (`v7BudgetReadinessFlag` → `SHALL_V7_BUDGET_ENFORCEMENT`) |
| evidence branch mismatch after merge | evidence was generated on `swarm/v10-r01-real-source-manifest` but the test compared it with whatever branch is checked out (main) | evidence records its real generation branch; only main/master-generated evidence is compared with the current checkout branch. A topic-branch record stays valid when its commit is an ancestor of HEAD |
| the expected six ids were a second hard-coded list | the script duplicated the catalog already exported by the readiness evaluator | the script imports the shared `READINESS_FLAG_IDS` from `packages/shall-product/src/executionReadiness.js` (and re-exports it for the existing test import); a mismatch with the ids actually emitted by app.js throws `readiness-flags-drift` |

Before the fix, on the clean base `3786fe16`: `node --test
apps/local-runtime/test/v10-r01-real-source-manifest.test.js` was **5 pass / 1 fail**
(the real-evidence test stopped at the branch equality), and a direct
`buildSourceManifestEvidence()` call threw `readiness-flags-unreadable` above.

## 2. Scope — four files, no runtime edit

| File | Change |
|---|---|
| `scripts/build-source-manifest-evidence.mjs` | shared `READINESS_FLAG_IDS`; brace-matched `v7ReadinessFlags()` body scanner; helper-emitted flag id resolution; fail-closed `readiness-flags-unreadable`/`readiness-flags-drift`; unchanged dirty-tree/detached/env-guard refusals. |
| `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` | synthetic fixture now mirrors the post-SW-401 shape (local helper emits the budget flag, no `v7ReadinessBackupObservation` anchor); one new drift premise in the existing refusal test; branch assertion only compares main-generated evidence to the current main checkout. Test count stays **6**. |
| `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` | regenerated on the clean tracked tree after the script/test/doc snapshot commit. |
| `docs/implementation/workstreams/v10-r01-real-source-manifest.md` | this refresh handoff. |

**Not edited:** no `apps/local-runtime/src/app.js`, runtime, UI, package, dependency,
lockfile, migration, route, config or other evidence report. No runtime launch, build,
package, install, codesign, notarization, network call or spend. No merge, rebase, push
or edit outside this worktree.

## 3. Generator behaviour after the refresh

- **Dirty tracked tree is refused** before any reading: `git status --porcelain
  --untracked-files=no` must be empty. Verified on the real worktree while only the
  script/test comments were modified: exit `1`, `real-source-manifest/tracked-tree-dirty`.
  A detached HEAD, unreadable flag definition/body/helper and a non-all-false env guard
  still fail closed; the synthetic test also proves a helper emitting a drifted id
  throws `readiness-flags-drift`.
- **Flag discovery follows the real source**: the six ids come from the current
  `v7ReadinessFlags()` body (five inline object literals plus the budget helper's
  body) and are compared sorted to the shared catalog. Source-checkout defaults are
  recorded as `false` with `effectiveFlagsBasis.liveRuntimeObserved:false`; the eight
  relevant `SHALL_*` env guards must be unset (setting any to `1` refuses).
- **Evidence file is excluded correctly**: `reports/` is in `SOURCE_EXCLUDED_PREFIXES`
  and `source.files` has no `reports/` entry. The evidence JSON is therefore written
  after the clean source snapshot commit and committed as a report-only follow-up;
  its own bytes do not change the recorded source hashes. Any later tracked
  non-report edit (including this doc) requires another clean commit + regeneration.
- **Clock/channel**: `--channel development` was explicit and is recorded with
  `channel.basis:"explicit --channel"`; the branch default for this swarm branch is
  also `development`. `--now 2026-12-23T03:54:00.000Z` is explicit and becomes
  `generatedAt` / `manifest.assembledAt` (same checkout + same clock = byte-identical
  evidence; a different clock changes the digest that commits to assembledAt).
- **No overclaim**: artifacts stay empty, signing stays `unknown` (all three booleans
  `null`), `build.builtAt` stays `null`; only the two digest gates (`r01-source-manifest`,
  `r01-help-source-digest`) are `passed`.

## 4. Refreshed real evidence (this snapshot)

| Fact | Value |
|---|---|
| Generation branch / channel | `swarm/v10-r01-source-manifest-refresh` / `development` (explicit) |
| Source snapshot | `manifest.repo.commit` / `manifest.repo.tree` in the evidence JSON (the clean commit that contains the refreshed script, test and this doc; the evidence-only commit follows it) |
| `generatedAt` / `manifest.assembledAt` | `2026-12-23T03:54:00.000Z` |
| Manifest digest | see `manifest.digest` / `summary.manifestDigest` in the evidence JSON (recomputed equals recorded; `digestValid:true`) |
| `source.files` | **1,494** regular tracked files, **48,775,246** bytes; 956 tracked `reports/` files excluded; 0 tracked `node_modules`; gitlink `vendor/cezar` skipped; no untracked file hashed |
| Dependencies / schema | **29** declared workspace dependencies resolved to lock versions; **67** migrations, head `0067_v66_schedules`; help source `1.3.0`, 406,425 bytes, `fileSha256` `18287b96…a3753`, `sourceHash` `d34987c2…30112` |
| Effective flags | six ids, all `false`; `liveRuntimeObserved:false`; env guards checked unset |
| Validation | 8 findings = 5 errors, 3 pending, 0 info; `digestValid:true`, `valid:false`, `gateStatus:"blocked"`, `releaseReady:false`; block codes `artifact_missing`, `artifact_missing_for_platform`, `build_timestamp_missing_or_invalid`, `release_gate_blocked`, `release_gate_unverified`, `signing_state_unknown` |

The JSON is the source of truth for exact digest, commit/tree and counts; the table is
this run's snapshot and moves if any tracked source file changes.

## 5. Verification (commands and results)

| Check | Command | Result |
|---|---|---|
| New scoped evidence tests | `node --test apps/local-runtime/test/v10-r01-real-source-manifest.test.js` | **6 pass / 0 fail** (5 synthetic/static + 1 committed-real-evidence) |
| Synthetic premise after SW-401 shape | same test file, helper-emitted budget flag + no backup anchor | covered by the 6 passes |
| Dirty tracked-tree refusal (real worktree) | `node scripts/build-source-manifest-evidence.mjs --channel development` with only comment edits present | exit 1, `real-source-manifest/tracked-tree-dirty` |
| Evidence generation (final) | `node scripts/build-source-manifest-evidence.mjs --channel development --now 2026-12-23T03:54:00.000Z` | wrote evidence JSON; stdout `digestValid:true`, `gateStatus:"blocked"`, `releaseReady:false`, `blocks:8` |
| Full workspace suite (final slice) | `npm test` | **26 workspace summaries, 4,069 tests, 4,004 pass, 0 fail, 65 skipped, 0 cancelled, exit 0** |
| Secret scan | `node scripts/secret-scan.mjs` | **passed, 1762 tracked text files, 0 findings (current tree only)** |
| Full-suite side effect | `git status --short` after `npm test` | one unrelated tracked timestamp change in `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restored with `git checkout --`; not part of this slice |

The real-evidence test revalidates the embedded manifest digest, deep-equals the recorded
`validation` to `validateSourceToBuildManifest(manifest)`, requires the recorded commit to
exist with its tree and be an ancestor of HEAD, re-hashes every recorded source file
against the current tracked checkout, re-checks all non-commit-specific manifest facts
by a fresh build at HEAD, and asserts the gate stays blocked / not release-ready.
The synthetic test now also proves helper-emitted flag ids are discovered and a changed
helper id fails closed.

**Flake caveat (honest):** the SW-404/R01 handoff recorded intermittent full-suite
`ECONNRESET` failures in the pre-existing `v64-owner-migration` loopback test while other
workers ran suites. This refresh's full suite passed with 0 failures and 0 cancellations;
no test was skipped, edited or weakened.

## 6. Limits / remaining work

- **Not merged, not pushed, not independently reviewed.** Lead/integrator owns merge order.
- **No build/release claim:** no artifact, package, install, launch, codesign,
  notarization, Gatekeeper, network call or spend was performed; `artifacts:[]`,
  `signing.mode:"unknown"`, `build.builtAt:null`, artifacts/build gates blocked.
  Release owner must supply genuine artifact/signing/build facts separately; this
  source manifest must stay blocked and `releaseReady:false`.
- **Branch/channel boundary:** this evidence was generated on the assigned clean swarm
  branch, not on main, and records that real branch with `development`. It makes no
  installed-candidate or channel-placement claim. If the integrator needs main/stable
  evidence, merge this slice first, then on a clean main checkout run
  `node scripts/build-source-manifest-evidence.mjs --channel stable --now <zone-qualified ISO>`
  and commit the regenerated report (it is `reports/`-excluded, so the source manifest
  still hashes the same source). The test only demands branch equality for
  main/master-generated evidence; a topic-branch record remains valid via the
  ancestor/commit/tree checks after merge.
- **History boundary:** the evidence records the clean source snapshot commit/tree it
  was generated from; the evidence JSON is a report-only follow-up commit and changes
  no source hash. If main moved or any tracked non-report file changed (including this
  doc), regenerate — do not hand-edit hashes/gates. `npm test` can touch the unrelated
  `v64-app-bundle-updater` report; restore it before generating or running the
  real-evidence test (which refuses a dirty tracked tree).
- **Effective flags** are the six current `v7ReadinessFlags()` source-checkout defaults
  (`false`) with env guards verified unset; this is **not** a live `/api/v1/v7/readiness`
  observation and does not read owner/persisted egress state or a database. Parser
  discovery is deliberately limited to inline `id:` literals and locally imported
  helper bodies; an unresolvable/extra/missing id fails closed.
- **Determinism is timestamp-scoped:** same checkout + same injected clock gives
  byte-identical evidence; other host facts (runtime/toolchain/hardware) are actual but
  host-specific. `validation.valid:false` with `digestValid:true` means blocking release
  facts are missing, not a digest failure.
- **Unix-y real tree only on this run:** `vendor/cezar` is a gitlink, skipped; no Windows
  runtime execution was attempted. `testProfile` names commands, not a test receipt.

## 7. Next

- Integrator: review/merge this four-file slice; if main moved (or main/stable evidence
  is required), regenerate on clean main as above and re-run the scoped test.
- Release owner: supply genuine signed/notarized artifacts and build facts; this
  evidence intentionally stops at blocked.
