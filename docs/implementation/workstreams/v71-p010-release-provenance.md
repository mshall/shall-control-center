# V7.1 P0-10 / R01 — pure release provenance evaluator

**Status:** **BUILT · FIXTURE_TESTED — pure evaluator only, NOT WIRED.**
**Branch:** `swarm/v71-p010-release-provenance` · **Base:** `64fea9e15a2beeffd91c2cdf13102c2201edad69`
**Worktree:** `.worktrees/worker-295-release-provenance` · **Task:** `SW-295/P0-10`
**Timeline tree/task IDs:** none were supplied in this worker assignment; the only assigned ID is `SW-295/P0-10`.
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0

**Directive anchors read:**

- `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` row **P0-10** — release provenance in About/Diagnostics: installed/running/available/tested versions, commit, channel, artifact hash, DB version, effective flags, signing state; Stable/Dev isolation; pinned Dock actual executable; exact packaged UI smoke; Windows host; safe update/migration/downgrade; never silently replace pinned production.
- `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §5 **P0-10** (22 mapped requirements) and §16 **R01** — freeze the exact candidate (commit/package digest/build instructions/dependency versions/schema/supported systems/hardware/flags/test profile), inspect the exact installed artifact, traceable matrix, separate passed/failed/blocked/skipped/simulated/unverified; a mandatory skip is not a pass.
- Existing package manifest evidence shapes: `scripts/v64-package-helpers.mjs` (`CHANNELS`; macOS `package-manifest.json` with `schema`, `channel`, `version`, `build`, `port`, `profileName`, `signing`, `source`, `app.files/fileCount/totalBytes`; `package-info.json` with `signing`, `notarized`, `developerId`, `sourceCommit`, `sourceTrackedDirty`); `scripts/build-windows-portable.mjs` (`package-manifest.json` with `schema`, `channel`, `version`, `port`, `files`, `fileCount`, `totalBytes`); `reports/evidence/v64-channel-isolation-2026-12-21.json` and `reports/evidence/v64-final-dmg15-2026-12-22.json` (bundle/profile/port plan, `ad-hoc`, `notarized:false`, migration head).

> **Evidence label:** FIXTURE_TESTED. In-memory deterministic evaluation only. No network, filesystem, database, process, codesign, notarytool, Gatekeeper, UI, HTTP route, scheduler, update, installer or migration was executed by the module. This is not MERGED and not a live release qualification.

## 1. Scope (three NEW files only)

| File | Change |
|---|---|
| `packages/shall-product/src/releaseProvenance.js` | **NEW** — pure release provenance evaluator, channel plan, policy, injected-clock factory |
| `packages/shall-product/test/releaseProvenance.test.js` | **NEW** — 32 focused `node:test` tests |
| `docs/implementation/workstreams/v71-p010-release-provenance.md` | **NEW** — this handoff |

**No existing file was modified.** No `index.js` export, no `app.js` / `v3-client.js`, no package script, dependency, migration, route, runtime, UI or updater wiring. No fs/network import exists in the module.

**Import now (direct source, not re-exported yet):**

```js
import {
  evaluateReleaseProvenance,
  createReleaseProvenanceEvaluator,
  RELEASE_PROVENANCE_SCHEMA,
} from './packages/shall-product/src/releaseProvenance.js';
```

## 2. What it answers

Given four caller-supplied candidate records (`installed`, `running`, `available`, `tested`), a separate test receipt, an explicit timestamp and optional Dock pin attestation, it returns **one** status:

| Status | Meaning in this core | Typical cause |
|---|---|---|
| `Verified` | exact candidate + fresh passed receipt + complete discovery/signing/isolation evidence | all eight required checks pass, plus the optional `dockPin` check when attested (see §5) |
| `Limited` | consistent, but not release-qualified | ad-hoc signed, Developer ID without notarization, compatible forward upgrade not yet smoke-tested |
| `Unknown` | missing, malformed, stale or unobserved fact — never guessed | missing record/receipt, stale receipt or observation, unknown flag/signing, incomplete fields |
| `Mismatched` | supplied evidence contradicts the candidate | installed≠running, wrong channel placement, dirty/patched source, digest/manifest mismatch, receipt for another candidate, schema expectation mismatch |
| `Blocked` | definitive unsafe condition; stop | failed test, invalid/unsigned signature, downgrade, database rollback incompatibility |

**Aggregation:** worst wins, `Blocked > Mismatched > Unknown > Limited > Verified`. A report's `verified` flag is true only when `status === 'Verified'` **and** `exactCandidateMatch === true` **and** `testReceiptVerified === true`. In particular:

- `Verified` requires installed == running == available == tested == test-receipt candidate across all identity fields, **plus** fresh passed receipt, clean source, complete effective flags, matching migration, exact channel placement and verified Developer ID + notarization.
- An ad-hoc build is **Limited**, even with a green receipt; it is never silently called Verified.
- A missing/skipped/stale receipt is **Unknown** (failed is **Blocked**); no absence of evidence becomes a pass.
- `exactCandidateMatch` includes the `available` record because a Verified report means all four roles plus the receipt name the same exact candidate. A newer available build fails this flag and is handled by the `update` check.
- A skipped test, a receipt from before the build, or a mandatory flag whose value is unknown cannot produce `Verified`.

## 3. Public API

```js
evaluateReleaseProvenance({
  now, installed, running, available, tested,
  testReceipt, dockPin?, policy?,
}) -> frozen report
```

```js
const evaluator = createReleaseProvenanceEvaluator({ clock: () => t, policy? });
const report = evaluator.evaluate({ installed, running, available, tested, testReceipt, dockPin? });
```

- `now` is **required** on the one-shot call: epoch ms, a `Date`, or a **zone-qualified** ISO-8601 string. A local-time string without `Z`/offset is rejected with `release-provenance/invalid-now`.
- `clock` is optional on the factory and is called exactly once per `evaluate`. There is no wall-clock fallback; `attestations.now` is refused with `release-provenance/clock-conflict` when the factory owns the clock.
- All facts are attestations supplied by the caller. The evaluator never reads a process table, filesystem, SQLite, HTTP, codesign, notarytool or Gatekeeper.
- Output and nested arrays/objects are deeply frozen. Inputs are never mutated. Identical attestations at the same `now` give byte-identical JSON.
- Malformed input/policy/clock throws `ReleaseProvenanceError` with `.code` (`release-provenance/invalid-input`, `-invalid-now`, `-invalid-policy`, `-invalid-clock`, `-clock-conflict`, `-policy-conflict`). Missing **facts** do not throw; they become `Unknown`/`Mismatched`/`Blocked` findings.

### 3.1 Candidate record (same shape for installed/running/available/tested)

Canonical fields read:

| Field | Shape / rules |
|---|---|
| `version` | non-empty string, full numeric semver for update comparison (`3.1.0`; optional pre-release) |
| `build` | non-empty string or integer (`'301'`) |
| `commit` | 40-hex git commit; case-normalized, full SHA only |
| `channel` | `stable` or `development` (`dev` alias normalized; anything else is a mismatch + unknown identity) |
| `artifactSha256` | 64-hex SHA-256 of the exact installed artifact the caller attests (DMG, zip, app tree, etc.); the evaluator only compares it, it does not hash bytes |
| `packageManifest` | `{ sha256: '<64-hex>' , ...claims }` summary, a raw 64-hex string, or a real manifest object with a supplied `sha256`; alias `packageManifestSha256` |
| `databaseMigrationVersion` | non-empty string/number; the `schema_migrations.version` head (`0069_v10_account_security`, or the manifest spelling with `.sql`). Leading numeric prefix is the ordinal (`0069…` → 69) for update direction. Head identity compares the canonical head (suffix stripped, case-folded), not the ordinal |
| `databaseMigrationCount` | optional non-negative integer applied-row count (`68` after migration `0069`; `0068` is unused). Counts compare with counts, separately from the head; a count above the head ordinal (or zero with a positive head) is Mismatched |
| `effectiveFlags` | plain object of **boolean** effective values; `null`/other is unknown, never OFF; sorted when serialized |
| `signing` | `{ kind, developerId, notarized, verified }` (canonical); aliases accepted below |
| `bundleId` | channel bundle id (checked against the channel plan) |
| `profileName` | channel state profile name (checked against the channel plan) |
| `port` | integer 1..65535 (checked against the channel plan) |
| `executablePath` | exact installed/running Launch executable path; `installed` and `running` must match and is the Dock recommendation |
| `observedAt` | required zone-qualified ISO timestamp / ms / Date; must be within `maxObservationAgeMs` and not future beyond skew |
| `builtAt` | optional; if a receipt predates this build time the receipt is Mismatched |
| `source` | `{ dirty: boolean, patched?: boolean }`; `source.dirty:false` is required for Verified. `sourceDirty` / `sourceTrackedDirty` aliases exist. Manifest `source.trackedDirty` is also cross-checked when present. |
| `expectedDatabaseMigrationVersion` | optional; when present must equal this record's observed `databaseMigrationVersion`, else `database_schema_mismatch` |

**Signing evidence shapes accepted** (aligned with the real evidence):

- Canonical object: `{ kind: 'developer-id' | 'ad-hoc' | 'unsigned' | 'unknown', developerId, notarized, verified }`.
- `mode` is accepted in place of `kind` (the macOS manifest uses `signing: { mode, developerId, notarized }`).
- Flat package-info style: `signing: 'ad-hoc', developerId: false, notarized: false, codesignVerified: true` or `signing: 'developer-id', developerId: true, notarized: true, signatureVerified: true`.
- For Verified: kind `developer-id`, `developerId:true`, `verified:true`, `notarized:true`. Absent signature verification/notarization is `Unknown`/`Limited`; `verified:false` or unsigned is `Blocked`; contradictory claims (e.g. ad-hoc + notarized:true) are `Mismatched`.

**Package manifest claims** (optional but checked whenever present): `schema` must be 1; `channel`, `version`, `build`, `port`, `profileName`, `bundleId`, `source.commit` must agree with the record; `signing` fields must agree; manifest `source.trackedDirty:true` cannot contradict a clean source record; `fileCount`/`totalBytes` must match the listed `files`/`app.files` array. A manifest's own full contents are **not** recomputed by this pure module — the caller supplies its `sha256`. Existing platform manifests use `app.files` (macOS) or `files` (Windows); both are read.

### 3.2 Test receipt

```js
testReceipt: {
  id: 'test-receipt-301',
  testedAt: '2026-12-23T09:00:00.000Z',
  outcome: 'passed',              // only exact 'passed' supports Verified
  candidate: { /* full candidate identity, §3.1 */ },
  // optional extra metadata is ignored
}
```

- `testedAt` must be within `maxTestReceiptAgeMs` (default 7 days), not in the future beyond skew, and not before any attested `builtAt`.
- `outcome`: `passed` → eligible; `failed`/`error` → **Blocked**; any other value (including `skipped`) → **Unknown**.
- `candidate` must be present and identity-complete and equal installed/tested (see §4). This is what prevents a green receipt for a prior build from counting for the current one.

### 3.3 Optional Dock pin attestation

```js
dockPin: {
  pinnedExecutablePath: '/Applications/Shall Control Center.app/Contents/MacOS/Shall',
  pinnedBundleId: 'com.shall.controlcenter.personal', // optional
}
```

`report.dockPin` is always present with `recommendedExecutablePath` = exact installed executable and `recommendedBundleId`; `recommendation` says not to pin another channel, a staging build or the bundled Node runtime. Without `dockPin`, `state` is `not_attested` and no `dockPin` check is added (recommendation only). With an attestation, it is compared verbatim: wrong path/bundle is Mismatched; missing path is Unknown. The evaluator never inspects the actual Dock plist or symlinks.

### 3.4 Policy (optional; unknown keys throw)

| Key | Default | Use |
|---|---:|---|
| `maxObservationAgeMs` | 300000 (5 min) | staleness of installed/running/available/tested observations |
| `maxTestReceiptAgeMs` | 604800000 (7 days) | staleness of the exact-candidate test receipt |
| `futureSkewMs` | 60000 | tolerance for clock skew on observation/receipt times |
| `requiredFlags` | `[]` | flag names whose effective boolean value must be observed; missing → Unknown |
| `channelPlan` | real V6.4 plan | per-channel overrides `{ bundleId, profileName, port, appName }` for a known channel; a colliding plan is detected when both channels appear |

Default isolation data (copied from `scripts/v64-package-helpers.mjs CHANNELS`):

| Channel | Bundle ID | Profile | Loopback port |
|---|---|---|---:|
| `stable` | `com.shall.controlcenter.personal` | `shall-control-center` | `3995` |
| `development` | `com.shall.controlcenter.dev` | `shall-control-center-dev` | `3996` |

Override ports (e.g. a test-only Stable port) are legitimate only when the same explicit `channelPlan` is used by the evaluator. A candidate on one channel carrying another channel's bundle/profile/port is `Mismatched`; a cross-channel collision is `Mismatched`; installed and running executable paths must be the same.

## 4. Exact-identity fields

`IDENTITY_FIELDS` (internal, exposed in `checks.identity.evidence.fields`) are:

`version`, `build`, `commit`, `channel`, `artifactSha256`, `packageManifestSha256`, `databaseMigrationVersion` (canonical head), `databaseMigrationCount` (applied rows, when supplied), `effectiveFlags` (canonical sorted booleans), `signing` (kind, developerId, notarized, verified).

Compared pairs: installed→running, installed→tested, installed→receipt candidate, tested→receipt candidate. Missing/invalid fields produce **Unknown** `candidate_incomplete` listing the field names before any guess. Different values produce a **Mismatched** `*_mismatch` finding with a `fields` list (e.g. `installed_running_mismatch` → `['artifactSha256']`). The available candidate is allowed to differ (that is an update), but its own identity must be complete and the update check handles direction/compatibility. `checks.identity.evidence.differences['installed→available']` is recorded for diagnostics.

## 5. Checks and remedies

`report.checks` is ordered and each entry has `{ id, label, status, ok, reasonCode, reason, remedy, findings[], evidence }`. `ok` is true only for `Verified`. Each non-Verified check has one `remedy: { code, message }`; the top-level `report.remedies[]` is `{ checkId, code, message }` for every non-Verified check. A check's `findings[]` keeps all issues with codes and roles/fields.

| Check id | Passes when | Main non-Verified codes |
|---|---|---|
| `observations` | all four records exist and their `observedAt` are fresh/valid | `observation_missing`, `observation_time_missing_or_invalid`, `observation_stale`, `observation_from_future` |
| `identity` | identity fields complete; installed/running/tested/receipt all equal; all available/installed identity fields complete | `candidate_incomplete`, `effective_flag_unknown`, `required_effective_flag_unknown`, `installed_running_mismatch`, `installed_tested_mismatch`, `installed_receipt_candidate_mismatch`, `tested_receipt_candidate_mismatch`; `manifest_*` claim codes |
| `testReceipt` | receipt exists, has id/candidate, is fresh, `outcome === 'passed'` | `test_receipt_missing`, `test_receipt_id_missing`, `test_receipt_candidate_missing`, `test_receipt_stale`, `test_receipt_from_future`, `test_receipt_predates_candidate` (Mismatched), `test_receipt_not_passed` (Unknown), `test_receipt_failed` (Blocked) |
| `channelIsolation` | each role's channel/bundle/profile/port matches the channel plan; running path = installed path; no cross-channel collision | `placement_incomplete`, `channel_unsupported`, `bundle_id_channel_mismatch`, `profile_channel_mismatch`, `port_channel_mismatch`, `running_executable_path_mismatch`, `installed_running_placement_mismatch`, `cross_channel_collision` |
| `database` | installed/running/tested/receipt migration head same and known applied counts same; expectations agree; count/head pairing possible | `database_migration_missing`, `database_migration_mismatch`, `database_schema_mismatch`, `database_migration_count_inconsistent` |
| `source` | all four records attest `source.dirty:false` and no patches | `source_state_unknown`, `source_dirty`, `source_patched` |
| `signing` | installed signature verifies, Developer ID, notarized | `signing_state_unknown`, `signing_signature_unverified`, `signing_signature_invalid` (Blocked), `signing_unsigned` (Blocked), `signing_ad_hoc` (Limited), `signing_notarization_missing` (Limited), `signing_notarization_unknown`, `signing_claim_inconsistent` |
| `update` | available equals installed exactly (up to date), or a compatible upgrade is honestly reported Limited | `available_missing`, `available_identity_incomplete`, `installed_identity_incomplete_for_update`, `available_channel_mismatch` (Mismatched), `downgrade_not_safe` (Blocked), `database_downgrade_not_safe` (Blocked), `same_version_different_artifact` (Mismatched), `upgrade_requires_exact_candidate_test` (Limited), `available_signing_*` / `available_database_migration_unknown` |
| `dockPin` (only when attested) | pinned path/bundle equals installed executable/bundle | `dock_pin_path_missing`, `dock_pin_invalid`, `dock_pin_unverifiable`, `dock_pin_mismatch`, `dock_pin_bundle_mismatch` |

**Update outcomes (`report.update`):** `kind` is `up_to_date | upgrade | downgrade | same_version_different_artifact | channel_change | unknown`; evidence also has `installedVersion`, `availableVersion`, `matchesInstalled`, `requiresForwardMigration`, `databaseCompatible`, `availableSignature`. A newer available version with migration ≥ installed is **Limited** (`upgrade_requires_exact_candidate_test`) even with a valid signature: it is not installed or covered by the current installed-candidate receipt, and still needs exact-candidate packaged UI smoke, explicit install, backup and (when required) forward migration. A lower version or lower database migration is **Blocked**; no silent replacement/downgrade.

## 6. Report shape

Top-level keys (deep-frozen):

```
schema: 'shall.releaseProvenance.report.v1'
version: 1
evaluatedAt, evaluatedAtMs
status: Verified | Limited | Unknown | Mismatched | Blocked
verified: boolean
exactCandidateMatch: boolean           // all four roles + receipt candidate equal across identity fields
testReceiptVerified: boolean           // fresh passed receipt whose candidate matches installed/tested
candidate: normalized installed summary | null
roles: { installed, running, available, tested } // normalized summaries
testReceipt: { present, id, outcome, testedAt, ageMs, maxTestReceiptAgeMs, candidate, verified }
update: { kind, installedVersion, availableVersion, matchesInstalled, requiresForwardMigration, databaseCompatible, availableSignature }
dockPin: { state, recommendedExecutablePath, recommendedBundleId, pinnedExecutablePath, pinnedBundleId, recommendation }
checks: [ check... ]
remedies: [ { checkId, code, message } ]
policy: effective numeric policy, requiredFlags, channelPlan
limitations: static strings
```

Normalized roles expose hashes, commit, flags (including unknown keys), signing, channel placement, executable path, observation/build times, source booleans and `identityComplete`; they do **not** copy arbitrary raw input fields. There is no `Date.now`, `Math.random`, `process`, fs or network use in the module.

Example report excerpt:

```json
{
  "schema": "shall.releaseProvenance.report.v1",
  "status": "Limited",
  "verified": false,
  "exactCandidateMatch": true,
  "testReceiptVerified": true,
  "update": { "kind": "up_to_date", "matchesInstalled": true, "requiresForwardMigration": false },
  "remedies": [{
    "checkId": "signing",
    "code": "signing_ad_hoc",
    "message": "Ad-hoc builds are local development only. For a verified release use a Developer ID-signed, notarized and stapled build, then obtain a fresh test receipt."
  }]
}
```

## 7. Tests and verification

All tests are fixture tests using fixed `T0 = 2026-12-23T10:00:00.000Z` and synthetic commits/digests (no real artifacts, secrets, accounts or paths).

```bash
node --test packages/shall-product/test/releaseProvenance.test.js
npm test --workspace packages/shall-product
npm test
npm run secret-scan
```

- **Focused:** **32/32 pass**, 0 fail (32 tests; Node v24.15.0).
- **Package `@shall/shall-product`:** **855/855 pass**, 0 fail, 0 skipped (66.2 s).
- **Repository full `npm test`:** **exit 0 — 2822 tests, 2775 pass, 0 fail, 47 skipped, 0 cancelled** across 26 workspace runs. Skips are pre-existing (`local-runtime` 45, `shall-execute` 1, `shall-plugins` 1); none are in `shall-product` / `releaseProvenance`.
- **Secret scan:** `npm run secret-scan` → **passed: 1430 tracked text files, 0 findings (current tree only)**, including the three new files.

Test coverage by scenario (names are in the test file):

| Scenario | Expected evidence |
|---|---|
| exact match + fresh passed receipt + clean source + Developer ID/notarized | `Verified`, `verified:true`, all checks Verified, no remedies |
| deterministic output / frozen output / no input mutation | deep-frozen report; byte-identical JSON |
| installed ≠ running digest | `Mismatched`, `installed_running_mismatch`, fields `artifactSha256`, not verified |
| tampered manifest digest; malformed digest | `Mismatched` field mismatch; malformed → `Unknown` `candidate_incomplete` |
| stale receipt; receipt predates build | `Unknown` `test_receipt_stale`; `Mismatched` `test_receipt_predates_candidate` |
| receipt for another candidate | `Mismatched`, `*_receipt_candidate_mismatch`, `testReceiptVerified:false` |
| missing / skipped / failed / anonymous receipt | `Unknown` / `Unknown` / `Blocked` / `Unknown`; never verified |
| wrong channel placement; Development correct; cross-channel available | `Mismatched` placement codes; Development Verified; `available_channel_mismatch` |
| ad-hoc no Developer ID/no notarization | `Limited`, `signing_ad_hoc`, never verified |
| Developer ID without notarization | `Limited`, `signing_notarization_missing` |
| invalid signature / unsigned / unknown / contradictory signing | `Blocked` / `Blocked` / `Unknown` / `Mismatched` |
| unknown effective flag; missing required flag | `Unknown`, `effective_flag_unknown` / `required_effective_flag_unknown` |
| database migration head/count mismatch; expected-vs-observed mismatch; impossible count/head pairing | `Mismatched`, `database_migration_mismatch`, `database_schema_mismatch`, `database_migration_count_inconsistent` |
| downgrade; upgrade with lower migration; compatible upgrade | `Blocked`; `Blocked` `database_downgrade_not_safe`; `Limited` `upgrade_requires_exact_candidate_test` |
| same version different artifact | `Mismatched`, `same_version_different_artifact` |
| dirty / patched / unknown source | `Mismatched` / `Mismatched` / `Unknown` |
| stale observation; missing available/installed record | `Unknown`, not crash |
| Dock pin match / not attested / wrong path / wrong running path | match evidence/recommendation; no dockPin check when absent; `Mismatched` `dock_pin_mismatch`; `running_executable_path_mismatch` |
| incomplete candidate identity | `Unknown` `candidate_incomplete` with exact missing fields |
| manifest claims: valid accepted; contradictory rejected; dirty manifest source conflict | valid Verified; `manifest_*_mismatch` Mismatched; `manifest_source_conflict` |
| evidence-shaped flat signing fields | normalize to canonical signing and same Verified/Limited outcomes |
| injected clock called once; invalid input/now/policy/clock errors | deterministic `ReleaseProvenanceError` codes; no ambient clock |
| policy default/override and channel plan collision | explicit value reflected; collision `cross_channel_collision` |
| source has no imports / ambient clock / randomness / fs/network/process/hash helpers | static source assertion in test |

## 8. Limits / explicitly not claimed

- **Pure core only, not wired.** No About/Diagnostics UI, HTTP endpoint, runtime observation collector, signed updater, installer, migration runner, backup, Dock reader or Windows host exists in this slice. It does not yet replace/update `updateCenter` or `runtimeDiagnostics`.
- **Attestations are trusted as supplied.** The module cannot prove a `codesign` output, notarization ticket, artifact hash, running process, database migration or Dock path by itself. It detects contradictions among supplied records and missing/stale evidence, not an attacker who controls all inputs. The caller must derive them from real observations; cryptographic verification remains a runtime responsibility.
- **No live packaged UI smoke / no independent review / no release GO.** `Verified` means the attested candidate identity and receipt conditions are satisfied; R01/R02/R07/R08, actual packaged UI smoke, Windows host execution, real signing/notarization and owner-gated steps remain outstanding. Green unit/fixture tests are not release qualification.
- **Available upgrade is not qualified here.** A newer candidate is intentionally `Limited` pending exact-candidate packaged UI smoke and explicit install; there is no separate available-candidate test receipt path in this core. The single receipt verifies the installed/tested candidate.
- **Windows signing is not modelled.** The signing model is macOS Developer ID/ad-hoc/notarization. Windows portable manifest/struct fields can be attested, but Authenticode, Windows host execution and Windows update/migration behavior are not verified.
- **Not a hash engine / not an fs reader.** `packageManifest.sha256` and artifact hashes are caller-provided strings; no bytes are read or hashed. Existing manifest aggregate claims (`fileCount`/`totalBytes`) are only cross-checked when a manifest object is supplied.
- **Dock recommendation is advisory unless attested.** It recommends the exact installed executable path and compares an optional pin path verbatim; it does not inspect symlinks, `/Applications`, the Dock plist or the actual running process.
- **Injected time only.** Observations/receipts beyond the freshness windows are `Unknown` (and a receipt predating a build is `Mismatched`); there is no background scheduler or automatic recheck. Callers must re-observe and re-evaluate.

## 9. Next integration steps (outside this worker scope)

1. Wire a read-only observer that maps real runtime/package evidence into the four records, test receipt and Dock pin attestation (without fabricating unknowns).
2. Surface status/checks/remedies in About/Diagnostics and keep the pinned production bundle path; never auto-apply an available upgrade.
3. Import the module through the package barrel only after the Lead owns that shared-file change.
4. Complete R01 candidate freeze, real codesign/notarization, packaged UI smoke, Windows host execution, safe update/migration/downgrade, and independent verification. Until then this row remains **Partial / not qualified**.
