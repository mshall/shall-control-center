# V10 R01 / SW-404/R01 — real checkout source-to-build manifest evidence

> **Status:** **BUILT · REAL_CHECKOUT_HASHED · FIXTURE_TESTED · BLOCKED — not release-ready, not merged.** New script, tests, handoff and evidence JSON only; no runtime, UI, packaging or source file was edited.
>
> **Branch:** `swarm/v10-r01-real-source-manifest` · **Base:** `8f3202d3` · **Worktree:** `.worktrees/worker-404-source-manifest`
> **Task:** `SW-404/R01` · **Timeline tree:** `tree-5b69afa374319480` (no per-leaf id supplied)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

**Inputs read:** `packages/shall-product/src/sourceToBuildManifest.js` and its tests/API handoff
`docs/implementation/workstreams/v10-r01-source-build-manifest.md`; the package evidence in
`docs/implementation/workstreams/v10-h01-help-package.md` (SW-336),
`docs/implementation/workstreams/v7-p010-release-provenance-adapter.md` (SW-386) and
`docs/implementation/workstreams/v10-r01-package-version-alignment.md` (SW-389); the current
`package.json` / `package-lock.json`, migrations, help source, flag implementation and tracked
source tree.

---

## 1. Scope — four NEW files, nothing else

| File | Change |
|---|---|
| `scripts/build-source-manifest-evidence.mjs` | **NEW** — reads the real clean checkout and assembles/writes validated evidence through the pure manifest API. Exports the builder, writer, evidence schema and limits; CLI `--root/--out/--now/--channel`; `--help`. |
| `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` | **NEW** — 6 tests: synthetic temp git repo (hashes/filters/blocks), dirty/detached refusal, timestamp-only determinism, CLI write/rerun, static no-network/only-git check, committed real evidence revalidation + current-tree re-hash. |
| `docs/implementation/workstreams/v10-r01-real-source-manifest.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` | **NEW** — manifest + validation report + source/help/checkout metadata for the real checkout. |

**Not edited:** no app, runtime, client, package, dependency, lockfile, migration, route, UI, config,
existing script/test/doc or other evidence report. `node_modules/` was installed only to run the
existing suite; it is ignored and untracked. No merge, rebase, push or edit outside this worktree.

---

## 2. What the script reads (real facts only)

Run (defaults to the repo root and the evidence path):

```bash
node scripts/build-source-manifest-evidence.mjs
node scripts/build-source-manifest-evidence.mjs --channel development --now 2026-12-23T10:00:00.000Z
```

| Candidate fact | Actual source read | Notes |
|---|---|---|
| `repo.commit`, `repo.tree`, `repo.branch` | `git rev-parse --verify HEAD^{commit}`, `HEAD^{tree}`, `git branch --show-current` | Full 40/64-hex ids; a detached HEAD or missing branch fails instead of inventing one. |
| `repo.channel` | `--channel` if given, else branch default (`main`/`master` → `stable`, otherwise `development`) | This worktree is on a swarm branch → **development**. The evidence records `channel.basis`, so the classification is explicit, not presented as an installed-bundle observation. |
| `candidate.version` | root `package.json` `version` | **0.1.0** (also the packaged-runtime source of truth per SW-389). `candidate.id`/`build` use the real commit prefix. |
| `runtime`, `toolchain`, `hardware` | `process.version`/`process.versions`, `git --version`, `os.type/release`, CPU/memory | Actual generating host only; not a build-host attestation. |
| `dependencies.packages` | root + workspace `package.json` declarations (`packages/*`, `apps/*`) resolved to `package-lock.json` versions | 29 unique declared dependencies on this tree; conflicts or missing lock entries fail instead of guessing. |
| `dependencies.lock` | `package-lock.json` bytes | `path` + real 64-hex SHA-256. |
| `schemaState` | `packages/shall-store/migrations/*.sql` sorted | Each id/ordinal/SHA-256 from the real file; `head` is the highest ordinal (**0067_v66_schedules.sql** on this tree). |
| `source.files` | `git ls-files -s -z`, hashing regular tracked working-tree bytes | **Tracked only** (untracked excluded), filters `.git/`, `node_modules/` (any depth), `reports/` (generated reports/evidence including this file), skips gitlinks such as `vendor/cezar` and records that in `sourceSelection.skippedNonRegular`. Every entry has repo-relative path, byte size and SHA-256; totals are derived by the API. |
| `helpSource` (evidence metadata) | `docs/help/shall-help.v1.json` | Raw `bytes` + `fileSha256`, plus the pure `helpSourceHash()` logical `sourceHash`, schema/version. The file is also in `source.files` because it is tracked. |
| `effectiveFlags` | ids parsed from current `apps/local-runtime/src/app.js` `v7ReadinessFlags()` | Six ids; asserts the parsed set equals the expected catalog and that relevant `SHALL_*` enabling env guards are unset. All six values are **false** (source-checkout defaults). No runtime/DB/owner-state read; `effectiveFlagsBasis.liveRuntimeObserved:false`. |
| `build.instructions` | Real reproduction commands | Declared, **not executed**: checkout, npm ci, npm test, manifest script, packaging command. |
| `build.builtAt` | none | **null** — no build happened, so no timestamp is invented (`build_timestamp_missing_or_invalid` block). |
| `artifacts` | none | **`[]`** — no DMG/ZIP exists for this source snapshot; no placeholder artifact or hash is made up. |
| `signing` | none observed | `{ mode: "unknown", developerId: null, notarized: null, verified: null }` — unknown is never upgraded to signed. |
| `releaseGates` | Real execution state of this script only | `r01-source-manifest` and `r01-help-source-digest` are `passed` because their actual bytes/hashes were computed; `r01-artifact-freeze`/`r01-build-freeze` are `blocked`; `r01-release-signing`/`r01-test-profile` are `unverified`. No artifact/signing/test pass is manufactured. |

The script delegates all normalization, canonical ordering, digesting, gate computation and
validation to `assembleSourceToBuildManifest` / `validateSourceToBuildManifest`. It refuses to write
when the tracked tree is dirty, the branch is detached, the flag catalog drifted, or the assembled
result is not `blocked` / `releaseReady:false`; it re-checks `validation.digestValid` before writing.

### CLI/API surface

```js
import {
  SOURCE_MANIFEST_EVIDENCE_SCHEMA, // shall.v10-r01.realSourceManifestEvidence.v1
  DEFAULT_EVIDENCE_PATH,            // reports/evidence/v10-r01-real-source-manifest-2026-12-23.json
  HELP_SOURCE_PATH,
  READINESS_FLAG_IDS,
  EVIDENCE_LIMITS,
  defaultChannelForBranch,
  buildSourceManifestEvidence,      // ({root, now, channel, evidenceReference}) -> evidence object
  writeSourceManifestEvidence,      // same + out -> atomically writes pretty JSON + newline
} from './scripts/build-source-manifest-evidence.mjs';
```

`EVIDENCE` wraps `{ schema, kind, title, task, generatedAt, evidenceLabel, manifest, validation,
summary, helpSource, sourceSelection, effectiveFlagsBasis, channel, limits }`. The embedded
`manifest` is the exact `shall.sourceToBuildManifest.v1` output; `validation` is the exact
`shall.sourceToBuildManifest.validation.v1` report (no hand-written pass/block fields). `summary`
only mirrors validator facts (`digestValid:true`, `valid:false`, `gateStatus:"blocked"`,
`releaseReady:false`, counts and block codes).

---

## 3. What the real evidence says

The real evidence is a **source-checkout manifest, not a build or release artifact**. Its expected
state is blocked:

- `validation.digestValid: true`, `manifest.digest === digestSourceToBuildManifest(manifest)`;
  `validation.releaseReady: false`, `validation.gateStatus: "blocked"`, `validation.valid: false`
  because the missing required facts are error findings.
- Blocks include `artifact_missing`, `artifact_missing_for_platform`,
  `build_timestamp_missing_or_invalid`, `signing_state_unknown`, `release_gate_blocked` and
  `release_gate_unverified`.
- `manifest.artifacts` is `[]`; `manifest.signing` is unknown with all three booleans `null`;
  `manifest.build.builtAt` is `null`; only the two digest gates are `passed`.
- `sourceSelection` records the exclusions and the skipped gitlink; `helpSource` records both the
  raw file SHA-256 and the canonical logical help source hash; `effectiveFlagsBasis` makes clear
  that all-false flags are source defaults with no live runtime observation.

This satisfies the requested honest outcome: real source hashes that verify, and a gate that stays
blocked for missing artifacts/signing. It is **not** a release GO, not R01 completion, not R07
independent review and not R08 owner reporting.

Concrete shape on the recorded snapshot: **1,470** regular tracked source files hashed
(**939** tracked `reports/` files excluded; `node_modules/` excluded count 0 because none is
tracked; `vendor/cezar` skipped as a gitlink), **29** resolved workspace dependencies,
**67** migrations with head `0067_v66_schedules`, help source `1.3.0` file bytes **406,425**
with `fileSha256` `18287b96…a3753` and canonical `sourceHash` `d34987c2…30112`, six effective
flags all `false`, and **8** validation findings (**5 error**, **3 pending**, **0 info**;
`digestValid:true`, `valid:false`, `releaseReady:false`). Exact total bytes, the source snapshot
commit/tree and the current manifest digest are in the evidence JSON (and move when this doc or
any other tracked source changes, so an amended doc requires regenerating the evidence).

---

## 4. Verification (commands and results)

| Check | Command | Result |
|---|---|---|
| New evidence tests | `node --test apps/local-runtime/test/v10-r01-real-source-manifest.test.js` | **6 pass / 0 fail** (5 synthetic/static + 1 committed-real-evidence test) |
| Manifest API regressions | `node --test packages/shall-product/test/sourceToBuildManifest.test.js` | included in the full suite below |
| Full workspace suite (source snapshot) | `npm test` | **26 workspace summaries, 3990 tests, 3927 pass, 0 fail, 63 skipped, 0 cancelled, exit 0** |
| Full-suite retries while other workers ran suites | `npm test` (two later runs, same code/doc-only change) | **3926 pass, 1 fail, 63 skipped**: pre-existing `apps/local-runtime/test/v64-owner-migration.test.js` “identity collision…” timed out with `TypeError: fetch failed` / `read ECONNRESET`; this slice does not touch that file, owner migration, IdP or network code |
| Failing existing test in isolation | `node --test --test-name-pattern='identity collision' apps/local-runtime/test/v64-owner-migration.test.js` | **1 pass / 0 fail** (13.3 s), confirming a concurrent-load flake rather than a deterministic regression; re-run `npm test` on a quiet host for a final green receipt |
| Secret scan | `node scripts/secret-scan.mjs` | **passed, 1732 tracked text files, 0 findings (current tree only)** |
| Evidence generation | `node scripts/build-source-manifest-evidence.mjs` | wrote the evidence JSON; stdout summary: `gateStatus:"blocked"`, `releaseReady:false`, `digestValid:true`, `blocks:8` |
| Full-suite side effect | `git status --short` after `npm test` | one unrelated timestamp change in `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted with `git checkout --`; it is not committed and not part of this slice |

The new tests re-hash every real `source.files` entry from the current tracked tree and compare
all non-commit-specific manifest facts (source, help, dependencies, migrations, flags, signing,
artifacts, gates) against a fresh build. They also prove the real manifest digest equals
`digestSourceToBuildManifest(manifest)`, `validateSourceToBuildManifest(manifest)` returns the
committed validation report byte-for-byte, the recorded source commit is HEAD/ancestor with the
recorded tree, the gate is blocked and `releaseReady:false`, `signing` has all-null verified
booleans and `artifacts` is empty. The synthetic repo tests prove tracked-only filtering
(untracked/`.git`/`node_modules`/`reports/` exclusions), real source/help/migration/lock hashes,
dirty/detached refusal, same-clock byte determinism (only timestamp + digest change across clocks),
atomic CLI output with a fixed clock, and no network import/`fetch` with `git` as the only child
process.

**Flake caveat (honest):** the full suite passed completely on its first run after the source/test
doc snapshot. Two later reruns after the report-only/doc evidence update overlapped other workers'
full suites on the shared host; both failed at the same pre-existing owner-migration test with an
HTTP `ECONNRESET` in its loopback IdP path (the only failing test; the new evidence test passed).
That existing test passed on an isolated immediate retry. No source file changed between runs.
This worker did not edit, skip or weaken that test; a clean full-suite receipt on a quiet host is
still recommended for integration.

---

## 5. Limits / remaining work

- **Not merged, not pushed, not independently reviewed.** Lead/integrator owns merge order.
- **No artifact, package, install, launch, codesign, notarization, Gatekeeper or spend was
  performed.** `artifacts[]` is empty and `signing.mode` is `unknown`; Developer ID/notarized/
  verified remain `null`. The evidence is expected to stay blocked until real artifact and signing
  evidence exists.
- **`build.builtAt` is null**: the recorded `build.instructions` are reproduction commands, not
  proof a build ran. A future real build must supply a real timestamp, artifact size/hash and
  signing/notarization evidence; this script must not backfill them.
- **Source selection is intentionally scoped:** git-tracked regular files only, excluding
  `reports/`, `node_modules/` and `.git/`; untracked files and the `vendor/cezar` gitlink are
  skipped and reported. Re-running after any tracked source edit changes the source list/digest.
- **History boundary:** the evidence records `manifest.repo.commit`/`tree` as the clean source
  snapshot it was generated from. The evidence JSON is committed as a report-only follow-up after
  that snapshot; because `reports/` is excluded from `source.files`, its source manifest still
  re-hashes to the final branch tip (only a report file was added). If the merge changes any
  tracked non-report file, regenerate the evidence; do not hand-edit hashes/gates.
- **Effective flags:** all six are the current `v7ReadinessFlags()` source-checkout defaults
  (`false`) with enabling env guards verified unset. This is not a live `/api/v1/v7/readiness`
  snapshot and does not read owner/persisted egress state; an enabled env guard makes the script
  fail rather than claim all-false. A real runtime observation belongs to a separate live check.
- **Channel is a classification, not an installed placement.** This branch defaults to
  `development`; `--channel` can set `stable`/`development`. There is no artifact/channel placement
  claim and no cross-channel packaging result.
- **Determinism is timestamp-scoped:** same checkout + same injected clock gives byte-identical
  evidence; a different clock changes `generatedAt`, `manifest.assembledAt` and the manifest digest
  that commits to it. Other host facts (runtime/toolchain/hardware) are actual but host-specific.
- **Unix-y real tree only on this run:** `vendor/cezar` is a gitlink, skipped; no Windows runtime
  execution was attempted. `testProfile` only names the evidence test and full-suite commands; it
  is not a test receipt, and the script performs zero network calls/builds/spend.
- `validation.valid:false` alongside `digestValid:true` is deliberate and honest: the manifest is
  internally valid but has blocking error findings (missing release facts), so it is not
  releaseReady. Do not read `valid:false` as a digest failure or `digestValid:true` as a pass.

---

## 6. Next

- Integrator: review/merge this four-file slice (suggested after the pure SW-319 manifest slice),
  then confirm the evidence's source hashes revalidate on the integrated tree; regenerate if any
  tracked source changed.
- Release owner: supply genuine signed/notarized artifacts and build facts separately; this
  evidence intentionally stops at blocked.
