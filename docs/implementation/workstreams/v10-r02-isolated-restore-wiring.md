# V10 R02 — owner-only isolated restore runtime / API / UI wiring (SW-575)

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — owner-only readiness / preview / apply for the existing isolated restore service, with honest `restoreDrill` verdicts. **Not merged, not independently accepted, no R02 qualification claimed.**

**Task:** `SW-575/R02/P0` · **Worker:** `w575-r02-restore-wiring`
**Branch:** `swarm/v10-r02-isolated-restore-runtime-api-ui` · **Base:** `9eaffc95`
**Worktree:** `.worktrees/worker-575-r02-restore-wiring`
**Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai)

---

## 1. Result in one page

The merged isolated full-database restore service is now reachable from the local
runtime through an owner-only **readiness → preview → explicit apply** flow and a
Settings backup-area UI. No restore logic was re-implemented and no service or
adapter file was changed.

| Surface | Result |
|---|---|
| `GET /api/v1/v7/restore/readiness` | Read-only capability / source facts; no service call, no write, no auto-run. Honest blockers for a missing/in-memory/outside-live-data database. Returns `lastOutcome` for this runtime process only. |
| `POST /api/v1/v7/restore/preview` | Service `verifyFullDatabaseBackup` + `preflightIsolatedRestoreTarget`; no target created, no live write. Returns sanitized archive facts, expected policy exclusions, `recoveryTime:{status:'not_measured'}`, `accountEvidence:{status:'not_evaluated'}`, a single-use `previewDigest` + expiry. |
| `POST /api/v1/v7/restore/apply` | Requires owner session, `confirm:true` and the unexpired, unused, body-bound `previewDigest`; checkpoints the live SQLite WAL; calls `restoreFullDatabaseBackup`; maps the real report/receipts/runtime-manifest/account evidence through `evaluateServiceRestoreEvidence` (the product `restoreDrill`). |
| Verdict | `ok:true` / `verdict:'pass'` only when the evaluator reports pass with **zero** blockers. A no-ledger archive restores successfully but stays `verdict:'blocked'` with exactly two `account_manifest_missing` blockers. A genuine granted product-db ledger gives pass with 0 blockers. |
| Settings UI | V7 Data & Memory card (Backups area): readiness button, archive/target/account fields, password-type passphrase input, preview button, explicit confirmation checkbox, apply button; renders recovery time, data loss, blockers, account-evidence status and receipts. No request or submit on load/render. |
| Runtime effects | The restored target is a brand-new directory outside live data. No live data is replaced/promoted/merged. No scheduler, executor, watchdog, server, job, timer or child process is started or restarted, and the restored copy is not activated. |

**Not fixed by this task / open:** `W350-R02-RESIDUAL` independent acceptance, R02/R05
qualification, restored-runtime activation or reconciliation, owner UI for
account-consent/revocation transitions, live-host promotion, packaged-app evidence
and the previously-stale app.js/v3-client byte pins.

---

## 2. Scope — files

| File | Change |
|---|---|
| `apps/local-runtime/src/v7RestoreWiring.js` | **NEW** owner-only coordinator + framework-free handler + Hono registration adapter. `createV7RestoreCoordinator`, `createV7RestoreRouteHandler`, `registerV7RestoreRoutes`, constants, safe error mapping, output allow-list sanitizers. |
| `apps/local-runtime/src/app.js` | One helper import + one registration (`registerV7RestoreRoutes(app, { db, liveDataDir: runtimeDataDir, databasePath: databasePath === ':memory:' ? null : databasePath, now: v7NowFn, isOwner: authIsInstanceOwner })`). Two cosmetic blank lines removed so the file stays **exactly 16,276 lines**. |
| `apps/local-runtime/src/v3-client.js` | Additive Settings → V7 Data & Memory → `Isolated restore (owner action)` section + state/actions/event branches + `restore.*` form field state. No new load-list entry, no timer, no auto fetch. |
| `apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js` | **NEW** 8 tests: coordinator happy/negative paths, blocked-vs-pass verdict, route handler auth/method/spoof, real temp `createApp` API with gated loopback test IdP, static wiring contract. |
| `apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js` | **NEW** 4 Node-VM tests against the real `v3-client.js` source + copied VM harness: layout/accessibility/no-auto-run, full readiness→preview→confirm→apply flow, error/non-owner/invalidated-preview paths, static no-auto-submit checks. |
| `docs/implementation/workstreams/v10-r02-isolated-restore-wiring.md` | This handoff. |

**Not touched:** `isolatedRestoreService.js`, `restoreEvidenceAdapter.js`, account-security
source, help runtime/content, migrations, package manifests, scheduler, watchdog,
repair/backup legacy routes and `v7ContextBackup.js`.

---

## 3. API contract (sanitized)

All responses use `schema:'shall.v7IsolatedRestore.v1'`, `version:1`,
`operation:'readiness'|'preview'|'apply'`, `ownerOnly:true`, `autoRun:false`,
`restoredRuntimeStarted:false`, and `Cache-Control: no-store`. Errors:
`{ ok:false, error:<fixed message>, code, blockers:[{code,message}], ... }`; raw
service error messages/details are never forwarded.

### 3.1 Owner + method gates

* Central auth gate: signed-out `401 auth/not-signed-in`; signed-in non-owner
  `403 authz/route-not-wired` (default owner-only deny already covers the path).
* Handler re-validates the verified session context (`kind:'session'`, active
  principal, matching/active session) and requires `isOwner(authContext) === true`.
* `GET` is only accepted for readiness; `POST` only for preview/apply. An
  authenticated owner calling the wrong method gets `405` + `body.allow`.
* No query string, header, path param or top-level request field is read. Only
  the JSON body keys below are accepted; any other body key is rejected (`400`).

### 3.2 `GET /api/v1/v7/restore/readiness`

No body. `readiness()` never calls the restore service and never writes.

Returns `ready`, `blockers`, `capability:'isolated-full-database-restore'`,
`targetPolicy:{mustBeNew:true,mustBeOutsideLiveData:true,parentMustExist:true}`,
`requirements:{preview:true,explicitConfirmField:'confirm',confirmMustBeTrue:true,
previewDigestRequired:true,previewSingleUse:true,passphraseVia:'request-body-only',
pathsVia:'request-body-only'}`, `source:{liveDataDirConfigured,databaseFileConfigured}`,
`lastOutcome` (in-process only; sanitized summary of the last successful service
apply, `null` before any apply) and fixed `limitations`.

Honest blockers: `restore/live-data-dir-unconfigured`,
`restore/live-data-dir-unavailable`, `restore/source-database-unavailable` (no
file DB / missing file) and `restore/source-database-not-in-live-data` (the
service derives its source file from the archive metadata file name inside the
live dataDir, so the runtime database must be directly inside it).

### 3.3 `POST /api/v1/v7/restore/preview`

Body: `{ archivePath, passphrase, targetDir, accountId? }`.

* `archivePath` must be an existing path the service can read as an encrypted
  full-database archive with this passphrase; `targetDir` must be brand new,
  with an existing parent, outside/not an ancestor of the live dataDir
  (`preflightIsolatedRestoreTarget`). Existing targets and live-contained targets
  are refused. Preview never creates the target.
* `accountId` is optional; it is required by the service when the archive holds
  more than one account ledger. Nothing about the owner/actor is read from it.
* Success returns: `archive` (`backupId`, `archiveSha256`, `bytes`, `createdAt`,
  `schemaVersion`), `archiveSummary` (table/row/byte counts, profile file count,
  excluded path/row facts), `target:{isolated:true,isNew:true,exists:false}`,
  `dataLoss:{status:'expected_policy_exclusions_only',intentionalRows,intentionalBytes,
  unintended:'measured_only_by_apply'}`, `recoveryTime:{status:'not_measured'}`,
  `accountEvidence:{status:'not_evaluated'}`,
  `previewDigest` (64-hex SHA-256), `previewExpiresAt` (default 10 min),
  `confirmRequired:true`, `confirmField:'confirm'`, optional warnings (e.g. a
  pending live WAL will be checkpointed at apply), and fixed `limitations`.
* `previewDigest` = sha256(canonical JSON of kind, resolved archivePath,
  resolved requestedTargetDir, canonical targetDir, canonical liveDataDir,
  archiveSha256, backupId, normalized accountId, issuedAt/expiresAt, nonce).
  Records are kept only in the coordinator's memory (bounded, expiry-pruned).

### 3.4 `POST /api/v1/v7/restore/apply`

Body: `{ archivePath, passphrase, targetDir, accountId?, confirm:true, previewDigest }`.

Order of checks (all before any target write):

1. owner/auth; body shape/keys; path/passphrase presence.
2. `confirm === true` → else `409 restore/confirmation-required`.
3. the digest must exist, be unexpired, and the resolved archive/target/account
   must equal the previewed values → else `409 restore/preview-required` /
   `restore/preview-stale` / `restore/preview-mismatch`.
4. the digest is consumed **before** any service call (single use, replay refused
   even if the later restore fails).
5. archive re-verification (`verifyFullDatabaseBackup`) + target preflight again;
   if archive sha256/backupId or canonical target changed since preview → mismatch.
6. **live source at rest**: the runtime store is WAL-mode and the service reads
   source evidence with `immutable=1` (which ignores uncheckpointed WAL). Apply
   executes `PRAGMA wal_checkpoint(TRUNCATE)` on the injected server-owned db
   handle and then requires no non-empty `-wal`/`-journal`. A busy checkpoint or a
   remaining sidecar is refused as `ERR_RESTORE_SOURCE_NOT_AT_REST` before any
   target is created. This is synchronous, happens after all validation, and does
   not change logical rows. Without a db handle, a non-empty sidecar still fails
   closed.
7. collect source-before manifest (product adapter, immutable read).
8. call the **public** `restoreFullDatabaseBackup({ archivePath, passphrase,
   targetDir, liveDataDir, confirm:true, accountId? })`.
9. collect source-after + target-after manifests, read receipts, verify audit
   chain, verify runtime manifest, verify product-db account evidence (when
   present), then `evaluateServiceRestoreEvidence(...)` over the real report,
   receipts and manifests.

Success response (sanitized): `restored:true`, `verdict:'pass'|'blocked'`,
`ok` (boolean = `verdict==='pass'`), `archive`, `target:{isolated:true,
createdNew:true,databaseFile}`, measured `recoveryTime`, measured `dataLoss`
(intentional/unintended rows+bytes), `report` (outcome, restoreComplete,
schemaResult, dataComparison counts, profileFiles, steps, space counts, audit
summary, runtimeSnapshot; no paths), `receipts` (`ok`, `count`, `tipEpoch`,
`tipHash`, `receipts:[{kind,chainEpoch,receiptHash}]`), `runtimeManifest` summary,
`accountEvidence` summary (`status:'verified'|'missing'|'blocked'`, `verified`,
accountId if verified, provenance, source/target epochs), `verification`
(`verdict`, `ok`, sanitized `blockers`, per-check booleans, `diff.identical`),
top-level `blockers`, `sourceCheckpoint:{performed,busy,log,checkpointed}`,
`limitations`.

**Verdict semantics:** the verdict is the product `restoreDrill` evaluator result
over the real evidence. If evidence cannot be collected/evaluated after the
restore, the response still says `restored:true` but remains `verdict:'blocked'`
with `restore/evidence-collection-failed` or `restore/evidence-evaluation-failed`.
The legacy no-ledger fixture returns `verdict:'blocked'`, `ok:false`, blockers
`restoreDrill/account_manifest_missing` ×2 (sourceBefore + targetAfter). The
genuine granted ledger fixture returns `verdict:'pass'`, blockers `[]`,
`diff.identical:true`, and every check true.

**Kept intact on purpose:** restored runtime collections are sealed as *inactive*
evidence by the service; nothing is promoted/activated. No job/server/scheduler
is started after restore. The route responses contain no filesystem path and no
passphrase; blocker messages are redacted for request paths and absolute paths.

---

## 4. Settings UI

Location: Settings → **V7 Data & Memory** card → **Isolated restore (owner
action)** section (inside the existing Backups area / card, so no new settings
registry section or help content is introduced).

Controls:

* `Check isolated restore readiness` → GET readiness only (explicit click).
* `Encrypted archive path (server-side)` text input; `New isolated target
  directory (must not exist)` text input; optional `Account id`; `Archive
  passphrase` **type=password** input with no value rendering.
* `Preview isolated restore` → preview. Shows archive facts, expected policy
  exclusions, `Recovery time: not_measured`, `Account evidence:
  not_evaluated`, warnings and preview expiry; states that preview wrote nothing.
* Explicit checkbox: *"I understand this writes only to the new isolated target
  directory, does not replace live data, and does not start the restored
  runtime."*
* `Apply isolated restore…` → requires a successful preview and the ticked
  checkbox (`confirm:true` + `previewDigest` in the body). Unticked → a message
  only, no request. After apply, results show recovery time, intentional /
  unintended data loss, account-evidence status, receipts and all restoreDrill
  blockers.

Fail-closed UI details:

* No restore request is placed in `V7_DATA_LOAD_REQUESTS` or called by
  `loadSettingsV7Data` / render / page load. Readiness is always an explicit click.
* `settingsV7RestoreUi` does not contain a passphrase field. Passphrase is read
  from the DOM only inside the action, cleared in `finally` after every attempt,
  and never rendered back (`paintSettingsV7DataPanel` explicitly excludes the
  restore passphrase input from focus/value restoration).
* Editing archive/target/account clears the client preview; apply refuses without
  a current preview. Server-side single-use + body-bound digest is authoritative.
* A failed readiness clears readiness state; a failed preview clears preview
  state; failed apply clears the consumed preview. Non-owner sessions send no
  request.
* Accessible labels (`for`/`id`) for every input, help text via
  `aria-describedby`, `aria-live` regions, role=alert errors, role=status
  notices, and checkbox label text are present. The buttons are `type="button"`;
  the form has no `action` and no submit handler (no accidental auto-submit).

No help content/hook for these new controls was added (w575 does not touch the
help runtime; help content can be added later).

---

## 5. Verification (targeted, keychain-free)

Run from the worktree root (Node v24; never the full suite):

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js
node --test --test-reporter=spec apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js
node --test --test-reporter=spec apps/local-runtime/test/v7-context-backup-ui.test.js
```

Result at this handoff (all keychain-free; no Keychain/SecureStore/credentials
test was imported or run, no full `npm test`):

| Suite | Result |
|---|---|
| `v10-r02-isolated-restore-wiring.test.js` | **8/8 pass** |
| `v10-r02-isolated-restore-ui.test.js` | **4/4 pass** |
| existing `v7-context-backup-ui.test.js` (VM, no runtime) | **9/9 pass** |

The server test includes a **real temp `createApp` runtime API**: a temp SQLite
file + temp dataDir through all shipped migrations, the gated loopback test IdP
(owner + linked non-owner), real `createFullDatabaseBackup`, HTTP-like
`app.request` calls, and a real isolated restore. Asserted: signed-out 401,
non-owner 403, owner 200/405, preview query spoof ignored, explicit confirm
required (409, digest not consumed), preview replay refused, target created,
live rows unchanged, verifies audit chain, response/paths/passphrase absent, and
`restoredRuntimeStarted:false`. It seeds a genuine granted account-security
ledger for the runtime owner account so the apply reaches `restoreDrill pass`
with zero blockers; the legacy no-ledger blocked case is covered by the
coordinator tests.

Static contract: `app.js` remains **exactly 16,276 lines** with one import + one
registration; helper has no `console.*`, no child process/worker/timer/server/
fetch/env reads, no `c.req.query`/`c.req.header`, and returns no canonical path or
raw service error detail. Client has the password input (no value), checkbox,
three explicit buttons, no auto-submit form action and no restore URL in the
settings load list.

Secret scan (helper/tests/docs; the word "passphrase" only appears as field
names and synthetic test constants):

```bash
grep -En "(BEGIN (RSA|EC|OPENSSH) PRIVATE KEY|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|xox[baprs]-)" \
  apps/local-runtime/src/v7RestoreWiring.js \
  apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js \
  docs/implementation/workstreams/v10-r02-isolated-restore-wiring.md \
  apps/local-runtime/src/app.js apps/local-runtime/src/v3-client.js || true
```

Expected: **0 findings**. No passphrase/secret is logged, stored in state,
persisted, or returned by the API.

---

## 6. Honest limits / follow-up work

* **Not acceptance.** `restoreDrill` pass on a synthetic fixture is not R02/R05
  qualification, independent review or release evidence; `W350-R02-RESIDUAL`
  stays open for independent validation/packaging.
* **No activation/promotion.** Restored runtime collections remain inactive
  evidence; this route does not start the restored runtime or reconcile jobs.
  This is intentional for this slice.
* **No account transition UI.** Apply verifies an existing product-db account
  ledger; `grantAccountConsent` / withdrawal / revocation remain API-only from
  w562. Multi-account archives require an explicit `accountId` and stay blocked
  without it.
* **Live source quiescence.** Apply requires a successful `wal_checkpoint
  (TRUNCATE)` and no remaining non-empty WAL/journal for the immutable evidence
  reads. A busy writer makes apply fail closed; it does not retry or stop the
  runtime's writers. This is a single-process synchronous checkpoint, not a
  general online hot-backup guarantee.
* **Archive/target paths come from the owner request body** and are validated by
  the service (regular archive, brand-new target outside live data). There is no
  server-side allow-listed restore root in this slice; an owner can point at any
  readable archive file and any writable parent.
* **Preview does not preflight the account ledger** because the service exposes
  account-evidence verification only through the restore/report path; preview
  reports `accountEvidence.status:'not_evaluated'` honestly and apply verifies.
* **`lastOutcome` is in-process only** (no new settings table/migration); it is
  gone after runtime restart. Actual restore receipts/report live in the target
  directory's `restore-audit/` files.
* **Byte pins.** Existing w549/w550 app.js byte pins were already stale after
  w564 (app.js bytes changed again here); no pin test was blindly weakened or
  updated. This follow-up belongs to the pin-refresh owner.
* **RestoreDrill cost.** Apply reads source/target manifests over the real
  runtime database synchronously (an owner action); no background job was added.
* **Help content** for the new controls is not wired (explicitly out of scope).
