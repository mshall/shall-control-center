# V10 C4 follow-up — owner-only read-only consolidated backup / recovery diagnostics

**Status:** BUILT · FIXTURE_TESTED — owner-only GET route over synthetic temp
SQLite + loopback IdP; focused tests 8/8, existing backup/restore/security
tests pass. **No UI, backup, verify, stage, restore, rehearsal, recovery,
decrypt, keychain, passphrase, migration, persistence, network or v3-client
change.** Not a pass verdict, recovery proof or qualification.
**Branch:** `swarm/c4-recovery-slice` · **Base:** `ade1975ed8d66d6c038e8bd43a2c952fc887df09`
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0
**Timeline:** tree tree-5b69afa374319480 · leaf `c4-backup-security`

## What was not exposed before

The existing owner routes already answer separate questions:

| Existing owner GET | What it answers |
|---|---|
| `GET /api/v1/v7/restore/readiness` | can this runtime run an isolated restore right now (capability + source facts, last in-memory apply outcome) |
| `GET /api/v1/v7/backups/status` | counts of the persisted encrypted backup ledger (`v7.backup.state.v1`) |
| `GET /api/v1/v7/readiness` | one `backup` observation (7-day freshness / 30-day verified-restore window) |
| `GET /api/v1/v7/backups/security` | the isolated-restore security metadata |

There was no owner-only bounded, content-free view that consolidates the
**persisted evidence** the recovery story already writes: the digest-checked
backup ledger (archive integrity references, staging leftovers), the legacy
full-DB `backups` rows, the persisted `recovery_tests` restore/rehearsal drill
rows (synthetic rows excluded from evidence), and the revoked-device ledger.
This slice adds that read-only projection only; it adds no backup/restore
capability and triggers nothing.

## Route contract

`GET /api/v1/v7/recovery/diagnostics`

The central auth gate in `app.js` still runs first: signed-out → `401
auth/not-signed-in`; signed-in non-owner → `403 authz/route-not-wired`; the
instance owner is admitted. No non-GET method is registered, so owner
POST/PUT/PATCH/DELETE reach Hono's `404`. No second auth path is added and no
query/body/header can select an owner, tenant, path or clock.

Strict query: only a single optional `limit` is accepted (integer 1..50,
default 10). Any other key, a duplicated key or a malformed value answers
`400` with a fixed code and a fixed message; the raw input is not echoed.

| Fixed 400 code | Meaning |
|---|---|
| `recovery_diagnostics/invalid_query` | query may contain only a single optional `limit` parameter |
| `recovery_diagnostics/invalid_limit` | `limit` must be an integer from 1 to 50 |
| `recovery_diagnostics/unavailable` | 500 for an invalid injected clock or an unexpected internal failure |

Every response carries `cache-control: no-store`.

## Sources read (SELECT only)

* `workforce_settings['v7.backup.state.v1']` — the persisted encrypted backup
  ledger. Schema/version (`shall.v7Backup.state.v1` v1) and the canonical-JSON
  SHA-256 digest are re-verified exactly like the C4 backup runtime loads them;
  a mismatch is reported as a fixed code and the contents are **not** projected.
* `backups` — legacy full-DB backup rows: counts by status, size, latest
  timestamps, integrity-hash presence (never the destination path).
* `recovery_tests` — persisted restore/recovery drill rows: finished /
  unfinished, ok / failed / synthetic / invalid result, latest verified time,
  orphan `backup_id` references. At most the newest 500 rows are classified and
  `scanTruncated` says so; counts describe the scanned window.
* `devices` — count of revoked device rows only (the restore security gate
  refuses backups that predate a revocation).

No file is opened: archive existence and archive bytes are **not** checked.
No key, passphrase, Keychain, decrypt or network call is involved.

## Projection shape (`shall.recoveryDiagnostics.v1`)

Top level: `schema`, `version`, `route`, `readOnly: true`, `advisoryOnly: true`,
`actionsAvailable: false`, `automaticActions: []`, `asOf`, `nowMs`, `limits`,
`summary`, `state`, `backup`, `staging`, `security`, `retention`,
`legacyBackups`, `recoveryDrills`, `findings`, `recommendedOwnerActions`,
`limitations`.

* **state** — `stateKey`, `present`, `available`, `code` (`null` when the
  ledger is valid; `backup_state_missing`, `backup_state_unreadable`,
  `backup_state_schema_mismatch`, `backup_state_shape_invalid`,
  `backup_state_digest_mismatch`), `schemaVerified`, `digestVerified`,
  `savedAt`.
* **backup** (only when the ledger is available) — `count`, `duplicateIds`,
  `malformedRecords`, `totalBytes`, `missingArchiveSha256`,
  `missingCreatedAt`, `futureCreatedAt`, `withIdempotencyKey`, `bySource`,
  latest/oldest timestamps and ages, and a `recent` sample. Each sample has an
  opaque id, createdAt/ageMs, bytes, `archiveSha256Present`, `sourceCount`,
  `manifestFileCount`, `lossCount`, `idempotencyKeyPresent` only. No manifest
  path, archive file name, account id, loss path or hash is copied.
* **staging** — `total`, `pending`, `committed`, `stalePending`,
  `futurePending`, `pendingMissingArchive`, `missingCreatedAt`, and a `recent`
  sample (oldest pending first) with opaque ids and date/count fields only.
* **security** — epoch counts per domain (`access`, `device`, `publication`),
  `revokedCount`, `publishedCount`, `revokedDeviceRows`.
* **retention** — `configured`, `keepLast`, `keepDays`, `appliedAt`,
  `removedCount`.
* **legacyBackups** — `tablePresent`, `readable`, `total`, `completed`,
  `failed`, `other`, `totalBytes`, `latestAt`/age, `latestCompletedAt`/age,
  `missingIntegrityHash`, `byStatus`, and a bounded `recent` sample
  (`integrityHashPresent` boolean, never the hash/destination).
* **recoveryDrills** — `tablePresent`, `readable`, `totalRows`, `scannedRows`,
  `scanLimit`, `scanTruncated`, `completed`, `unfinished`, `validResults`,
  `ok`, `failed`, `synthetic`, `invalidResult`, `latestVerifiedAt`/age,
  `latestFailedAt`, `latestAt`, `orphanBackupReferences`, and a bounded
  `recent` sample. Raw `result_json` is never copied.
* **limits** — `limit`, `maxLimit: 50`, `truncated`, `truncatedLists`
  (names: `backup.recent`, `staging.recent`, `legacyBackups.recent`,
  `recoveryDrills.recent`). Counters stay exact while returned lists stay
  capped.

### Findings (fixed codes, fixed text, counts only, sorted critical → warning → info, then code)

| Severity | Code |
|---|---|
| critical | `backup_state_integrity_failed`, `restore_drill_failed` |
| warning | `backup_state_missing`, `no_encrypted_backup_recorded`, `backup_timestamp_invalid`, `encrypted_backup_stale`, `backup_timestamp_in_future`, `backup_integrity_reference_missing`, `backup_id_duplicate`, `backup_state_entry_malformed`, `restore_staging_pending`, `restore_staging_stale`, `restore_staging_archive_missing`, `legacy_backup_not_completed`, `legacy_backup_integrity_missing`, `restore_drill_not_recorded`, `restore_drill_stale`, `recovery_test_result_invalid`, `legacy_backup_table_unreadable`, `recovery_test_table_unreadable` |
| info | `revoked_devices_present`, `backup_retention_unset`, `restore_drill_synthetic_ignored`, `recovery_test_unknown_backup`, `recovery_test_scan_truncated` |

`summary.status` is `nominal` only when there is no warning or critical;
otherwise `attention`. Every finding has `automaticAction: 'none'` and a fixed
`recommendation` whose text tells the owner which existing owner route to use;
nothing is executed. `recommendedOwnerActions` de-duplicates those by
recommendation code with `automatic: false`.

### Thresholds / determinism

Fixed thresholds mirror the execution-readiness defaults: backup 7 days,
verified restore drill 30 days, uncommitted restore staging 24 hours, future
skew 60 seconds. The injected clock (`now`) is the only time source: the same
snapshot + clock + limit always produces identical JSON. Synthetic
`recovery_tests` rows (`result.synthetic === true`) are counted but never
treated as verified restore evidence, matching `GET /api/v1/v7/readiness`.

### Honest limitations (also returned in `limitations`)

* Read-only advisory projection; it never starts a backup/verify/preview/stage/
  restore/rehearsal/recovery run and writes nothing.
* The ledger digest is an unkeyed SHA-256 consistency check, not a MAC; it does
  not prove archive bytes exist or still match `archiveSha256` (that remains
  the existing verify / isolated restore apply route).
* Archive contents are never opened, so archive corruption is not detected.
* This is not a pass verdict, recovery proof or qualification. The existing
  `restore/readiness`, `backups/status` and `readiness` routes remain
  authoritative.
* `recovery_tests` classification scans at most the newest 500 rows and reports
  `scanTruncated`; counts then describe the scanned window.

## Verification (local-only, synthetic)

* `node --test apps/local-runtime/test/v10-c4-recovery-diagnostics.test.js`
  — **8 tests, 8 pass, 0 fail** (pure projection, anomalies/bounds, ledger
  integrity, strict query, input validation, real `createApp` + loopback IdP
  HTTP auth 401/403/200/non-GET 404 + deterministic read-only projection +
  DB footprint unchanged + no secret/path/hash echo, static safety, app.js
  line budget).
* Existing backup/restore/security focused batch — **21 tests, 20 pass, 0
  fail, 1 skipped** (`v7-context-backup-wiring`, `v10-r02-backup-restore-runtime`,
  `v10-r02-isolated-restore-wiring`, `v10-r02-isolated-restore`,
  `v10-r02-restore-evidence-contract`).
* Existing readiness/security/pin batch — **45 tests, 45 pass, 0 fail**
  (`v10-pwr-readonly-wiring`, `v7-p002-queue-goals-extraction`,
  `v7-p007-readiness-runtime`, `v10-r02-account-security-runtime`,
  `v64-security-matrix`).
* Existing diagnostics/restore-UI/help regression batch — **41 tests, 40 pass,
  0 fail, 1 skipped** (`v10-c3-context-governance-diagnostics`,
  `v10-c1-governance-diagnostics`, `v7-mission-notification-plan`,
  `v10-r02-isolated-restore-ui`, `v7-help-independent-review`,
  `v10-b4-reliability-diagnostics`).
* `node scripts/secret-scan.mjs` — tracked-tree scan passes, 0 findings.
* No full L4 run (per slice instruction); no push/PR/merge/fetch/gh; no network,
  Keychain, credentials, live data or real backup/restore was touched.

## app.js registration and pin failures

Same-line additive edits keep the exact **16374-line** budget:

* one appended import on the existing restore import line:
  `registerV7RecoveryDiagnosticsRoute` from `./recoveryDiagnostics.js`;
* one appended registration on the existing restore registration line:
  `registerV7RecoveryDiagnosticsRoute(app, { db, now: v7NowFn })`.

Stats before → after (base `ade1975e` → candidate):

| | bytes | sha256 |
|---|---|---|
| `apps/local-runtime/src/app.js` before | 1011928 | `d4d284c23e450403db620d08bbffb0770c0da92293724f6516d34c4d815eaadb` |
| `apps/local-runtime/src/app.js` after | 1012070 | `8976bd118e124ad697bb721d4bbfae3bc17429a0551a6c13572a2844e293ab49` |

Line count stays **16374** (0 added lines, 2 same-line edits).

Residual pin failures because the app.js byte/sha pins were not refreshed in
this slice (same pattern as the prior slices, which had a separate pin-refresh
commit):

* `v10-r05-additional-fault-evidence.test.js` (1 fail — evidence JSON fingerprint bytes)
* `v10-r05-watchdog-quota-validation.test.js` (1 fail — evidence JSON fingerprint bytes)
* `v10-help-pwr-v145-independent.test.js` (2 fails — v1.4.6 source identity app.js sha)
* `v7-help-pwr-v144.test.js` (2 fails — app.js wave2 pins)
* `v10-r05-strict-nine-scenario-validation.test.js`, `v10-r05-strict-unified-report-independent-validation.test.js`, `v10-high-findings-ledger-validation.test.js` still pass individually.

Those pin refreshes (plus the R01 real-source manifest, which was not
regenerated) remain lead work; this slice did not touch `reports/`, pins,
R01, or v3-client.

## What remains

* Pin refresh / R01 manifest regeneration by the lead (see above).
* No UI/panel; no UI help article or trigger was added.
* Archive byte existence/integrity, post-restore account evidence and restore
  qualification remain the existing verify / preview / stage / restore routes.
* The broader C4 gaps (W581-F2 unkeyed seals, W581-F3 column-name-only scan,
  W581-F4 metadata rows, legacy archive blocked with `account_manifest_missing`)
  are unchanged by this read-only slice.
