# V10 R01 / FR-04 — pure source-to-build / release manifest assembler, validator and candidate diff

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic module and tests only. **NOT WIRED, NOT MERGED.**
> **Branch:** `swarm/v10-r01-source-build-manifest` · **Base:** `60d63b8448675d8a1db5212d45a50b365a0e8ac1` (`60d63b8`)
> **Worktree:** `.worktrees/worker-319-release-manifest` · **Task:** `SW-319/R01/FR-04`
> **Timeline:** tree `tree-5b69afa374319480` (no per-leaf timeline id was supplied in the assignment)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Directive anchors read:**

- `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 **R01** (freeze the release
  candidate: commit/package digest/build instructions/dependency versions/schema/supported
  systems/hardware/flags/test profile; exact installed artifact; passed/failed/blocked/
  skipped/simulated/unverified separated; mandatory skip ≠ pass), **R06** (real elapsed
  measurement, no clock compression/restart; reuse only with provenance) and **R08**
  (Arabic owner report + English technical identifiers, evidence appendix, honest verdict);
  plus the §16 gate-ordering table and incorporation evidence.
- `reports/evidence/v10-help-release-incorporation-2026-12-23.json` — goal revision 18,
  R01–R08 deferred, allowed verdicts `NO-GO | LIMITED | GO`, independent verification
  required, synthetic rehearsal grants no Kiorly access.
- Existing package-manifest evidence shapes: `scripts/v64-package-helpers.mjs`
  (`schema`, `channel`, `version`, `build`, `port`, `profileName`, `signing`, `source`,
  `app.files/fileCount/totalBytes`, `dmg`) and `scripts/build-windows-portable.mjs`
  (`schema`, `channel`, `version`, `port`, `files`, `fileCount`, `totalBytes`,
  `artifact`, `node`, `sources`).
- `docs/implementation/workstreams/v71-p010-release-provenance.md` and
  `packages/shall-product/src/releaseProvenance.js` — signing kinds
  (`developer-id | ad-hoc | unsigned | unknown`) and the channel plan
  (stable: `com.shall.controlcenter.personal` / `shall-control-center` / 3995;
  development: `com.shall.controlcenter.dev` / `shall-control-center-dev` / 3996).
- `docs/implementation/workstreams/v10-r05-fault-lab.md` — pure-core conventions
  (canonical JSON, frozen output, injected clock, only `node:crypto` imported).

The referenced private 55-line steer file is not present in this worktree; the incorporated
§16 rows and the incorporation evidence were read instead. No real Kiorly data, account,
credential, patient data or private project was accessed.

> **Evidence label:** BUILT · FIXTURE_TESTED (pure, in-memory, deterministic; caller-injected
> clock and caller-supplied facts / evidence references). **No build was run, no artifact
> hashed from disk, no codesign/notarytool/Gatekeeper call, no packaging and no release
> approval happened.** R01 at candidate scope remains **Deferred**; this is one pure-core
> contributor, not R01 completion, not independent verification (R07) and not a GO verdict.

---

## 1. Scope — three NEW files, nothing else

| File | Change |
|---|---|
| `packages/shall-product/src/sourceToBuildManifest.js` | **NEW** — 1,662-line pure manifest assembler / validator / diff. Only import: `node:crypto`. |
| `packages/shall-product/test/sourceToBuildManifest.test.js` | **NEW** — 34 focused `node:test` tests. |
| `docs/implementation/workstreams/v10-r01-source-build-manifest.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` re-export, no `app.js` / `v3-client.js`, no
package script, dependency, route, UI, scheduler, persistence, migration or packaging change.
`node_modules` was copied from the repository root only to run the package/full suites; it is
git-ignored and untracked. No merge, rebase, push or edit outside this worktree.

Import directly today (not re-exported yet):

```js
import {
  assembleSourceToBuildManifest,
  createSourceToBuildManifestAssembler,
  validateSourceToBuildManifest,
  digestSourceToBuildManifest,
  diffSourceToBuildManifests,
  redactBuildEnvironment,
  redactBuildEnvironmentWithReport,
} from '@shall/shall-product/src/sourceToBuildManifest.js';
```

---

## 2. What landed

### 2.1 Public API

| Export | Purpose |
|---|---|
| `assembleSourceToBuildManifest(candidate, { now \| clock })` | Normalize caller facts, compute the derived `releaseGate { status, blocks }`, deep-freeze the manifest and attach its canonical `digest`. Requires an injected clock (`now` value or `clock()` function). |
| `createSourceToBuildManifestAssembler({ clock })` | Factory whose `assemble(candidate)` calls `clock()` **once per assemble**; exposes `clockCalls()`. |
| `validateSourceToBuildManifest(manifest, { attestations?, requiredFlags? })` | Deterministic validation report: schema/version, digest, internal consistency, tool-recorded gate summary, optional independent attestations, optional required-flag policy. Never throws on malformed manifest data. |
| `digestSourceToBuildManifest(manifest)` | `sha256:<hex>` over canonical JSON of every field except `digest`. |
| `diffSourceToBuildManifests(left, right, { ignore? })` | Frozen structured diff of two assembled manifests; verifies both digests before diffing. |
| `redactBuildEnvironment(environment)` | Frozen redacted copy of a build-environment object. |
| `redactBuildEnvironmentWithReport(environment)` | `{ environment, redactions }` where redactions are `{ path, kinds }` only — never the removed value. |
| `canonicalJson(value)` | Deterministic JSON: object keys sorted by UTF-16 code unit, array order preserved, JSON-only values. |
| `SOURCE_TO_BUILD_MANIFEST_SCHEMA` / `SOURCE_TO_BUILD_MANIFEST_VERSION` | `shall.sourceToBuildManifest.v1` / `1`. |
| `SOURCE_TO_BUILD_VALIDATION_SCHEMA` / `SOURCE_TO_BUILD_DIFF_SCHEMA` | `shall.sourceToBuildManifest.validation.v1` / `shall.sourceToBuildManifest.diff.v1`. |
| `SOURCE_TO_BUILD_CHANNEL_PLAN` / `SOURCE_TO_BUILD_CHANNELS` | Channel plan values and `['stable','development']`. |
| `SOURCE_TO_BUILD_SIGNING_MODES`, `SOURCE_TO_BUILD_ARTIFACT_FORMATS`, `SOURCE_TO_BUILD_PLATFORM_SUPPORT`, `SOURCE_TO_BUILD_RELEASE_GATE_STATUSES` | Frozen vocabularies. |
| `SOURCE_TO_BUILD_MANIFEST_LIMITS`, `SOURCE_TO_BUILD_CAPABILITIES` | Honest limits and capability flags (all side-effect flags `false`). |
| `SourceToBuildManifestError` | Error with `code` and frozen `details`. |

Thrown error codes: `source-to-build-manifest/clock-required`, `invalid-time`,
`invalid-clock`, `invalid-candidate`, `invalid-json`, `invalid-environment`,
`invalid-options`, `invalid-manifest`, `invalid-diff-input`, `unsafe-source-path`,
`unsafe-artifact-name`.

### 2.2 Candidate input (caller-supplied facts only)

```js
const candidate = {
  candidate: { id, version, build },              // or top-level candidateId / version / build
  repo: { commit, tree, branch, channel },        // commit/tree: full 40- or 64-hex; channel: stable|development
  channelPlacement: { channel?, bundleId, profileName, port }, // optional; checked against the channel plan
  buildInstructions: [ { step?, command } | 'command' ],      // order preserved, never sorted
  builtAt: '2026-12-23T09:00:00.000Z',            // zone-qualified ISO-8601
  runtime: { node: 'v24.15.0', ... },              // node required
  toolchain: { swift: '6.0', xcodebuild: '16.1' },
  dependencies: {
    packages: [ { name, version } ],               // sorted by name, then version
    lock: { path?, sha256 },                       // lock file SHA-256 required
  },
  schemaState: {                                   // alias: schema
    schemaVersion?, head,
    migrations: [ { id, ordinal, sha256 } ],       // ordinals 1..N, sorted; head = highest-ordinal id
  },
  platforms: [ { os, arch, support } ],            // support: 'supported' | 'unavailable'
  hardware: { ... },                               // non-empty caller facts (redacted strings)
  testProfile: { ... },                            // non-empty caller facts; e.g. test tier / commands / budgets
  effectiveFlags: { 'flag.name': true },           // every value must be boolean
  source: { files: [ { path, size, sha256 } ] },   // repo-relative POSIX paths, sorted, totals derived
  artifacts: [ { name, format, os, arch, size, sha256, channel? } ], // dmg|zip; name must end .dmg/.zip
  signing: { mode, developerId, notarized, verified }, // mode developer-id|ad-hoc|unsigned|unknown
  buildEnvironment: { ... },                       // alias: environment; redacted before hashing
  releaseGates: [ { id, status, required?, evidence? } ],
};
```

Semantics that matter:

- **No invented values.** Missing fields stay `null` / empty (never a plausible default) and
  validation reports them. `assemble` only throws for a non-object candidate, an injected-time
  problem, or an unsafe source path / artifact name that must never enter a manifest.
- Required for a `ready` gate: candidate id/version/build; full commit+tree; branch; valid
  channel; non-empty build instructions; a `builtAt` not later than `assembledAt + 60s` skew;
  `runtime.node`; non-empty `toolchain`; at least one dependency + lock SHA-256; ≥1 migration
  with hash/ordinal and a matching `head`; ≥1 `supported` platform with ≥1 artifact per
  supported platform; non-empty hardware, testProfile, buildEnvironment and effectiveFlags;
  ≥1 source file with path/size/sha256 whose derived totals match; ≥1 gate; every required
  gate `passed` **with** an `evidence` reference and no pending status.
- `build.instructions` order is preserved; source files, packages, migrations, platforms,
  artifacts and gates are sorted by their stable key, so the canonical digest does not depend
  on input order (instructions are the documented exception because order is meaningful).
- `signing`: `developer-id` requires `developerId:true`; missing notarization/verification
  stays `pending`; `ad-hoc`/`unsigned` with any of `developerId|notarized|verified:true` is a
  `signing_overclaim` error; `unknown`/absent is `pending`. The assembler copies the
  attested booleans verbatim and never upgrades them.
- `platforms`: an `unavailable` platform records a `pending` block and is never inferred
  tested; an artifact claiming an unavailable/undeclared platform is an error; a supported
  platform without an artifact is an error.
- **Channel isolation**: `channelPlacement` (when supplied) is compared field-by-field with
  the channel plan for `repo.channel`; an artifact `channel` must equal `repo.channel`; an
  unknown channel is an error. Stable and Development never silently share placement.
- **Unsafe paths**: absolute, drive, backslash, NUL, empty/`..`/`.` source path segments
  throw `unsafe-source-path`; artifact names must be bare file names (no directory).
- `releaseGates[].status` ∈ `passed | failed | blocked | skipped | pending | simulated |
  unverified` (default `required:true`). Only `passed` (with evidence) is a pass; required
  `skipped`/`simulated`/`unverified`/`pending` stay blockers; optional non-passed gates are
  `info` only.

### 2.3 Assembled manifest shape

```
{
  schema: 'shall.sourceToBuildManifest.v1', version: 1,
  candidate: { id, version, build },
  repo: { commit, tree, branch, channel },
  channelPlacement: {...}|null,
  build: { instructions, builtAt },
  runtime: {...}, toolchain: {...},
  dependencies: { packages, lock: { path, sha256 } },
  schemaState: { schemaVersion, head, migrations },
  platforms: [...], hardware, testProfile, effectiveFlags: {...},
  source: { fileCount, totalBytes, files },
  artifacts: [...], signing: {...},
  buildEnvironment: { ...redacted... },
  redactions: [ { path, kinds } ],
  releaseGates: [...],
  releaseGate: { status: 'blocked'|'pending'|'ready', blocks: [ { code, severity, section, ref, message } ] },
  assembledAt: '<injected clock, ISO>',
  digest: 'sha256:<64 hex>'
}
```

`releaseGate` is the assembler's own computed gate over the supplied facts (no attestations).
It is part of the digest; validation recomputes it and flags any mismatch. A `ready` gate
means only "this pure checker found no blocker in the supplied facts" — **not** a release GO.

### 2.4 Deterministic canonical digest

`digest = 'sha256:' + sha256(canonicalJson(manifest without digest))`.

- `canonicalJson` sorts object keys (UTF-16 code unit), preserves array order, rejects
  non-finite numbers, unsupported types, `undefined` outside JSON and cycles.
- Report objects are deep-frozen. `digestSourceToBuildManifest` ignores an existing `digest`,
  so validation compares the stored value against a fresh recomputation.
- Tampering with any field changes the recomputed digest → `manifest_digest_mismatch`.
  A tamperer who recomputes the digest still meets semantic checks: source totals/counts,
  sorted canonical arrays, schema-head consistency, boolean flag values, artifact format
  extension/platform rules, `releaseGate` recomputation and a secret/private-path string scan.
- Attestations are the only way to detect a fabricated-but-consistent fact (hash, size,
  version, head, flag value) — the manifest is only as strong as the supplied evidence.

### 2.5 Validation report

```
{
  schema: 'shall.sourceToBuildManifest.validation.v1', version: 1,
  manifestSchema, manifestDigest, recomputedDigest, digestValid,
  valid,                      // no error-severity finding
  gateStatus: 'blocked'|'pending'|'ready',
  releaseReady,               // gateStatus === 'ready'
  findings: [ { severity: 'error'|'pending'|'info', code, section, ref, message } ],
  blocks: [ ...non-info findings... ],   // same fields as findings
  summary: { errors, pending, info },
  attestationsProvided
}
```

- **error** → contradictions/tamper/missing mandatory evidence → `gateStatus: blocked`,
  `valid:false`. **pending** → not yet qualified (ad-hoc/unsigned/unknown signing, missing
  notarization/verification, unavailable platform, required gate skipped/pending/simulated/
  unverified) → `valid:true` but `releaseReady:false`. **info** never blocks (optional gate).
- Representative codes: `manifest_digest_mismatch`, `manifest_digest_missing_or_invalid`,
  `manifest_schema_unsupported`, `manifest_unknown_field`, `repo_commit_missing`,
  `repo_tree_missing`, `repo_branch_missing`, `repo_channel_invalid`,
  `channel_placement_mismatch`, `artifact_channel_mismatch`, `build_instructions_missing`,
  `build_timestamp_missing_or_invalid`, `build_timestamp_future`, `runtime_node_missing`,
  `toolchain_missing`, `dependency_packages_missing`, `dependency_lock_missing`,
  `schema_migrations_missing`, `schema_migration_hash_missing`, `schema_head_mismatch`,
  `platform_unavailable_pending` (pending), `artifact_missing`,
  `artifact_missing_for_platform`, `artifact_platform_unsupported`, `artifact_invalid`,
  `artifact_format_invalid`, `artifact_extension_mismatch`, `source_manifest_missing`,
  `source_file_invalid`, `source_total_bytes_mismatch`, `effective_flags_missing`,
  `effective_flag_value_invalid`, `signing_missing`, `signing_overclaim`,
  `signing_not_release_qualified` (pending), `signing_state_unknown` (pending),
  `release_gate_failed`, `release_gate_blocked`, `release_gate_skipped` (pending),
  `release_gate_simulated` (pending), `release_gate_pending` (pending),
  `release_gate_evidence_missing`, `release_gates_missing`, `manifest_contains_private_data`,
  `release_gate_summary_mismatch`.

### 2.6 Optional independent attestations

Pass `{ attestations }` to `validateSourceToBuildManifest` to compare manifest claims against
facts separately observed/recomputed by real tooling (never by this module):

```
{
  source: [ { path, sha256, size? } ] | { files: [...] },
  artifacts: [ { name, sha256, size? } ],
  dependencies: { lock: { sha256 } | lockSha256, packages: [ { name, version } ] },
  schema: { head, migrations: [ { id, sha256? } | 'id' ] },
  flags: { flag: boolean }
}
```

Each group is optional; only supplied groups are compared. Missing/unexpected/mismatched
source files, artifacts, lock hash, dependency versions, schema head/migration SHA-256 and
flag values become **error** findings (`source_file_attested_missing/unexpected`,
`source_sha256_attested_mismatch`, `source_size_attested_mismatch`,
`artifact_attested_missing/unexpected`, `artifact_sha256_attested_mismatch`,
`artifact_size_attested_mismatch`, `dependency_lock_attested_mismatch`,
`dependency_attested_missing/unexpected`, `dependency_version_attested_mismatch`,
`schema_head_attested_mismatch`, `schema_migration_attested_missing/unexpected`,
`schema_migration_sha_attested_mismatch`, `flag_attested_missing/unexpected`,
`flag_attested_value_mismatch`). A parallel `options.requiredFlags` array requires named
flags to be present and `true` (`required_flag_missing`, `required_flag_not_enabled`).

### 2.7 Build-environment redaction

`buildEnvironment` (or `environment`) is deep-copied and redacted **before** it enters the
manifest/digest: keys matching secret/token/password/api_key/credential/authorization/cookie/
private_key/session_id patterns become `"[REDACTED]"`; values matching private-key blocks,
bearer tokens, GitHub/Slack/AWS/`sk-`/Google/JWT-looking tokens become `"[REDACTED]"`;
credential URLs lose their userinfo (`scheme://[REDACTED]@host`); `/Users/<name>`,
`/home/<name>`, `C:\Users\<name>` become `<HOME>`; `/tmp/...`, `/private/tmp/...`,
`/var/folders/...` become `<TMP>`. The same string redaction is applied to build instructions,
hardware, testProfile, lock path, migration ids, gate ids/evidence and version maps.
`redactions` records `{ path, kinds }` only (e.g. `buildEnvironment.env.GITHUB_TOKEN`,
`build.instructions[0].command`). Validation re-scans all strings and reports
`manifest_contains_private_data` if a secret or private path is present — even when an
attacker recomputed the digest. Redaction is best-effort pattern matching, not a guarantee.

### 2.8 Diff between candidate builds

```
{
  schema: 'shall.sourceToBuildManifest.diff.v1', version: 1,
  leftDigest, rightDigest,
  identical, changedSections: ['source', ...],
  summary: { changeCount, sourceChanged, artifactsChanged, versionChanged,
             dependenciesChanged, schemaChanged, flagsChanged, signingChanged,
             buildInstructionsChanged, buildTimestampChanged, environmentChanged,
             gatesChanged, platformsChanged, runtimeChanged, toolchainChanged,
             repoChanged, channelChanged, assembledAtChanged },
  changes: [ { path, section, kind: 'added'|'removed'|'changed', before, after } ]
}
```

- `path` is a slash-separated pointer (`source/files/0/sha256`, `artifacts/0/size`,
  `candidate/version`, `repo/channel`); `~`/`/` in keys are escaped.
- Derived fields `digest` and `releaseGate` are never diffed. `options.ignore` accepts
  top-level names or slash paths (e.g. `['assembledAt']`).
- Both inputs must pass digest verification; a tampered manifest throws
  `source-to-build-manifest/invalid-diff-input` rather than producing a misleading diff.

---

## 3. Tests and verification

```bash
node --test packages/shall-product/test/sourceToBuildManifest.test.js
# 34 tests, 34 pass, 0 fail, 0 skipped (163.5 ms on this host)

(cd packages/shall-product && node --test test/*.test.js)
# 1114 tests, 1114 pass, 0 fail, 0 skipped

npm test            # full workspace suite — see recorded totals below
node scripts/secret-scan.mjs
```

`sourceToBuildManifest.test.js` covers (one `node:test` per line item):

1. Complete candidate → ready, deep-frozen manifest with canonical digest + matching report.
2. Deterministic digest across repeated assembly/reordered keys; injected time changes digest.
3. Clock required; `clock()` called once per assemble; bad/throwing clock errors; factory.
4. Inputs/outputs untouched/immutable; frozen input works.
5. Tampered digest / missing digest → invalid, blocked.
6. Tampered artifact claim → digest mismatch + artifact attestation mismatch.
7. Artifact attestation missing/unexpected/confirming; source hash tamper + attestation
   missing/unexpected/size/sha mismatches; dependency lock/version missing/unexpected
   mismatches; schema head/migration hash mismatch/missing/unexpected; flag value/missing/
   unexpected mismatches; `requiredFlags` missing/disabled.
8. Missing artifact / artifact for supported platform / missing source / missing dependency
   lock+packages / missing schema / missing flags / missing gates all block.
9. Missing identity facts + invalid channel/commit formats fail validation, not invented.
10. A re-forged digest still fails semantic checks (source total, schema head, non-boolean
    flag, unsupported artifact format); a re-forged digest cannot hide a secret/private path.
11. Ad-hoc build is recorded ad-hoc and stays pending; ad-hoc/unsigned verification/
    notarization/Developer ID claims are `signing_overclaim`; Developer ID missing
    developerId/notarized/verified; unknown/missing signing.
12. Unavailable platform stays pending (`platform_unavailable_pending`); artifact claiming an
    unavailable/undeclared platform errors; supported platform without artifact errors.
13. Stable/development channel placement (bundle id, port, channel), artifact channel,
    invalid channel, and a valid development candidate.
14. Build-environment secret/home/temp/credential/bearer redaction before hashing; standalone
    redaction helpers; private path in instruction redaction; unsafe source/artifact paths throw.
15. Release gate statuses (failed, blocked, skipped, pending, simulated, unverified),
    optional gate info, missing evidence, duplicate id, invalid status.
16. Declared `releaseGate` summary tamper detection + recomputation mismatch.
17. Diff changed source / artifact / version / channel; identical; ignore assembledAt;
    tampered input refused; inputs unmutated.
18. Deterministic normalization/sorted manifests/derived counts; aliases; validator never
    throws on `null`/`{}`/unknown-field manifests; `canonicalJson` order and errors.
19. Purity: only `node:crypto` imported; no fs/net/http/child_process/clock/random/process
    tokens; capability flags false; no runtime wiring.

**Verification outcomes (recorded in this worktree on 2026-12-23):**

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/sourceToBuildManifest.test.js` | **34 / 34 pass**, 0 fail, 0 skipped |
| `(cd packages/shall-product && node --test test/*.test.js)` | **1114 / 1114 pass**, 0 fail, 0 skipped |
| `npm test` (all workspaces) | **26 workspace suites; 3116 tests, 3067 pass, 0 fail, 49 skipped, 0 cancelled; exit 0** |
| `node scripts/secret-scan.mjs` | **1492 tracked text files, 0 findings** |

### 3.1 Honest limits (do not over-claim)

- **Pure core only.** No filesystem read, no real hash from disk, no build execution, no
  codesign/notarytool/Gatekeeper invocation, no DMG/ZIP opening, no install, no packaging,
  no network, no persistence, no runtime wiring. All facts are caller attestations.
- **Trust boundary.** Hashes/commits/dependencies/migrations/flags/signing/gates are trusted
  as supplied. Only contradictions between supplied records or explicit `attestations`
  comparisons detect a fabricated consistent fact. SHA-256 digests are unkeyed
  tamper-evidence, not signatures or authentication.
- **No verification of claims.** "developer-id/verified/notarized:true" is caller evidence,
  not a signature check. An unavailable platform is pending; this module cannot test it.
  `signing_overclaim` catches sibling-field contradictions, not a forged `verified` boolean.
- **R06 / elapsed is out of scope.** `testProfile` and `builtAt` are recorded facts; there is
  no real elapsed clock, sleep, benchmark, latency measurement, 30m/2h/8h/24h/7d/14d window,
  interruption tracking, flaky repair or clock compression. R06 real-elapsed evidence stays
  Deferred (0 real qualification days) and must be supplied by real measurement later.
- **R07 / R08 stay outside.** No independent reviewer identity, no installed-candidate
  inspection, no report verdict `NO-GO/LIMITED/GO`, no Arabic owner report. This core cannot
  make a GO decision or promise zero defects; missing mandatory requirements still block GO.
- **Redaction is pattern-based best effort**, not a classifier; it cannot prove an arbitrary
  caller-supplied string is harmless. It redacts before hashing within the fields it covers.
- **Schema is v1 and strict:** canonical sorted arrays, 40/64-hex object ids, 64-hex SHA-256,
  `dmg` requires `darwin`, artifact extension must match format, migration ordinals must be
  positive integers with hashes, passed required gates need an evidence reference, and the
  manifest's own `releaseGate` must match recomputation. Hand-written manifests that differ
  from the assembler's canonical shape are rejected.
- **Not wired, not merged, not R01 complete.** R01–R08 remain Deferred at candidate scope.
  This is BUILT · FIXTURE_TESTED only; no Kiorly access, no GO.

---

## 4. How a caller should use it

1. Gather the real candidate facts with real tooling (git commit/tree/branch, package lock
   SHA-256, dependency versions, migration files + head, artifact size/SHA-256 from the
   built DMG/ZIP, effective flags, environment, evidence references) and pass them with the
   build timestamp and hardware/test profile to `assembleSourceToBuildManifest(candidate,
   { now })` (or the injected-clock factory).
2. `validateSourceToBuildManifest(manifest)` checks digest/schema/internal consistency and
   returns `gateStatus` + `findings`/`blocks`. Keep the frozen manifest and its digest.
3. When a separate tool re-measures the candidate, pass `{ attestations }` to compare
   source/artifact/dependency/schema/flag claims; optionally pass `requiredFlags`.
4. Later, `diffSourceToBuildManifests(before, after)` shows changed source/artifact/version
   (and every other changed path) between two assembled candidates. Keep both digests.
5. Feed the manifest digest + gate findings into the broader R01 evidence matrix /
   `evidenceGate.js` / final release report. Do not treat this core's `ready` as a GO,
   independent verification, or a substitute for the installed-candidate and device proof.

What this enforces: a single canonical, immutable source-to-build record; honest missing
facts; separated gate statuses (mandatory skip ≠ pass); signing/notarization/ad-hoc honesty;
channel isolation; unavailable-platform pending; redacted build environment; tamper-evident
canonical digest; deterministic candidate diff; independent attestation comparison.

---

## 5. Next safe steps (outside this scope)

- Wire the assembler/validator only through a separately owned change (e.g. a release evidence
  collector that really reads git/files/artifacts/signature verification and feeds this pure
  core). Do not add a packed-candidate claim without real measurement.
- Combine the manifest digest with `releaseProvenance.js` (exact installed/running/available/
  tested candidate identity, DB migration and channel placement) and the P0-08 evidence gate;
  reuse valid evidence only with provenance and rerun affected suites on the exact candidate.
- Supply real R06 elapsed/perf evidence and R07 independent verification separately; keep
  R08's `NO-GO | LIMITED | GO` verdict for the final owner report.
- Do not mark R01 complete from unit tests: installed-candidate inspection, packaging,
  signing/notarization, real hardware/platform runs and device proof remain required.

---

## 6. Verification appendix

- Base revision: `60d63b8448675d8a1db5212d45a50b365a0e8ac1` (`60d63b8`, merge of R05 pure
  controlled-failure fault lab from w313).
- New files only: the two package files plus this document; no existing file is modified
  (`git status --short` shows only these three untracked new files on this branch).
- Package suite: `1114` tests / `1114` pass / `0` fail / `0` skipped (includes this module's
  `34` tests).
- Full workspace suite (`npm test`): **26 workspace suites, 3116 tests, 3067 pass, 0 fail,
  49 skipped, 0 cancelled, exit 0**. The run's log is `/tmp/w319-full-test.log` on this
  host. That pre-existing full-suite run rewrote the tracked evidence timestamp file
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with
  `git checkout --` (not part of this change), leaving only the three new files.
- Secret scan: `node scripts/secret-scan.mjs` passed — **1492 tracked text files, 0
  findings**; test secrets are constructed at runtime from parts so no token-shaped literal
  is in the tracked tree.
- Timeline/task: `SW-319/R01/FR-04` · tree `tree-5b69afa374319480`.
