# V10 R02 — sealed restored-runtime manifest proof (SW-398/R02)

**Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` — one real synthetic isolated restore (67-schema temp SQLite + temp dataDir) now emits a **SHA-256 sealed restored-runtime manifest** derived from the actual restored state and maps it, after verification, into `restoreDrill`. The real `restore → adapter → restoreDrill` verdict is `blocked` with **exactly 2 honest blockers: `account_manifest_missing` ×2**. `runtime_manifest_missing` is resolved without weakening the evaluator; `checks.runtime.ok === true` with zero violations. **No restoreDrill pass and no R02 qualification is claimed.**
**Branch:** `swarm/v10-r02-sealed-runtime-manifest` · **Base:** `cc931fb` · **Worktree:** `.worktrees/worker-398-runtime-manifest`
**Task:** `SW-398/R02` · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · SQLite 3.51.3
**Inputs:** w372 doc/test (`v10-r02-restore-evidence-contract.md`, blocked 3), `apps/local-runtime/src/isolatedRestoreService.js`, `restoreEvidenceAdapter.js`, `packages/shall-product/src/restoreDrill.js`, `packages/shall-backup/src/encryptedBackup.js` (`planRuntimeRestore`).

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | Modified — emit report-embedded **`runtimeManifest`** for a fully verified restore; the manifest is SHA-256 sealed over canonical JSON from actual restored schema/table/file/version/runtime state; new `verifyRestoreRuntimeManifest({targetDir})`; new `ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA` + `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`; runtime collections sealed with the product's existing `planRuntimeRestore`; `runtimeSnapshot` now reports sealed/unsealed truthfully |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | Modified — new `verifyServiceRuntimeManifest(manifest, {targetAfter})`; `mapServiceRestoreToDrillInput` maps `targetAfter.runtime` only from a manifest whose seal and restored-state facts verify against the caller-collected actual target manifest |
| `apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js` | **NEW** — real restore → sealed manifest → adapter → restoreDrill; seal/field checks; 3→2 blocker proof; tamper/reseal/unknown/missing negative controls |
| `apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js` | Minimal expectation update only — runtime snapshot assertions, `runtime` check ok, blockers `3 → 2` (`account_manifest_missing` ×2); pending-restore expectations unchanged (still has `runtime_manifest_missing`) |
| `docs/implementation/workstreams/v10-r02-runtime-manifest-proof.md` | **NEW** — this handoff |

**Not changed:** `packages/shall-product/src/restoreDrill.js` (evaluator untouched — 42/42 existing tests unchanged), `app.js`, UI, routes, migrations, dependencies, manifests, indexes. No new file is added under `restore-audit/` (the manifest is embedded in the existing `recovery-report.json`, so the existing audit-directory listing assertion in `v10-r02-isolated-restore.test.js` still holds). The service remains additive and not runtime-wired; the adapter is direct-import only.

## 2. Emitted manifest — actual restored state only

The manifest is built **after** `verify_restored` has passed (DB integrity/FK check, post-restore schema/data comparison, profile file hash/mode verification) and is emitted **only for a fully verified restore** (`schemaVerified === true`). A `migrateOnRestore:false` pending restore keeps `runtimeManifest: null` and `runtimeSnapshot.sealed: false` — its `runtime_manifest_missing` blocker is intentionally unchanged.

`report.runtimeManifest` (also returned as `restored.runtimeManifest`) has schema `shall.isolated-full-restore.runtime-manifest.v1`, `version: 1`, `generatedAt`, and:

| Field | Actual source |
|---|---|
| `versions.app {name, version}` | root `package.json` of this checkout |
| `versions.runtime {name, version}` | `apps/local-runtime/package.json` |
| `versions.node`, `versions.sqlite` | `process.version`, `process.versions.sqlite` |
| `restoredState.databaseFile` | restored DB target name (`shall-control-center.db` in the test) |
| `restoredState.schemaVersion` | restored `schema_migrations` count after migration |
| `restoredState.migrationHead` | last restored `schema_migrations` version (the actual migration head) |
| `restoredState.migrationCount`, `restoredState.migrationsSha256` | ordered restored migration list count + sha256(canonicalJson(list)) |
| `restoredState.tableCount`, `rowCount`, `byteCount`, `tablesDigest` | `databaseSummary(db)` of the actual restored DB (`tablesDigest = sha256(canonicalJson(tables))`) |
| `restoredState.tables[{name, rows, bytes, sha256}]` | every actual restored non-`sqlite_%` table except `schema_migrations` (same table digest/count/bytes the service already verified) |
| `restoredState.profileFiles[{path, bytes, sha256, mode}]` | actual post-restore file read + `lstat` (bytes/sha/mode of each restored profile file) |
| `restoredState.profileFilesDigest` | sha256(canonicalJson(profileFiles)) |
| `runtime.sealed`, `runtime.pendingReconciliation` | `true` (sealed runtime evidence, see below) |
| `runtime.collections {schedules, devices, approvals, inFlightWrites}` | actual restored `schedules`, `devices`, `approvals` table rows, sealed via `planRuntimeRestore`; `inFlightWrites` is honestly `[]` because the restored product schema has no persisted in-flight-write table |
| `runtime.counts` | collection lengths (same as the restored table row counts for schedules/devices/approvals) |
| `runtime.derivation` | human-readable source/sealing explanation |
| `seal {algorithm: 'sha256', canonicalization: 'canonicalJson', digest}` | `digest = sha256(canonicalJson(manifest without seal))` |

Only reconciliation-relevant fields of the runtime rows are copied (row `id` and `state`/`status`, plus a non-empty `revoked_at` for devices) — not free-text or secret-bearing columns.

### Runtime sealing semantics

`runtime.collections` is produced by the product's existing pure `planRuntimeRestore(runtime, {backupSecurity, currentSecurity})` from `packages/shall-backup/src/encryptedBackup.js` — the same function the V7 encrypted backup path uses:

- every actual restored record becomes `active: false`, `pendingReconciliation: true`, `state: 'pending_reconciliation'`;
- records whose subject is revoked in the real backup/current security ledger stay `state: 'revoked'` (in the test, `device:d1` from the real `SECURITY.revoked` list is `revoked`; `device:d2` is `pending_reconciliation`);
- schedules get `enabled:false`, `nextRunAt:null`; devices `trusted:false`, `enabled:false`; approvals `effective:false`, `effectiveAt:null`, `requiresReapproval:true`; in-flight writes would get `inFlight:false`, `replayable:false`.

In the new fixture the sealed counts are `{schedules:1, devices:2, approvals:1, inFlightWrites:0}`.

## 3. Verification — `verifyRestoreRuntimeManifest({targetDir})`

1. `verifyRestoreAuditChain({targetDir})` — the receipt chain binds the recovery-report bytes (and the report embeds the manifest).
2. Recompute the manifest seal from canonical JSON without `seal`; mismatch → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`.
3. Re-derive every restored-state fact **from the actual target DB and profile files**: schema version/migration head/count/migrations sha, every table count/bytes/digest and full table list, every profile file's bytes/sha256/mode + digest, and the sealed runtime collections recomputed from the actual restored runtime tables via `planRuntimeRestore`.
4. Any difference → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`.

Returns `{ok:true, schema, sealDigest, manifest, schemaVersion, migrationHead, tableCount, rowCount, byteCount, runtimeCounts}`.

The seal is an **evidence integrity check, not a signature or secret-key authentication**. The receipt chain and the seal are unkeyed SHA-256, like the existing restore-audit chain; a forger who rewrote every hash (report, receipt chain, seal) could produce a different self-consistent body. Verification detects partial/accidental tamper, a report change with a stale seal, a seal change with stale content, and a manifest that disagrees with the actual restored DB/files. It does not authenticate the host.

## 4. Adapter mapping — no evaluator weakening

`restoreEvidenceAdapter.js` adds:

- `verifyServiceRuntimeManifest(manifest, {targetAfter})` — validates schema/version, the SHA-256 seal over canonical JSON, all four runtime collections + declared counts, and compares `restoredState` against the caller-collected actual `targetAfter` manifest: schema version + migration head, table list/row counts/bytes, table digest coherence, row/byte totals, profile file hashes/sizes/modes, and runtime collection row counts. Returns `{ok, problems, runtime}`; any problem yields `runtime: null`/`ok:false`.
- `mapServiceRestoreToDrillInput` adds `targetAfter.runtime = manifest.runtime.collections` **only when** that verification succeeds. Otherwise `targetAfter.runtime` stays absent and `restoreDrill` reports `runtime_manifest_missing` exactly as before. `sourceBefore.runtime` is deliberately not invented (no source runtime proof exists); the evaluator's runtime check validates the restored target collections and does not require source runtime evidence.

`packages/shall-product/src/restoreDrill.js` was **not modified**. Direct evaluator tampering (e.g. `device.trusted = true` after mapping) still produces `restoreDrill/device_trusted`; resealing a manifest with `device.active = true` still produces `restoreDrill/runtime_active`.

## 5. Verdict and blockers

Real synthetic fixture, complete 67→67 restore with current security ledger:

| Check | Result |
|---|---|
| isolation, backup, restore, space, schema, data, files, audit, exclusions, measured | **ok** |
| **runtime** | **ok** — sealed manifest verified; `allInactive:true`; violations `[]`; counts restored `{schedules:1, devices:2, approvals:1, inFlightWrites:0}` |
| security | **not ok** — `account_manifest_missing` ×2 (sourceBefore + targetAfter) |
| verdict | **blocked**; `blockers.length === 2`; only `account_manifest_missing` ×2; `diff.identical === false` |

**The account blocker remains honest:** the product has no account consent/revocation epoch model; the service records typed nulls/reasons in `securitySnapshot` and the adapter still omits `account` on both manifests. **No restoreDrill pass / R02 qualification is claimed.** The pending restore test keeps its 5 blockers (restore incomplete + skipped step + account ×2 + runtime missing).

## 6. Negative controls (new test)

| Control | Observed |
|---|---|
| delete `report.runtimeManifest` | blocked; `account_manifest_missing` ×2 + `runtime_manifest_missing` ×1 |
| unknown schema / `sealed:false` manifest | blocked; `runtime_manifest_missing` ×1 |
| mutate `devices[…].active = true` without resealing | seal mismatch (`runtime_manifest_seal_mismatch`); adapter omits runtime → blocked, `runtime_manifest_missing` ×1 |
| mutate `active = true` **and reseal** | seal verifies; evaluator still blocks with `runtime_active`, `checks.runtime.ok === false` |
| mutate `trusted = true` and reseal | blocked with `device_trusted` |
| mutate `restoredState.rowCount` and reseal | adapter rejects (`runtime_manifest_row_count_mismatch`) → `runtime_manifest_missing` ×1 |
| direct `evaluated.input.targetAfter.runtime.devices[…].trusted = true` | blocked with `restoreDrill/device_trusted` (evaluator not weakened) |
| tamper report file and recompute the unkeyed receipt chain | chain passes, manifest seal still fails → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` |
| flip a report byte without recomputing the chain | `ERR_RESTORE_AUDIT_TAMPERED` |
| change the restored DB (`UPDATE devices SET name=…`) after manifest emission | `verifyRestoreRuntimeManifest` re-reads real state → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` |

The seal digest is recomputed on every restore (it covers `generatedAt`/elapsed-dependent content; e.g. a run produced `678d9d62876e636b…`); the full digest is in the report. Manifest fixture: `tables=168 rows=16 bytes=3115`.

## 7. Verification commands (this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js` | **1 test, 1 pass, 0 fail**; diagnostic `blocked (2 blockers: {"account_manifest_missing":2})`, runtime counts `{schedules:1, devices:2, approvals:1, inFlightWrites:0}` |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js` | **1 pass, 0 fail**; diagnostic `blocked (2 blockers: {"account_manifest_missing":2})` (was 3 blockers: account ×2 + runtime ×1) |
| `node --test apps/local-runtime/test/v10-r02-isolated-restore.test.js` | **4 pass, 0 fail** (unchanged test) |
| `node --test packages/shall-product/test/restoreDrill.test.js` | **42 pass, 0 fail** (evaluator unchanged) |
| `node --test apps/local-runtime/test/*.test.js` | **1917 tests, 1855 pass, 1 fail, 61 skipped, 0 cancelled**; the single failure is `v64-owner-migration.test.js` (`fetch failed` / `ECONNRESET`, 19.5 s, known transient) — re-run alone: **14 pass, 0 fail** |
| `npm test` (all workspaces) | **exit 0** — all workspaces pass; local-runtime 1917 tests · 1856 pass · 0 fail · 61 skipped (§7.1) |
| `node scripts/secret-scan.mjs` | **passed: 1714 tracked text files, 0 findings** (current tree only) |
| `git diff --check` | clean |

### 7.1 Full-suite / secret-scan results

`npm test` (all workspaces): **exit 0** — all workspace suites pass; the local-runtime suite reports **1917 tests · 1856 pass · 0 fail · 61 skipped · 0 cancelled** (same suite run directly also passed cleanly on the final code). An earlier concurrent run (focused tests were running in parallel) hit two unrelated `ECONNRESET` transients (`v64-owner-migration.test.js`, `v7-p007-readiness-independent.test.js`); each re-ran alone with 0 failures and the clean sequential rerun was fully green.
Secret scan result: **passed: 1714 tracked text files, 0 findings** (current tree only).

## 8. Limits / not claimed

- Synthetic temp-only: temp SQLite DB through all 67 migrations, temp dataDir, synthetic rows/files/modes/security epochs. No owner runtime, real account, network or real secret.
- Service still additive, **not runtime-wired**; adapter direct-import only. No HTTP/UI/packaged-app/host-restart evidence. No app.js / UI / migration edit.
- The manifest is **evidence only**: it does not itself pause or rewrite restored DB rows. `runtime.collections` is the existing pure `planRuntimeRestore` projection of the actual restored runtime rows (restored data stays byte-identical to source, as the data check requires). A future runtime integration must honor the sealed runtime manifest before activating any restored runtime record.
- `inFlightWrites` is `[]` because this product schema has no persisted in-flight-write table; this is not a claim about any unpersisted runtime collection.
- No `sourceBefore.runtime` evidence exists; the adapter does not fabricate it. `restoreDrill` validates the restored runtime collections without requiring source runtime counts (existing evaluator contract).
- `versions.app`/`versions.runtime` are the actual package metadata of the restoring checkout, not signed build provenance/attestation.
- The seal is unkeyed SHA-256 consistency, not authentication; see §3.
- Account consent/revocation epoch evidence remains **unavailable product proof**. The 2 account blockers remain and no pass is claimed.
- A pending restore intentionally gets no sealed runtime manifest (`runtime_snapshot.sealed:false`), so its `runtime_manifest_missing` blocker is preserved.
- `restoreDrill.js` and its 42 tests were not modified; existing 4 isolated-restore tests passed unchanged.
