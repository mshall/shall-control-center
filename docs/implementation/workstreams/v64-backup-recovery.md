# V6.4 Backup & Recovery — 0064, emergency runtime tables, auxiliary profile stores

**Worker:** `w106-backup-recovery` · **Branch:** `swarm/v64-backup-recovery` · **Base:** `816cf38`
**Prior commit:** `7bf9947` (fixture + evidence) · **Follow-up base:** `7bf9947`
**Worktree:** `.worktrees/worker-106-backup-recovery`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-backup-recovery`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** **VERIFIED_TEST (synthetic mkdtemp profiles only)** — not merged; no live owner profile, no off-device or in-place restore.

## Scope

Follow-up changes (on top of `7bf9947`):

- `packages/shall-backup/src/index.js` — auxiliary profile-store collection + validation,
  manifest entries/hashes, encrypted payload entries, verify/restore checks.
- `packages/shall-backup/test/auxiliary-profile-stores.test.js` — new library tests (7).
- `apps/local-runtime/test/v64-backup-recovery.test.js` — previous gaps now asserted as covered.
- `scripts/verify-backup-roundtrip.mjs` — shared full-state fixture now also seeds/validates the
  two auxiliary stores and adds two roll-up checks.
- `scripts/backup.mjs` — operator output lists included/missing auxiliary stores.
- `reports/evidence/v64-backup-recovery-2026-12-22.json` — regenerated evidence.
- `docs/implementation/workstreams/v64-backup-recovery.md` — this handoff.

No changes to `app.js`, `v3-client.js`, any migration, package.json, or an owner DB. No package
dependency was added (`shall-backup` still imports only Node built-ins and `node:sqlite`).

## Verdict

Synthetic full-state profile with **all 64 migrations**, **169 non-empty tables / 264 rows**,
plus both auxiliary stores: **38/38 checks pass, verdict verified**.

| Result | Value |
|---|---|
| Migrations in manifest & restored DB | **64** (`0001` … `0064_v64_resource_shares`) |
| Main-DB tables compared | **169** (165 migration tables + 4 emergency runtime tables), 264 rows, all match |
| `PRAGMA integrity_check` / `foreign_key_check` | `ok` / **0** violations |
| Restored DB SHA-256 | `9abdd1c63c5933e7651b69f74ddc762ad63d5f1d244ca1660e94684a1a7874d5` |
| Archive | 3,262,586 bytes, AES-256-GCM |
| `repair-audit.sqlite` | 24,576 bytes, SHA-256 `42629aa2…6315a3`, integrity `ok`, `repair_audit=1`, `repair_ledger=1`, restored byte-identically |
| `plugin-connections.json` | 537 bytes, SHA-256 `e9058473…44ac0`, envelope v1, 1 scope / 1 connection, restored byte-identically |
| Manifest | 9 keys incl. `auxiliaryStores`; carries names, sizes, SHA-256 and validation counts only — no `base64`, row content or markers |
| Pre-V6.4 backup | 61 migrations → verifies, restores (`ok`), then migrates 0062/0063/0064 → 64 with tenant preserved |
| Focused evidence checks | **38/38**, zero failed; negative probes include auxiliary tamper (2 new) |

Evidence: `reports/evidence/v64-backup-recovery-2026-12-22.json`
(`generatedAt 2026-12-22T01:14:47.587Z`, `verdict: verified`).

## Auxiliary-store contract (new)

The allow-list is exported as `AUXILIARY_STORE_DEFINITIONS` from `@shall/shall-backup`:

| name (exact, relative to `dirname(dbPath)`) | kind | validation |
|---|---|---|
| `repair-audit.sqlite` | `repair-audit-sqlite` | SQLite `PRAGMA integrity_check == ok`; required tables `repair_audit` and `repair_ledger`; row count for every user table |
| `plugin-connections.json` | `plugin-connections-metadata` | JSON envelope `format=shall.plugin-connections.metadata`, `version=1`; allow-listed top-level/scope/state keys; all state arrays; no credential-like field name anywhere (recursive camelCase-aware scan); counts scopes/attempts/connections/audit entries |

### Manifest / payload shapes

`manifest.auxiliaryStores` (plaintext, no file bytes):

```json
{
  "name": "repair-audit.sqlite",
  "kind": "repair-audit-sqlite",
  "present": true,
  "bytes": 24576,
  "sha256": "<64 hex>",
  "validation": { "integrity": "ok", "tables": [
    { "name": "repair_audit", "rows": 1 }, { "name": "repair_ledger", "rows": 1 }
  ] }
}
```

`plugin-connections.json` uses the same entry shape with
`validation: { format, version, scopes, attempts, connections, auditEntries }`.

A missing optional store is still represented: `{ "name", "kind", "present": false }` — no
`bytes`/`sha256`/`validation`, and no payload entry.

Encrypted payload gains `auxiliaryStores: [{ ...manifestEntry, base64 }]` (only for `present:true`).
`verifyBackup` returns `auxiliaryFileCount` and `auxiliaryStores` summaries (name, bytes, sha256,
validation); `restoreBackup` returns `auxiliaryStoresRestored`.

### Missing / corrupt / unsafe handling

- **Missing** file: backup succeeds; manifest records `present:false`; restore creates nothing.
- **Present and valid**: bytes are read once, validated from those exact bytes, encrypted in the
  payload, and hashed/summarised in the manifest.
- **Present but corrupt/unsafe**: `createBackup` throws (fail-closed, no archive and no `.snapshot.db`
  left). Cases: non-SQLite / failed integrity / missing `repair_ledger`, invalid JSON, wrong envelope,
  unexpected fields, credential-like field (e.g. `accessToken`), symlink or non-regular file,
  >64 MiB per store.
- **Archive tamper**: `verifyBackup` recomputes SHA-256/size, cross-checks payload vs manifest
  validation, **re-validates the decoded bytes** (SQLite integrity/counts or JSON envelope/secret
  scan), and rejects missing/extra/duplicate/unknown store entries. `restoreBackup` calls the same
  validation before creating its target directory.
- **Restore conflicts**: an existing target file with the same bytes is accepted (idempotent);
  different bytes or a symlink/non-regular target is refused without overwriting. Auxiliary files
  written before a later failure are removed with the temp DB. Restored aux files are re-hashed and
  written mode `0600`.
- **No vault/keychain secrets**: only the two exact allow-listed files are read. Arbitrary
  data-dir credential files (tested with `vault-secrets.json` and `.env`) never enter the payload,
  manifest or restored directory. `plugin-connections.json` validation additionally refuses a
  credential-like field name and requires the known metadata envelope. Credentials remain in the OS
  vault/keychain, which is intentionally not backed up.
- **Backward compatibility**: archives without `auxiliaryStores` in payload/manifest verify and
  restore exactly as before (tested by deleting both fields from a new archive and re-encrypting).

## Coverage (full-state evidence)

| Area | In backup? | Verified |
|---|---|---|
| 64 migrations / schema + all 169 main-DB tables | Yes | manifest list = source = restored; 264 rows content-hash match; restore validates migration count |
| 0064 `shall_resource_shares` + `shall_resource_share_audit` | Yes | 1 + 1 rows match |
| V6.4 identity tables (0062), V65 goals tables (0063) | Yes | included in all-table digest |
| 4 runtime `emergency_*` tables (`ensureEmergencySchema`, **not** a migration) | Yes if present before backup | 1 stop / 1 freeze-scope / 1 target / 2 events match; stored in main DB |
| `<dataDir>/attachments/**` | Yes | encrypted; 1 file; restored bytes/metadata match |
| `<dataDir>/repair-audit.sqlite` | **Yes (new)** | manifest entry + hash + integrity + `repair_audit`/`repair_ledger` counts; restored byte-identical |
| `<dataDir>/plugin-connections.json` | **Yes (new)** | manifest entry + hash + safe envelope/counts; restored byte-identical, mode 0600 |
| OS keychain/vault, other data-dir files | No (by design) | explicitly not read/included |

The shared `scripts/verify-backup-roundtrip.mjs` now creates both auxiliary stores after seeding the
main DB, records their source hashes, checks the manifest entries/validation after `verifyBackup`,
checks restored bytes + SQLite integrity/row counts before app boot, and adds
`auxiliaryStoresManifestMatchesSource` and `auxiliaryStoresRestoredByteIdentical` roll-up checks.
It also updates the limitations/not-claimed text. The old stale `backup-restore-full-state-…`
report was not edited (outside this branch's file scope).

## Tests run (final follow-up)

```bash
cd .worktrees/worker-106-backup-recovery

# backup library suite (34 previous + 7 new = 41)
node --test packages/shall-backup/test/*.test.js
# → tests 41 · pass 41 · fail 0

# focused V6.4 backup/recovery evidence
SHALL_V64_BACKUP_RECOVERY_EVIDENCE=1 \
  node --test apps/local-runtime/test/v64-backup-recovery.test.js
# → pass 1 top-level · 38 internal checks · verdict verified · 169 tables · 264 rows · 64 migrations

# shared full-state roundtrip (app-state-roundtrip) — 11/11 passed after aux addition

# full local-runtime suite
cd apps/local-runtime && node --test test/*.test.js
# → tests 699 · pass 689 · fail 0 · skipped 10
```

**Worktree note:** this worktree has no installation of its own. A gitignored, uncommitted
`node_modules/@shall/shall-backup -> ../../packages/shall-backup` symlink was created locally so
`@shall/shall-backup` resolves to this worktree's edited source rather than the parent checkout's
`node_modules`. The integrator's merged tree already links workspace packages normally.

## New library tests (`auxiliary-profile-stores.test.js`, 7)

1. present valid stores: encrypted payload, manifest hashes/validation, no bytes/markers in
   manifest, restore is byte-identical, audit rows read back, metadata readable, arbitrary vault
   files excluded.
2. both missing: manifest `present:false`, restore creates none.
3. one present / one missing: only the present store is carried/restored.
4. corrupt/unsafe source: invalid JSON, credential field, unsupported envelope, non-SQLite audit,
   missing ledger table, symlink — all fail `createBackup` with no archive/snapshot.
5. tampered archive: payload bytes, manifest hash, missing payload entry, absent-entry payload,
   manifest row count mismatch, invalid SQLite with updated hashes, actual row-count mismatch,
   secret-injected metadata — all rejected before a restore target exists.
6. restore conflict: different existing aux file refused, partial new file cleaned, DB not
   published, dangling-symlink target not written through.
7. legacy archive without `auxiliaryStores` fields still verifies/restores.

## Remaining limits / not claimed

- Synthetic mkdtemp profiles only; no live owner DB, browser/UI, scheduler, off-device destination,
  restore-in-place or disaster-recovery drill.
- Auxiliary SQLite is copied **byte-for-byte after validation** (not `VACUUM INTO`). The drill closed
  source stores first and did not exercise concurrent repair-audit writers or an uncheckpointed
  `-wal`/`-shm` sidecar. Existing `repair-audit.sqlite` writers use SQLite's default rollback journal.
- Main DB remains the VACUUM snapshot; attachments and auxiliary bytes are copied directly.
- `plugin-connections.json` validation is an envelope allow-list plus secret-like key-name scan;
  allowed fields are not deep-validated against the connection lifecycle. It relies on the producer's
  no-secrets contract (credentials in the OS vault). A tampered file with a secret value inside an
  allowed text field is not detectable by key name alone.
- Fail-closed source validation: one corrupt/unsafe optional auxiliary store blocks the whole backup
  until fixed or removed; it is never silently dropped. Missing stores are allowed.
- `BACKUP-DEF-04` remains: `manifest.counts` still has only the 9 hard-coded tables (all 169 table
  names and 64 migration names are present). Attachment file hashes remain only inside the encrypted
  payload; auxiliary store hashes are now in the plaintext manifest. Per-file manifest entries for
  attachments were not added (out of follow-up scope).
- Other lazily-created main-DB tables (e.g. `cloud_connections`, `reality_receipts`) are not
  exercised by the shared fixture; if present they are inside the main DB snapshot but not asserted.
- Pre-V6.4 compatibility uses a synthetic schema at migrations 0001–0061 built with the current
  migration runner, plus a synthetic legacy archive without auxiliary fields; no historical archive
  was available.
- Timings are single-run observations, not performance guarantees.
