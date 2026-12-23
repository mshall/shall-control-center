# V7.1 P0-10 / G1 — release-provenance observation adapter

**Status:** **BUILT · FIXTURE_TESTED — read-only adapter only, NOT WIRED.** New tests **17/17 pass**; related provenance/help/runtime suites **49/49 pass**; full workspace suite and secret scan results are recorded in §5. **No source, route, UI, package or schema file was modified.**
**Branch:** `swarm/v7-p010-release-provenance-adapter` · **Base:** `3c1b20a` (`3c1b20ae7e9f1f24330c7bfdcaddb2c599c37e08`)
**Worktree:** `.worktrees/worker-386-release-adapter` · **Task:** `SW-386/P0-10/R01` · **Timeline:** `tree-5b69afa374319480` (no per-leaf id supplied)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

**Governing files read:** `packages/shall-product/src/releaseProvenance.js`,
`docs/implementation/workstreams/v71-p010-release-provenance.md`,
`docs/implementation/workstreams/v7-p010-release-provenance-runtime.md` (W378),
`reports/evidence/v7-p010-release-provenance-runtime-2026-12-23.json`,
`apps/local-runtime/src/helpPackagedProvenance.js`,
`apps/local-runtime/src/readinessRuntime.js`,
`packages/shall-product/src/executionReadiness.js`,
`packages/shall-product/src/runtimeDiagnostics.js`,
`apps/local-runtime/src/app.js` (health, readiness, diagnostics, updates routes),
`scripts/v64-package-helpers.mjs`, `scripts/shall-updates.mjs`,
`apps/local-runtime/src/updateCenter.js`, `scripts/shall.mjs`, `package.json`.

> **Evidence label:** FIXTURE_TESTED adapter slice. Temp-only synthetic packaged
> layouts (real help payload built by `scripts/build-help-bundle.mjs`, synthetic
> package-info / package-manifest bytes, synthetic route payloads and caller
> attestations). No real installed app, codesign, notarytool, Gatekeeper,
> network, SQLite, migration, owner data or secret was touched. `Verified` is
> reachable only with complete synthetic caller attestations; runtime
> observations of the current source checkout stay **Unknown**.

## 1. Scope (exactly three NEW files)

| File | Content |
|---|---|
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | **NEW** — read-only observation collector + pure input mapper + evaluator convenience function, whitelists, limitations, error codes |
| `apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js` | **NEW** — 17 synthetic `node:test` tests (packaged/adhoc/unsigned/stale/mismatch/channel, read-only, content-free) |
| `docs/implementation/workstreams/v7-p010-release-provenance-adapter.md` | **NEW** — this handoff |

No `app.js`, route, migration/schema, `index.js`, UI/client, package manifest,
dependency, `releaseProvenance.js`, `helpPackagedProvenance.js` or `shall-updates.mjs`
was modified. `app.js` does not import the adapter yet (asserted in the test).
No merge, rebase, push or edit outside the worktree.

## 2. What the adapter observes — and what it refuses to invent

| Fact | Source actually read | Evaluator target |
|---|---|---|
| package version | `<runtimeRoot>/package.json` `version` | version-consistency facts + fallback seed |
| CLI semver | `<runtimeRoot>/scripts/shall.mjs` `export const VERSION` literal | version-consistency facts |
| packaged help metadata | `<runtimeRoot>/help/help-package.json` via `inspectHelpPackagingProvenance` (metadata + source + bundle bytes/hashes) | `runtimeKind` only; **not** a signature or release approval |
| package-info | `<app>/Contents/Resources/package-info.json` (only when runtimeRoot is `.../Resources/runtime`, or an explicit server-side path) | version/build/commit/channel/placement/signing/source fields |
| package manifest | optional explicit `packageManifestPath`; bytes SHA-256 is computed read-only | `packageManifestSha256`, compact `packageManifest` claims, `artifactSha256` (`dmg.sha256` claim) |
| health | caller-supplied `GET /api/v1/health` body | running.version; observation time |
| diagnostics | caller-supplied `GET /api/v1/runtime/diagnostics` report | database migration count, runtime/package semver, bundle status (facts) |
| readiness | caller-supplied `GET /api/v1/v7/readiness` result | `effectiveFlags` (`provenance[].effectiveValue` only) |
| channel settings | explicit caller observation | channel placement (`bundleId`/`profileName`/`port`) |
| update status | caller-supplied `GET /api/v1/updates/status` body | **facts only** in `observations.updateStatus` |
| backup receipts | caller-supplied receipt object(s) | **facts only** in `observations.backupReceipts` |
| artifact hash | explicit `artifactSha256` option, else manifest `dmg.sha256` | `artifactSha256` |
| executable path | explicit `executablePath` only | installed/running `executablePath` (Dock recommendation) |
| test receipt / tested / available / dock pin | explicit `attestations` only | passthrough into evaluator input after whitelist |

**Never copied** into the evaluator input: `observations.updateStatus`,
`observations.backupReceipts`, help metadata, health `dataDir`/extras,
diagnostic summary/findings text, readiness detail, package-manifest file list
or inventories, arbitrary payload keys. They remain facts/provenance only.

**Source checkout:** no packaged help metadata and no packaged `package-info.json`
→ `runtimeKind: 'source-checkout'`; there is no installed record, no test receipt
and no `available`/`tested` record. Running route facts (version, effective
flags, database migration, `observedAt`) are still mapped, but all of build,
commit, channel, artifact hash, package-manifest hash and signing stay absent.
The evaluator returns `Unknown` (`observation_missing` + `candidate_incomplete`)
and `verified:false`.

**Tampered / missing packaged help metadata:** every packaging artifact present
but help verification failed → `runtimeKind: 'unverified-package'`; the mapper
adds contradiction `help_packaging_unverified`, so the adapter's effective
verdict can never be Verified even if the pure evaluator sees complete roles.

## 3. Public API

```js
import {
  RELEASE_PROVENANCE_ADAPTER_SCHEMA,                     // 'shall.releaseProvenanceAdapter.v1'
  RELEASE_PROVENANCE_ADAPTER_VERSION,                    // 1
  RELEASE_PROVENANCE_ADAPTER_OBSERVATIONS_SCHEMA,        // 'shall.releaseProvenanceAdapter.observations.v1'
  RELEASE_PROVENANCE_ADAPTER_RUNTIME_KINDS,              // ['packaged','unverified-package','source-checkout']
  RELEASE_PROVENANCE_ADAPTER_DEFAULT_RUNTIME_ROOT,       // repo root, or Contents/Resources/runtime when packaged
  RELEASE_PROVENANCE_ADAPTER_HELP_METADATA_RELATIVE_PATH,// 'help/help-package.json'
  RELEASE_PROVENANCE_ADAPTER_PACKAGE_MANIFEST_RELATIVE_PATH, // 'package-manifest.json'
  RELEASE_PROVENANCE_ADAPTER_IDENTITY_FIELDS,            // evaluator identity field names
  RELEASE_PROVENANCE_ADAPTER_CANDIDATE_FIELDS,           // whitelisted attestation candidate fields
  RELEASE_PROVENANCE_ADAPTER_LIMITATIONS,                // frozen limitations
  RELEASE_PROVENANCE_ADAPTER_ERROR_CODES,
  ReleaseProvenanceAdapterError,                         // .name, .code = 'release_provenance_adapter/...'
  collectReleaseProvenanceObservations,                  // (options) -> frozen observations
  mapReleaseProvenanceInput,                             // (observations, options?) -> frozen mapped input
  evaluateReleaseProvenanceFromObservations,             // (observations, options?) -> frozen mapped + report + effective verdict
} from './apps/local-runtime/src/releaseProvenanceAdapter.js';
```

### 3.1 Collection

```js
collectReleaseProvenanceObservations({
  now,                  // REQUIRED: epoch ms | Date | zone-qualified ISO-8601 (no wall-clock fallback)
  runtimeRoot,          // optional; defaults to this module's repo/runtime root
  helpMetadataPath,     // optional explicit metadata path (server-derived only)
  packageInfoPath,      // optional (defaults to <app>/Contents/Resources/package-info.json only in packaged layout)
  packageManifestPath,  // optional explicit package-manifest.json path
  artifactSha256,       // optional explicit 64-hex hash of the exact artifact
  health,               // optional GET /api/v1/health body
  diagnostics,          // optional evaluated /api/v1/runtime/diagnostics report
  readiness,            // optional /api/v1/v7/readiness result ({readiness} or the inner report)
  updateStatus,         // optional /api/v1/updates/status body (facts only)
  backupReceipts,       // optional receipt object or array (facts only; missing optional)
  channelSettings,      // optional { channel, appName?, bundleId?, profileName?, port? }
  executablePath,       // optional exact installed/running executable path
  attestations,         // optional { installed?, running?, available?, tested?, testReceipt?, dockPin? }
} = {}) -> deeply frozen observations
```

`observations` shape (all fields whitelisted/normalised; no buffers, no raw payloads):

```
schema, version, capturedAt, runtimeKind,
runtime { root, packageJsonPresent, packageJsonVersion, cliPresent, cliVersion },
help { metadataPresent, packaged, reason, problems[], metadataSha256, sourceSha256, bundleSha256, exportDigest },
packageInfo | null, packageManifest | null, packageManifestSha256 | null,
artifact { sha256 | null, manifestDmgSha256 | null },
health | null, diagnostics | null, readiness | null,
updateStatus | null, backupReceipts[], channelSettings | null, executablePath | null,
attestations | null
```

`runtime.help.packaged` is `true` only when `inspectHelpPackagingProvenance`
reports `packaged && verified`. This proves only that the help metadata agrees
with the source and bundle bytes on the same filesystem; it is an integrity
check, not a signature, notarization, installed-app attestation or release GO.

### 3.2 Mapping + evaluation

```js
const mapped = mapReleaseProvenanceInput(observations, { now?, policy? });
// {
//   schema, version, readOnly: true, runtimeKind, capturedAt, evaluatedAt,
//   input,                    // exactly evaluateReleaseProvenance input: {now, installed?, running?, available?, tested?, testReceipt?, dockPin?, policy?}
//   contradictions: [{code, ...}],
//   missing: { records: [...], fields: { installed?: [...], ... } },
//   limitations: [...]
// }

const ev = evaluateReleaseProvenanceFromObservations(observations, { now?, policy? });
// mapped fields + report (unmodified evaluateReleaseProvenance result) + status + verified
```

Both return deeply frozen output and never mutate `observations` or inputs.
`now` (and the evaluator clock) is always the injected value or
`observations.capturedAt`; the module never calls `Date.now`/`new Date()`/read
the ambient clock. `policy` is passed through unchanged to the pure evaluator
(the core validates it and throws `ReleaseProvenanceError` on invalid policy).

**Effective verdict.** `ev.status` / `ev.verified` are authoritative. `ev.report`
is the unmodified pure-evaluator result and cannot see contradictions that the
adapter itself observed (e.g. `package.json` vs `package-info` version
disagreement). When `ev.contradictions` is non-empty, the adapter caps the
effective `status` at `Mismatched` (worst of the core status and `Mismatched`)
and forces `verified:false`. Consumers must display the top-level fields.

**Contradiction codes:** `version_disagreement`, `signing_claim_conflict`
(field), `source_state_conflict`, `channel_settings_channel_mismatch`,
`artifact_hash_disagreement`, `attestation_conflict` (role + field),
`help_packaging_unverified`.

**Missing shape.** `missing.records` lists absent roles from
`installed/running/available/tested/testReceipt`; `missing.fields.<role>` lists
absent/incomplete identity fields from `version, build, commit, channel,
artifactSha256, packageManifestSha256, databaseMigrationVersion,
effectiveFlags, signing`.

### 3.3 Mapping details that keep honesty

- `installed.version` ← `package-info.version` (else manifest version);
  `running.version` ← `health.version` (else diagnostics `observedRuntime`).
  All observed version strings (`package.json`, CLI `VERSION`, health,
  diagnostics runtime/package, package-info, package-manifest) are compared; any
  disagreement adds `version_disagreement`. The evaluator then also sees the
  installed/running identity difference.
- `build`, `commit`, `channel`, `bundleId`, `profileName`, `port` come from
  package-info / package-manifest, with `channelSettings` overriding placement
  fields and adding `channel_settings_channel_mismatch` when their channel
  disagrees with the packaged channel.
- `packageManifest` passed to the evaluator is a compact claims subset
  (`schema, version, build, channel, bundleId, profileName, port, signing,
  source`), never the file inventory; `packageManifestSha256` is the real
  SHA-256 of the manifest bytes read. `artifactSha256` is only an explicit
  observation or the manifest's `dmg.sha256` claim (the adapter does not hash
  an app tree or re-hash a DMG; disagreement is a contradiction).
- `databaseMigrationVersion` ← `diagnostics.checks[database].details.migrationHead`
  (the `schema_migrations.version` head the route reads from the applied
  migration list); `databaseMigrationCount` ←
  `diagnostics.checks[database].details.migrations` as a number. The applied-row
  count is **not** a migration version: post-0069 the DB has 68 rows and head
  `0069_v10_account_security` (0068 is unused), and the two facts compare
  separately. A diagnostics payload with only a count records
  `databaseMigrationCount` and leaves the head missing → Unknown.
  `details.migrations` may also be the applied-version array: its length is the
  count and its last string is the head. `effectiveFlags` ← boolean
  `provenance[].effectiveValue` entries
  (a non-boolean becomes `null` → evaluator `effective_flag_unknown`). Missing
  readiness leaves effective flags omitted, never `{}` as "complete".
- `signing` ← package-info `signing/developerId/notarized` and package-manifest
  `signing.mode/developerId/notarized` plus `verification.codesignVerified`
  (manifest preferred; conflicts become `signing_claim_conflict`). The adapter
  runs no codesign/notarytool/Gatekeeper and has no Developer ID team identity.
  Missing verification/notarization stays `null` → Unknown/Limited.
- `source.dirty` ← package-info `sourceTrackedDirty` / manifest
  `source.trackedDirty`; `builtAt` ← manifest `generatedAt`; `observedAt` for
  installed = `capturedAt`, for running = earliest of `health.time`,
  `diagnostics.capturedAt`, `readiness.evaluatedAt` (else `capturedAt`).
- `attestations` may only add missing candidate fields. An attestation that
  contradicts an observed value records `attestation_conflict` and the
  conflicted field is removed (left unknown), never silently adopted. A
  `databaseMigrationVersion` attestation may carry the manifest `.sql` suffix:
  the canonical head (suffix stripped, case-folded) is compared with the
  observed head. Attestations may also carry `databaseMigrationCount`.
- `available`, `tested`, `testReceipt`, `dockPin` are never derived from
  update status, backup receipts, health, diagnostics or package metadata.
  Absent → `observation_missing`/`test_receipt_missing` → never Verified.
- `updateStatus` / `backupReceipts` are reported as facts (version, channel,
  revision, backupId, previousVersion, counts, backup ids/fromVersion/bytes …)
  but never enter the evaluator input.

## 4. Honest outcomes of the synthetic scenarios

| Scenario (new tests) | Adapter result |
|---|---|
| repo source checkout, no route facts | `runtimeKind source-checkout`, no installed record, **Unknown**, verified false |
| source checkout + health/readiness/diagnostics facts | running record complete only for version/flags/migration; missing build/commit/channel/artifact/manifest/signing → **Unknown**; `candidate_incomplete`, `signing_state_unknown`, `source_state_unknown` |
| synthetic packaged **ad-hoc** (verified help metadata + matching roles) | **Limited** (`signing_ad_hoc`), verified false; identity Verified |
| synthetic packaged **Developer ID + notarized + codesignVerified** | no-attestation → Unknown; **with explicit exact-candidate tested/available/passed receipt/dockPin** → **Verified**, all nine checks Verified |
| synthetic **unsigned** package | **Blocked** (`signing_unsigned`) |
| stale observations (evaluate 6 min later) / stale receipt (8 days) | **Unknown** (`observation_stale` / `test_receipt_stale`) |
| `package-info.version` vs `health.version` mismatch | **Mismatched** `installed_running_mismatch` + `version_disagreement` |
| package-manifest version claim disagrees | **Mismatched** `manifest_version_mismatch` |
| `package.json`/CLI version disagrees while core roles agree | core report Verified; adapter **Mismatched**, verified false via `version_disagreement` |
| stable package with Development placement | **Mismatched** bundle/profile/port channel mismatches |
| beta channel | **Mismatched** `channel_unsupported` (core models stable|development only) |
| tampered help metadata | `unverified-package`, `help_packaging_unverified`, verified false (even if core report is Verified) |
| update status + backup receipt present, no attestations | facts only; available/tested null, testReceipt absent → not Verified |
| missing signing / missing notarization | **Unknown** (`signing_state_unknown` / `signing_notarization_unknown`); missing signing noted |
| attestation contradicts observed version | `attestation_conflict`; field left unknown; verified false |

**Adapter-discovered packaging fact (not changed in this slice):**
`scripts/v64-package-helpers.mjs` writes `package-info.json` /
`package-manifest.json` version = the packaging `plan.version` (default `3.1.0`),
but `copyRuntimePayload` copies the repo `package.json` unchanged and
`runtimeHealthIdentity` / `scripts/shall.mjs` keep `0.1.0`. With the current
defaults a real packaged run would therefore map `installed.version` 3.1.0 vs
`running.version` 0.1.0 → `version_disagreement` / `installed_running_mismatch`
(Mismatched) until packaging passes `--version` matching the runtime's own
semver or rewrites all version sources. This is honest detection, not a fix and
not a release defect claim beyond the observed code.

## 5. Tests and commands

All tests are synthetic and temp-only (`t.after` removes every temp dir; the
help payload is built once into a temp template and copied per fixture).

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js
# 17 tests, 17 pass, 0 fail, 0 skipped (exit 0), ~10.6 s

node --test --test-reporter=spec \
  packages/shall-product/test/releaseProvenance.test.js \
  apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js
# 49 tests, 49 pass, 0 fail, 0 skipped (exit 0)

npm test
# 26 workspace summaries, 3853 tests, 3792 pass, 0 fail, 61 skipped, 0 cancelled, exit 0

npm run secret-scan
# secret scan passed: 1687 tracked text files, 0 findings (current tree only)

# Full-suite side effect on reports/evidence/v64-app-bundle-updater-2026-12-22.json
# was reverted with `git checkout --`; the committed diff is exactly the three NEW files.

git diff --stat 3c1b20a..HEAD --  # (before commit: git status --short shows only 3 NEW files)
```

Test coverage in `v7-p010-release-provenance-adapter.test.js` (17 tests):
source-checkout silence; source-checkout route facts still Unknown; packaged
ad-hoc Limited; packaged Developer ID+notarized Verified via explicit complete
attestations; unsigned Blocked; stale observation + stale receipt; installed vs
running version mismatch; manifest version mismatch; package.json/CLI-only
contradiction capped at Mismatched; wrong channel placement + beta; tampered
help metadata; update-status/backup-receipt facts-only; missing signing +
missing notarization; attestation conflict; read-only (tree digest, payload
deep-equality, no freeze of caller objects, frozen output, static source scan,
app.js not wired); content-free sentinel (raw payloads, prose, paths, file
lists, inventories and extra keys never appear); validation/determinism/freeze
(bad clock errors, capturedAt fallback, identical JSON).

Static checks in the read-only test: adapter source has no
`writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|`
`createWriteStream|child_process|node:sqlite|node:http|node:net|Date.now|`
`new Date()|Math.random|fetch(`; `app.js` does not contain
`releaseProvenanceAdapter`.

## 6. Limits / explicitly not claimed

- **Not wired to the runtime.** No route, UI, About/Diagnostics panel, schema,
  package export or app.js import exists in this slice. G1 is still open; this
  adapter is the collector/mapper step only.
- **Source checkout can never be Verified** and currently has no installed
  candidate, no build/commit/channel/artifact hash/signing, no test receipt:
  evaluation is Unknown. `Verified` in the tests comes only from synthetic
  package metadata plus complete synthetic caller attestations.
- **Help packaged verification is integrity, not signing.** It compares files
  on the same filesystem; a local writer who rewrites both can still make them
  agree. It is not a Developer ID, notarization, Gatekeeper or release GO.
- **Signing claims are metadata/attestation only.** No codesign/notarytool/
  Gatekeeper invocation, no signer/team identity (G3), no Windows Authenticode.
  `verification.codesignVerified` in the manifest is read as the supplied
  verification attestation.
- **Hashes:** `packageManifestSha256` is a real read-only hash of the manifest
  bytes; `artifactSha256` is only an explicit observation or the manifest
  `dmg.sha256` claim. No app-tree inventory is re-hashed and no DMG bytes are
  re-read; the evaluator compares supplied strings only.
- **Update status/backup receipts are facts only.** They do not create an
  available candidate, do not satisfy the test-receipt check and are not an
  update signature/provenance gate (G2 remains open). The content updater
  still cannot update a signed app bundle; beta remains outside the pure
  evaluator's channel plan (G4).
- **TestReceipt / tested / available are caller attestations** (no test-runner,
  packaged UI smoke or installer is executed here). No real packaged UI smoke,
  no real signature/notarization, no independent review, no release GO.
- **No content leaves the whitelist:** only scalar/enum fields and bounded code
  lists are copied; raw payloads, messages, summaries, dataDir paths, logs,
  prompts, inventories and arbitrary keys are dropped. Caller-supplied
  attestations are trusted only as facts; no cryptographic verification.

## 7. Wiring steps for G1 (outside this worker's file scope)

1. **Owner-only route (new, server-derived inputs only).** Add a read-only route
   behind the existing v7 owner gate; never accept a path, runtimeRoot, now,
   candidate, receipt or channel from the request. Derive all inputs from the
   current process/runtime state.
2. **Reuse existing collectors:** pass `runtimeRoot: SOURCE_ROOT`;
   `health: { ...runtimeHealthIdentity(), time: nowIso }` (the normaliser drops
   dataDir); `diagnostics`: run the existing read-only snapshot/evaluator
   (or reuse its report) and pass the report; `readiness`: the existing
   `v7Readiness.check({recheck:false,...})` result; `updateStatus`: only when
   `getUpdateStatus({root})` succeeds (a missing update root must not fail
   provenance — omit it); `backupReceipts`: whitelisted summary fields from a
   recorded backup if available.
3. **Channel/executable/manifest inputs must be real observations.** Pass
   `channelSettings` only from the actual runtime channel placement (not the
   source-checkout default profile id), `executablePath` only from an observed
   launch path, and `packageManifestPath` only from a server-owned packaging
   manifest location. Until those exist, leave them out — missing stays
   Unknown.
4. **Call `collectReleaseProvenanceObservations({ now, ... })` then
   `evaluateReleaseProvenanceFromObservations(obs, { now })`.** Return the
   adapter's top-level `status`, `verified`, `contradictions`, `missing`,
   `runtimeKind`, `limitations`, plus the pure `report.checks/remedies/update`
   for diagnostics. Do not echo the raw `input`/attestations or file paths.
5. **About/Diagnostics UI:** render Unknown as Unknown (including the source
   checkout), show missing fields / remedies / contradictions verbatim, and never
   turn `contradictions.length > 0` or `verified:false` into a green state. No
   update apply/rollback decision may be gated on this adapter yet (G2).
6. **Wiring tests:** owner-only 401 signed-out / 403 non-owner / 200 owner;
   source checkout returns Unknown and `verified:false`; request body/query
   cannot select paths or identity; output has no content; existing update
   routes unchanged; if a real package manifest/attestation is not available
   the response stays Unknown.
7. **Still required to close G1:** expose real installed package identity
   (artifact hash, manifest hash, commit, build, channel, signing/notarization),
   a real exact-candidate packaged UI smoke + test receipt, and the owner route +
   UI. G2 (update signature/provenance gate), G3 (signer/team identity), G4
   (runtime build/commit/channel/beta vocabulary) remain open as recorded by
   W378; this adapter does not fix them.
