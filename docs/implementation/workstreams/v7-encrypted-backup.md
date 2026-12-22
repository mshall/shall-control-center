# V7.0 C4 — Encrypted backup, integrity, retention and safe staged restore (pure module)

**Status:** BUILT · FIXTURE_TESTED — pure deterministic in-memory module + synthetic tests; **no `index.js` re-export, app.js, DB migration, scheduler, filesystem adapter or UI wiring** (Lead follow-up required).
**Branch:** `swarm/v7-encrypted-backup` · **Base:** `b392528` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Worktree:** `.worktrees/worker-213-backup-enc` · **Timeline:** tree `tree-5b69afa374319480` (task id not supplied in the assignment)

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-backup/src/encryptedBackup.js` | NEW — pure encrypted backup/restore module (Node `crypto` only) |
| `packages/shall-backup/test/encryptedBackup.test.js` | NEW — 24 synthetic tests |
| `docs/implementation/workstreams/v7-encrypted-backup.md` | This handoff |

> **Note:** `packages/shall-backup/src/index.js` is untouched (read-only for this slice). Until the Lead adds
> the re-export, import directly: `import { createEncryptedBackup } from '@shall/shall-backup/src/encryptedBackup.js'`.

---

## 2. What is implemented (C4 brief lines 128–134)

- **Authenticated encryption.** AES-256-GCM (`ENCRYPTED_BACKUP_CIPHER`, 12-byte IV, 16-byte tag) with a
  **scrypt**-derived key (`N=16384, r=8, p=1, keyBytes=32`, 16-byte salt; `ENCRYPTED_BACKUP_KDF`).
  Real backups use `crypto.randomBytes` for a fresh salt and IV every call; `randomBytes` and `now`
  are injectable so tests are byte-deterministic.
- **Archive envelope.** `MAGIC "SHALLENC1"` ‖ 4-byte BE header length ‖ canonical-JSON header ‖
  ciphertext ‖ 16-byte GCM tag. The **AAD covers the magic + header**, so salt, IV, KDF parameters,
  cipher and `payloadBytes` are all authenticated. Header parameters are exact-match validated
  (no algorithm agility): any change is `ERR_BACKUP_MALFORMED` or `ERR_BACKUP_AUTH_FAILED`.
- **Encrypted manifest.** Inside the ciphertext: per-file `path`, `size`, `sha256`, `mode` (0..0o7777,
  default 0o600), `mtimeMs` (default 0), base64 bytes, the exclusion report, sanitized runtime
  collections, `security` metadata, `accountId`, `schema` and `app`. On decrypt every file's
  `size` and `sha256` are recomputed and must match (`ERR_BACKUP_INTEGRITY_FAILED`).
- **Fail-closed errors.** Wrong key, flipped ciphertext/tag bits, tampered salt/IV/header, truncated
  archives (every cut length is tested), appended trailing bytes and bad magic all throw typed
  `EncryptedBackupError` with `code` from `ENCRYPTED_BACKUP_ERROR_CODES`. A wrong key and tampering are
  cryptographically indistinguishable: both are `ERR_BACKUP_AUTH_FAILED` (message never echoes the key).
- **Secret exclusions (default on).** Path denylist `DEFAULT_SECRET_PATH_RULES` (login/auth/session/
  device token stores, `secrets/`, `credentials*`, keyrings/keychains/vaults/`.ssh`/`.gnupg`/`.aws`
  directories, `*.pem|key|p12|pfx|jks|keystore|kdbx|keychain*`, `.env`, SSH private keys, cookie
  stores, device keys/secrets, master/recovery keys, auth/session state stores). Every exclusion is
  reported as `{ path, reason: 'default-secret-denylist', rule: <rule id> }` — path and rule only,
  never content. `excludeGlobs` adds caller-defined globs (`*`, `**`, `?`) reported with
  `reason: 'explicit-exclusion'`. Only an explicit `includeSecretPaths: true` includes denylisted
  paths (glob exclusions still apply). `secrets`-like fields inside structured runtime records
  (`token`, `secret`, `password`, `authorization`, `credentials`, `refreshToken`, …) are stripped
  and reported by path in `manifest.runtimeExcludedFields` (conservative: a `credentials` object is
  dropped whole).
- **Retention planner.** `planRetention(entries, { keepLast?, keepDays?, now? })` is pure: it returns
  `{ kept, removed, keptIds, removedIds }`; the caller performs deletion. Kept = newest `keepLast`
  archives ∪ archives no older than `keepDays` (when supplied). `now` is required when `keepDays`
  is used. Inputs are never mutated and ties break by id.
- **Restore preview → staging → commit.**
  - `previewRestore` decrypts + verifies, then returns `ok`, `issues[]` (typed codes),
    `checks { integrity, account, schema, space, security }`, `actions[]`
    (`add | replace | unchanged | keep-current`), `summary`, `selection` and runtime suppression.
  - `stageRestore` runs the same plan, throws the first blocking issue, and returns a dry-run
    staging object (`targetFiles`, `stagedFiles`, `preservedFiles`, `runtime`, `preview`,
    `baseFingerprint`, `stagingId`). **It never mutates current state.**
  - `commitRestore(staging, current)` returns the next in-memory file/slate state. It refuses with
    `ERR_BACKUP_STAGING_STALE` when the current-state fingerprint changed since staging; it never
    mutates `staging` or `current`; previously displaced bytes are returned in `preservedFiles`
    for rollback/audit.
  - Default conflict policy **keeps current state and newer edits**: differing existing files are
    `keep-current` (`reason: current-newer | current-differs`, `requiresConfirmation: true`),
    identical files are `unchanged`, and current-only files are untouched. Replacement happens
    only with explicit `replacePaths: [selectedPath]` or `overwriteExisting: true`.
  - Preview gating: account ownership (`expectedAccountId` must match a backup `accountId`, or
    `ACCOUNT_UNVERIFIED`/`ACCOUNT_MISMATCH`), schema compatibility
    (`currentSchema { version, minBackupVersion? | supportedBackupVersions? }`, or
    `SCHEMA_UNVERIFIED` when the backup carries schema metadata but none is supplied),
    space (`availableBytes >= bytesToWrite` else `INSUFFICIENT_SPACE`), and security (below).
    Missing accountId/schema on the backup are reported `not-required`/`not-applicable`.
  - `selection`: omit for all files, or pass `[paths]` / `{ paths: [...] }` for selective restore.
    Unknown paths → `ERR_BACKUP_SELECTION_UNKNOWN`; empty or duplicate selection → invalid input.
    `replacePaths` must be a subset of the selection.
- **Restored runtime stays inactive pending reconciliation.** `runtime` collections accepted by
  `createEncryptedBackup`: `{ schedules, devices, approvals, inFlightWrites }`. On restore
  `planRuntimeRestore` forces every record to `active: false`, `pendingReconciliation: true`,
  `state: 'pending_reconciliation'` (or `'revoked'` / `'dropped_replay'`), plus per-type forcing:
  - schedule: `enabled:false`, `nextRunAt:null`
  - device: `trusted:false`, `enabled:false`
  - approval: `effective:false`, `effectiveAt:null`, `requiresReapproval:true`
  - in-flight write: `inFlight:false`, `replayable:false`
  Nothing in the restore result activates a schedule/device/approval/write; the caller must
  reconcile explicitly.
- **Revocation / epoch / publication gate.** `security` metadata shape:
  `{ epochs: { access, device, publication }, revoked: [{ id, subject, revokedAt? }], published: [{ key, at? }] }`
  (string shorthands accepted for revoked/published). `evaluateRestoreSecurityGate` blocks when
  any **current epoch > backup epoch** (`ERR_BACKUP_EPOCH_STALE`) or any **current revocation id is
  unknown to the backup** (`ERR_BACKUP_REVOCATION_STALE`). There is **no override flag**; stale
  backups cannot be staged/committed. Independently, `planRuntimeRestore` unions backup + current
  revoked subjects and restores any record linked by `subjectId | ownerId | deviceId | userId |
  principalId | accountId` (plus `id` for devices) as `state:'revoked'`, active/trusted/enabled
  false. In-flight writes whose `idempotencyKey` (or `publicationKey`) appears in current
  `security.published` are recorded as `state:'dropped_replay'`, `replayable:false`, listed in
  `preview.runtime.suppressed.replay` — a publication is never replayed. Publication epoch
  advancing also blocks by `EPOCH_STALE`.
- **Key handling.** `assertBackupKey` requires a ≥12-char non-blank passphrase; shorter/blank →
  `ERR_BACKUP_WEAK_KEY` (never includes the value). The passphrase/derived key is never written to
  the archive, manifest, verify result or error details: the archive carries only the scrypt salt
  and parameters; derived key buffers are zeroed after use (`key.fill(0)`); and create refuses
  (`ERR_BACKUP_KEY_LEAK`) if the passphrase is found in the payload or any backed-up file.
  `ENCRYPTED_BACKUP_KEY_GUIDANCE` carries the operator guidance; expanded below.

---

## 3. Public API (`packages/shall-backup/src/encryptedBackup.js`)

```js
import {
  EncryptedBackupError, ENCRYPTED_BACKUP_ERROR_CODES as E,
  createEncryptedBackup, verifyEncryptedBackup, decryptEncryptedBackup,
  previewRestore, stageRestore, commitRestore,
  planRetention, retentionEntryFromBackup,
  planRuntimeRestore, sanitizeRuntime, evaluateRestoreSecurityGate, normalizeSecurityMetadata,
  applySecretExclusions, isDefaultSecretPath, exclusionGlobMatches,
  DEFAULT_SECRET_PATH_RULES, ENCRYPTED_BACKUP_KEY_GUIDANCE,
  ENCRYPTED_BACKUP_KDF, ENCRYPTED_BACKUP_CIPHER, ENCRYPTED_BACKUP_ERROR_CODES,
  assertBackupKey, deriveBackupKey, assertSafeRelativePath, normalizeFileEntries,
  fingerprintFileState, canonicalJson, isSecretLikeFieldName,
} from './encryptedBackup.js';

// 1. Create (in memory).
const backup = createEncryptedBackup({
  files: [{ path: 'settings/settings.json', bytes: Buffer.from('{}'), mode: 0o600, mtimeMs: 1700000000000 }],
  passphrase: recoveryKey,                 // from OS-protected secret storage; never logged
  now: new Date(),                         // injectable clock; default Date.now()
  // randomBytes: (n) => Buffer,           // injectable randomness for deterministic tests only
  runtime: {
    schedules: [], devices: [], approvals: [], inFlightWrites: [],
  },
  security: {
    epochs: { access: 12, device: 7, publication: 31 },
    revoked: [{ id: 'rev-42', subject: 'user-7', revokedAt: '2026-12-01T00:00:00.000Z' }],
    published: [{ key: 'pub-9', at: '2026-12-20T00:00:00.000Z' }],
  },
  accountId: 'acct_owner',
  schema: { version: 3, migrations: ['0067_v66_schedules'] },
  app: { name: 'Shall Control Center', version: '7.0.0' },
  excludeGlobs: ['*.log'],                 // extra explicit exclusions
  // includeSecretPaths: false,            // explicit opt-in only — never for ordinary backups
  // maxBytes: 128 * 1024 * 1024,          // default payload cap
});
// → { archive: Buffer, id, createdAt, archiveSha256, bytes, manifest }
// manifest = { format, version, backupId, createdAt, app, accountId, schema,
//              files:[{path,size,sha256,mode,mtimeMs}], excluded:[{path,reason,rule?}],
//              runtimeExcludedFields:[{path,field,reason}], counts, runtimeCounts, security }

// 2. Verify (also throws on failure); never returns file bytes in the manifest.
const v = verifyEncryptedBackup(backup.archive, recoveryKey);
// → { ok:true, id, createdAt, archiveBytes, fileCount, totalBytes, excludedCount, runtimeCounts, manifest }

// 3. Preview a staged restore without changing anything.
const preview = previewRestore({
  archive: backup.archive, passphrase: recoveryKey,
  current,                                 // in-memory current file list (default [])
  selection: ['settings/settings.json'],   // optional; omit = all files
  expectedAccountId: 'acct_owner',
  currentSchema: { version: 5, minBackupVersion: 2 },
  availableBytes: 50 * 1024 * 1024,        // optional space check (bytesToWrite)
  currentSecurity: { epochs: {...}, revoked: [...], published: [...] },  // authoritative current state
  replacePaths: [],                        // optional explicit overwrite allow-list (subset of selection)
  overwriteExisting: false,                // optional explicit overwrite of all conflicts
});
// → { ok, issues:[{code,message,details}], checks:{integrity,account,schema,space,security},
//     backup:{id,createdAt,files,bytes,...}, selection:{requested,selected,notSelected},
//     actions:[{path,action:'add'|'replace'|'unchanged'|'keep-current',...}], summary,
//     runtime:{counts,suppressed:{revoked,replay},allInactive:true}, security:{ok,...} }

// 4. Stage → commit. stageRestore throws the first blocking issue; commit re-checks current state.
const staging = stageRestore({ /* same input as previewRestore */ });
const committed = commitRestore(staging, current);
// → { ok:true, files, preservedFiles, restoredPaths, unchangedPaths, keptCurrentPaths,
//     runtime, runtimeInactive:true, requiresReconciliation:true, preview }
// files is the complete next in-memory state; current is unchanged until the caller adopts it.

// 5. Retention planning (pure; caller deletes archive files).
const plan = planRetention(
  [retentionEntryFromBackup(backup), ...otherEntries], // [{ id, createdAt, bytes? }]
  { keepLast: 14, keepDays: 30, now: new Date().toISOString() },
);
// → { kept, removed:[{...entry, reason}], keptIds, removedIds, nowMs }
```

### File record shape (`files` / `current` / staging / committed)

`{ path, bytes: Buffer, mode?: number, mtimeMs?: number }` on input; normalized records carry
`{ path, bytes, size, sha256, mode, mtimeMs }`. Paths are POSIX-relative only: absolute, `..`/`.`,
empty segments, backslashes, NUL and drive prefixes are rejected with `ERR_BACKUP_UNSAFE_PATH`.
Only regular files are supported: `type` other than `'file'`, `symlink:true` or `linkTarget` is
rejected (**symlinks are never followed into an archive**). Duplicate paths are rejected.
Bytes may be `Buffer`, `Uint8Array` or a UTF-8 `string`. String bytes are supported for
convenience; real callers pass exact file bytes.

### Runtime record contract

Each collection is an array of plain JSON objects. To be recognized as revoked by the gate, a
record must link to the revoked `subject` via one of the fields listed above (or be a device
whose `id` is the subject, or already be marked `state:'revoked'`/`status:'revoked'`/`revokedAt`).
In-flight writes are matched to current publications by `idempotencyKey` (or `publicationKey`).

### Typed error codes (`EncryptedBackupError.code`)

| Code | When |
|---|---|
| `ERR_BACKUP_INVALID_INPUT` | bad argument/shape, unsafe mode/mtime, bad selection/replacePaths, retention policy, unknown security fields |
| `ERR_BACKUP_WEAK_KEY` | passphrase shorter than 12 chars / blank / not a string |
| `ERR_BACKUP_KEY_LEAK` | passphrase found in payload or a backed-up file (create refuses) |
| `ERR_BACKUP_TOO_LARGE` | payload exceeds `maxBytes` (create or verify) |
| `ERR_BACKUP_MALFORMED` | bad magic, bad header/format/version/KDF/cipher, trailing bytes, bad base64/structure |
| `ERR_BACKUP_TRUNCATED` | archive shorter than header/payload/tag implies |
| `ERR_BACKUP_AUTH_FAILED` | GCM auth failure: wrong key, corrupted ciphertext/tag, tampered salt/IV/header |
| `ERR_BACKUP_INTEGRITY_FAILED` | decrypted payload/file size or sha256 mismatch |
| `ERR_BACKUP_UNSAFE_PATH` | traversal/absolute/backslash/NUL/drive path, symlink/directory entry |
| `ERR_BACKUP_DUPLICATE_PATH` | duplicate path in files, current state or archive payload |
| `ERR_BACKUP_ACCOUNT_UNVERIFIED` / `ERR_BACKUP_ACCOUNT_MISMATCH` | backup has `accountId` but expected id was omitted / differs |
| `ERR_BACKUP_SCHEMA_UNVERIFIED` / `ERR_BACKUP_SCHEMA_INCOMPATIBLE` | backup has schema but no `currentSchema` / version outside `[minBackupVersion, current]` or `supportedBackupVersions` |
| `ERR_BACKUP_INSUFFICIENT_SPACE` | `availableBytes < bytesToWrite` |
| `ERR_BACKUP_EPOCH_STALE` | current `access`/`device`/`publication` epoch ahead of the backup's |
| `ERR_BACKUP_REVOCATION_STALE` | current revocation id unknown to the backup |
| `ERR_BACKUP_SELECTION_UNKNOWN` | selected path not present in the backup |
| `ERR_BACKUP_STAGING_INVALID` / `ERR_BACKUP_STAGING_STALE` | malformed staging object / current state changed since staging |

`previewRestore` throws only on integrity/format/decrypt errors and malformed requests; gating
problems (account/schema/space/epoch/revocation) are returned as `issues` with `ok:false` and the
same `code` values. `stageRestore` throws the first issue. Test helper `expectCode` asserts the code.

---

## 4. Verification evidence (2026-12-22, Node v24.15.0)

| Command (workdir) | Result |
|---|---|
| `node --test test/encryptedBackup.test.js` (`packages/shall-backup`) | **24/24 pass**, 0 fail (~2.0 s) |
| `npm test` (`packages/shall-backup`) | **65/65 pass**, 0 fail (~2.8 s) — 24 new + 41 existing backup tests |
| `npm test` (`worktree root`, `--workspaces`) | see Section 6 (recorded after the run) |

New test coverage map (`packages/shall-backup/test/encryptedBackup.test.js`):

- roundtrip create → verify → preview → stage → commit; manifest sha256/size/mode/mtime; bytes exact
- determinism (fixed `randomBytes`/`now`, reordered input) and real-random salt/IV difference
- wrong key (typed, no key in message/details), ciphertext/tag/salt/IV/header tamper, KDF mismatch
- truncation at **every byte offset** (≥ magic → `TRUNCATED`), appended bytes, bad magic
- default secret denylist (12 fixture paths) + exclusion report; explicit globs; `includeSecretPaths` opt-in
- runtime secret field stripping + path report; archive never contains the secret values
- retention `keepLast`, `keepDays`, union semantics, purity, invalid policies, backup result entry
- selective restore (array and `{paths}`), unknown/empty/duplicate selection, replacePaths subset
- preserves newer current edits by default; explicit replace returns `preservedFiles`; overwriteExisting
- stale staging after current changed (`STAGING_STALE`), invalid staging, commit purity
- schedules/devices/approvals/in-flight writes all inactive `pending_reconciliation` after restore
- revoked subject → `state:'revoked'` never active; unknown current revocation blocks
- stale epochs in each of access/device/publication block; equal/older epochs pass
- publication replay: published idempotency key → `dropped_replay`, `replayable:false`; epoch bump blocks
- account unverified/mismatch/match; schema unverified/incompatible/ok/allowlist
- space insufficient/exact/skipped; weak passphrase; key-leak guard; key-free manifest/verify output
- unsafe paths, duplicates, symlinks, bad modes/mtime, missing/wrong bytes; max size; empty backup
- canonical JSON and fingerprint stability

---

## 5. Limits, assumptions and integration notes for the Lead

1. **No wiring in this slice.** Nothing imports `encryptedBackup.js` yet. Lead must (a) re-export from
   `packages/shall-backup/src/index.js` (untouched here), (b) adapt the pure in-memory file list to/from
   the real profile (SQLite snapshot bytes, prompts, settings, knowledge, schedules, evidence refs,
   plugin metadata, local checkpoints), (c) store archives off-device with the retention plan,
   (d) surface preview → confirm → staging → commit in the guided restore UI, (e) pass the authoritative
   `security` metadata. **No app.js, DB migration, scheduler or UI change was made.**
2. **In-memory only.** This module never touches disk, the DB, the clock or the network: staging is an
   in-memory plan (`stagingId`, `targetFiles`, `runtime`, `preview`), not a filesystem directory. The
   caller must write staged files to a real staging area and apply `commitRestore(...).files` only
   after user confirmation. `commitRestore` is a pure state transition.
3. **Not a SQLite backup/restore replacement.** Existing `createBackup`/`restoreBackup` (consistent
   `VACUUM INTO` snapshot, schema/integrity checks, auxiliary stores) remain unchanged. This module
   operates on a file manifest and cannot run migrations: `schema` compatibility is only a version
   check; migration execution, foreign-key/DB `integrity_check` and app-level validation stay the
   caller's responsibility (reuse existing restore validation).
4. **Security metadata is caller-supplied.** If `security`/`currentSecurity` are omitted, epochs are 0
   and revoked/published lists are empty, so the gate cannot protect. The Lead must feed the
   authoritative epoch/revocation/publication ledger on both create and restore. A revocation id the
   backup does not know blocks the restore until a newer backup is taken (fail closed, no bypass).
   `security.published` keys suppress replay even when epochs are equal. Publication epoch should be
   advanced on every publication.
5. **Runtime activation is forced off.** Restored schedules/devices/approvals/in-flight writes are
   never active. The caller must reconcile them explicitly (re-enable, re-approve, re-trust, re-queue)
   after showing the user what changed. Revoked/denied records stay revoked; replayed writes stay dropped.
6. **Conflict policy is conservative.** Any differing existing file is kept by default (`keep-current`),
   including when the backup copy has a newer mtime. To overwrite, pass `replacePaths` (subset of
   selection) or `overwriteExisting:true`; prior bytes come back in `preservedFiles`. Stage is invalidated
   when the current-state fingerprint (`path + sha256 + mode + mtimeMs`) changed before commit.
7. **Secret exclusion is path-based, not content-scanning.** Secret-looking content inside an
   arbitrarily named file is not detected (only structural runtime fields are stripped by key name,
   and the passphrase itself is caught). `includeSecretPaths:true` bypasses the default denylist by
   design — never use it for ordinary backups. Excluded content never enters the archive; only
   path/rule metadata does. The denylist is deliberately conservative and may exclude harmless files
   whose names look secret-like (report lists them so the user can opt in per archive).
8. **No symlinks / directories / special files / streaming.** Only regular files with safe relative
   POSIX paths. Payload is buffered in memory; default cap 128 MiB (`maxBytes`), validated on create
   and verify. For large profiles the caller must chunk/snapshot before calling. Base64 expands the
   encrypted plaintext (~4/3), so memory use is roughly files + JSON + archive.
9. **No key rotation/re-wrapping or escrow.** Recovering an archive requires the original passphrase;
   changing the key means creating a new archive. scrypt parameters are fixed for v1; changing them
   is a new archive version. The format stores only the salt, never the key. There is no key file,
   no key logging, no key in the manifest/result.
10. **Retention is a plan.** `planRetention` returns kept/removed records; it does not delete anything
    and does not touch storage health. Lead must apply deletions after a successful new backup and
    surface storage-health diagnostics separately. Policies: `keepLast` (newest N) and/or `keepDays`
    (age window, requires `now`); kept = union of both. Invalid/unknown policy fields throw.
11. **No signature/identity layer beyond accountId.** Ownership is asserted by the caller
    (`expectedAccountId` vs encrypted `accountId`); there is no PKI or multi-user ACL in this module.
12. **No audit logging here.** The module never logs. Lead should record redacted audit events
    (backup id, counts, exclusions, restore decision) without passphrase or file contents.
13. **Retention/restore preview is file-level.** It does not diff JSON/DB rows; diff/preview is the
    action list (`add/replace/unchanged/keep-current`) plus runtime suppression counts and the
    excluded report. DB-row-level preview stays a Lead/UI follow-up.

---

## 6. Full-suite verification

`npm test` from the worktree root (`npm test --workspaces --if-present`, exit code 0), 26 workspace
test reports:

| Metric | Count |
|---|---|
| tests | **2114** |
| pass | **2082** |
| fail | **0** |
| skipped | 32 (pre-existing) |
| cancelled | 0 |

`@shall/shall-backup` report inside that run: **65 pass / 0 fail** (41 pre-existing + 24 new).
`@shall/local-runtime` (the largest suite): 1079 tests, 1049 pass, 0 fail, 30 skipped.
The full run briefly rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp
churn from an existing updater test); that unrelated change was reverted with `git checkout --`
and is not part of this slice's commit.

---

## 7. Recovery key handling guidance (operator-facing)

The passphrase/recovery key is never stored in the archive, manifest, results or errors.

- Generate a high-entropy recovery key (≥12 chars required; prefer 32+ random bytes encoded as text).
- Store it in **OS-protected secret storage (macOS Keychain)** or an offline password manager — not in
  the backed-up profile, a repo, chat, diagnostics or a log.
- The archive carries only an scrypt salt + parameters; losing the key makes the backup unrecoverable
  (there is no escrow in this module).
- A wrong key and a tampered archive are indistinguishable by design: both throw
  `ERR_BACKUP_AUTH_FAILED`. Do not retry in a way that leaks key attempts into logs.
- Never print, log or include the passphrase or derived key in diagnostics, telemetry or audit records;
  `verifyEncryptedBackup(...).manifest` and all error `details` are key-free by construction.
- Derived key buffers are zeroed after each encrypt/decrypt. Key derivation is CPU/memory-hard
  (scrypt) — do not run it in a hot loop or on the renderer thread.
- There is no key rotation/re-wrap: create a new archive with a new key and retire the old one via
  `planRetention`.

The same text is exported as `ENCRYPTED_BACKUP_KEY_GUIDANCE` (and asserted in tests).

---

## 8. Lead wiring checklist (follow-up, out of scope here)

- [ ] Re-export the new API from `packages/shall-backup/src/index.js`.
- [ ] Build the real file list (profile DB snapshot bytes, prompts, settings, knowledge, schedules,
      evidence references, plugin configuration metadata, local checkpoints) and pass `runtime` separately.
- [ ] Feed authoritative `security { epochs, revoked, published }` to create and `currentSecurity` to restore.
- [ ] Pass `accountId`/`expectedAccountId` and `schema`/`currentSchema` from real ownership + migration state.
- [ ] Persist archives off-device with `archiveSha256`; apply `planRetention` results and storage-health UI.
- [ ] Persist staging to a real staging directory (this module only returns the plan) and gate commit
      on explicit user confirmation; show `preview.actions`, excluded secrets, runtime suppression.
- [ ] Reconcile restored schedule/device/approval/in-flight records explicitly (all inactive by design).
- [ ] Keep existing SQLite `VACUUM INTO` backup/restore validation around the new layer; run migrations.
- [ ] Add a redacted audit trail for backup/restore/retention decisions (never the key).
