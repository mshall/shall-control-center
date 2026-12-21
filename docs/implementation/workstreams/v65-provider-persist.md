# V6.5 §6 — Provider connection persistence, safe hydration and callback-session hardening

**Status:** BUILT · FIXTURE_TESTED (9 new tests; existing 15 + 5 connection tests still green) · not merged
**Branch:** `swarm/v65-provider-persist` · **Base:** `2f060b8` · **Worktree:** `.worktrees/worker-78-provider-persist` · **As of:** 2026-12-22 00:47 (Asia/Dubai), Node v24.15.0
**Owner:** worker `w78-provider-persist` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-provider-persist`

> **Headline:** connection metadata (public records), default connection ids, the redacted audit ring and a **hash-only pending-attempt index** now survive a restart in a `0600` JSON file under the profile data dir, while credentials stay in the injected vault under the same stable `conn_…` id. The lifecycle has a validated `exportState` / `hydrateState` / `reconcileWithVault` API; a corrupt file is ignored fail-safe; a restored record whose vault item is gone is marked `Reconnect required` instead of `Connected`; and the Lax binding-cookie callback admission is now re-checked against the **originating session/account**, so a lock, logout or idle expiry cancels an in-flight callback before the verifier is reached.

## Files changed (only these five)

| File | Change |
| --- | --- |
| `packages/shall-plugins/src/connection-lifecycle.js` | **+420 / −3** — state index keyed by SHA-256(state); `exportState()`, `hydrateState(snapshot)`, `reconcileWithVault()`; `CONNECTION_STATE_VERSION`; hydrated pending attempts become `interrupted` tombstones → `attempt_expired` once. |
| `packages/shall-plugins/src/connection-store.js` | **new, 275 lines** — 0600 atomic JSON metadata store, fail-safe load, strict allow-list sanitisation, 32 MiB cap. |
| `apps/local-runtime/src/app.js` | **+284 / −21** — persistence enablement + `pluginConnectionMetadataFile` seam, boot hydration, writes on mutating routes, vault reconciliation on first connections read, hash-keyed attempt index, originating-session check at binding admission. |
| `apps/local-runtime/test/v65-provider-persist.test.js` | **new, 942 lines — 9 `node:test` cases** (restart, no plaintext secret, orphan/missing vault, corruption, flow revalidation, attempt hash index/cleanup, lock/logout/idle revocation). |
| `docs/implementation/workstreams/v65-provider-persist.md` | this handoff. |

No edit to `index.js`, `secure-store-contract.js`, `macos-keychain-vault.mjs`, manifests, lockfiles, migrations, tests other than the new file, or other docs. No new dependency. Nothing merged or pushed.

---

## Lifecycle API added (`connection-lifecycle.js`)

### `exportState()`

Returns a JSON-safe snapshot of the non-secret lifecycle state:

```js
{
  version: 1,
  exportedAt: '<iso>',
  connections: [ /* public records, WITHOUT isDefault (computed at read time) */ ],
  defaults: [{ userKey, workspaceId, providerId, connectionId }],
  audit: [ /* redacted audit entries (redactSecrets re-applied on export) */ ],
  attempts: [{
    attemptId, providerId, userKey, workspaceId, returnTarget, requestedScopes,
    createdAt, expiresAt, status, consumedAt, completion,
    stateHash: '<sha256 hex>'          // ONLY the hash — never state/nonce/verifier
  }]
}
```

- **Never** contains credentials, `accessToken`, `refreshToken`, authorization codes, `state`, `nonce`, `codeVerifier`, `codeChallenge`, binding-cookie values or cookies (tested).
- `attempts` is an explicit allow-listed field set. `isDefault` is not persisted.
- The in-memory state index is now keyed by `sha256(state)` instead of the raw state value, so the same hash-only index is exportable. `completeAuthorization` hashes the callback state for lookup; the raw state stays only in the live attempt (for the verifier call).

### `hydrateState(snapshot)` → `{ ok, restored, skipped, attemptStateHashes, issues }`

- **Never throws** for `null`, arrays, strings, wrong versions (`unsupported_state_version`), missing fields or garbage. `version` must be `1` (or omitted).
- Validates every record against **current flows** and rebuilds it from a field allow-list:
  - provider must be a registered flow; scope/user/account/subject/timestamps/status must be valid; `identityVerified: true` required;
  - `requestedScopes` must be a non-empty subset of the flow's requested scopes (intersected);
  - `grantedScopes` are intersected with the flow's requested scopes; `capabilities` / `missingScopes` / `usefulCapabilityCount` are **recomputed** from the flow (`evaluateGrant`), never trusted from disk;
  - a `Connected`/`Connected · Limited` record with no capability under the current flow, or with `credentialPresent !== true`, is downgraded to **`Reconnect required`** (`needsReconnect: true`, `credentialState: 'expired'`, safe `errorCode`);
  - a `Disconnected` record is normalised (`credentialPresent:false`, `credentialState:'removed'`, no reconnect flag/code);
  - unknown fields (for example a tampered `accessToken`, `refreshToken`, `capabilities`, `usefulCapabilityCount`) are dropped and never enter memory.
- Defaults are restored only when they point at an existing, non-disconnected record of the same tenant/provider scope; `isDefault` is recomputed.
- Audit entries are allow-listed (`seq`, `at`, `type` + known audit fields only; unknown fields like an injected `accessToken` dropped), de-duplicated by `seq`, sorted, bounded by `auditLimit`; `auditSeq` continues after the restored max.
- Attempts:
  - only `stateHash` is stored; `pending` / `verifying` attempts become `status:'interrupted'` tombstones (the state/nonce/PKCE verifier cannot be persisted, so they can never complete);
  - consumed attempts (`completed`, `failed`, `denied`, `stale`, `expired`) keep their status so replay detection survives a restart;
  - attempts older than `expiresAt + 1 h` (`ATTEMPT_RETENTION_MS`) are skipped.
- Staging-then-commit: validators run first, and nothing is mutated if an unexpected error occurs.
- Existing in-memory records/defaults/attempts are never overwritten (duplicates are skipped).
- `attemptStateHashes` is returned for the runtime to rebuild its own state → entry index.

`completeAuthorization` on an **`interrupted`** attempt (restored from disk, never resumable) consumes the tombstone and returns `attempt_expired` (`410`) with a message saying the attempt was interrupted; the next callback is `attempt_replayed`. The verifier is never called for an interrupted attempt.

### `reconcileWithVault()` → `{ checked, present, missing, errors }`

For every `Connected` / `Connected · Limited` record with `credentialPresent === true`, call `vault.hasSecret(record.id)`.
If the bundle is missing → `markReconnect(record, 'credential_missing')`, `credentialPresent=false`, redacted `credential_missing` audit event. Vault read errors count as `errors` and leave the record unchanged (recorded as persisted). Never returns credential material.

---

## Metadata store (`packages/shall-plugins/src/connection-store.js`)

- Default runtime path: `<effectiveDataDir>/plugin-connections.json` (the profile data dir; override seam `createApp({ pluginConnectionMetadataFile })`).
- Document:

```json
{
  "format": "shall.plugin-connections.metadata",
  "version": 1,
  "updatedAt": "<iso>",
  "scopes": [{
    "userKey": "…", "workspaceId": "…", "providerId": "github",
    "state": { "version": 1, "connections": [], "defaults": [], "audit": [], "attempts": [] }
  }],
  "attempts": [{
    "attemptId": "att_…", "stateHash": "<64 hex>", "providerId": "…",
    "userKey": "…", "workspaceId": "…", "windowId": "…", "route": "/…",
    "createdAt": "<iso>", "expiresAt": "<iso>", "bindingHash": "<64 hex>",
    "sessionId": "sess_…|null", "accountId": "acc_…|null"
  }]
}
```

- **Atomic write**: 0600 temp file in the same dir → `write` + `fsync` → `rename` → chmod 0600 → best-effort directory fsync; temp removed on failure. Directory created with mode 0700 if new. 32 MiB cap.
- **Fail-safe read**: missing → empty state (`ok:true, exists:false`); corrupt JSON → `store_corrupt`; wrong format/version/type → `store_invalid_format`; symlink/non-regular file → `store_not_regular_file`; empty/oversized → `store_invalid_size`; unreadable → `store_unreadable`. Every failure returns an **empty** state (`ok:false`) — a damaged file is never partially trusted, and `load()` never throws.
- Envelope allow-list: the attempt index accepts only the fields above (raw `state`/`nonce`/`codeVerifier` in a tampered attempt are dropped); a scope `state` carries only the five known keys (`version`, `connections`, `defaults`, `audit`, `attempts`). Record/audit fields are allow-listed again by `hydrateState`.
- No secrets are written: credentials stay only in the injected vault / macOS Keychain under `shall.plugins.connections.v1.<connectionId>` (stable `conn_…` id).

### Runtime enablement & `persistence` response

- File persistence is **enabled** when the DB is file-backed (production `createApp()` default), when an explicit `dataDir` is passed, or when `pluginConnectionMetadataFile` is set.
- A `:memory:` DB with **no** explicit `dataDir` keeps the previous process-memory behaviour (existing unit tests, including `persistence.metadata === 'process-memory'`, stay unchanged).
- `GET /connections`, `GET /connections/status` now report, when enabled:

```js
persistence: {
  metadata: 'json-file',
  pendingAttempts: 'json-file-hash-index',
  credentials: 'injected-vault' | 'macos-keychain' | 'memory-reference',
  store: { format: 'shall.plugin-connections.metadata', version: 1, loaded: true|false, degraded: false|true }
}
```

- Boot: `pluginConnectionHydrateFromStore()` reads the file, filters each scope state to its `(userKey, workspaceId, providerId)`, creates the same per-scope lifecycle/vault entry, calls `hydrateState`, and rebuilds the app-level attempt index **only** for attempts the lifecycle actually restored (hash match), dropping entries past `expiresAt + 1 h`. A throwing vault factory skips that scope for this boot and its raw (already sanitised) scope state is preserved into the next saved document (best effort). Hydration never calls the vault.
- Writes happen after: `begin` (attempt index), `callback` end (when the state index matched or the outcome was ok), `disconnect`, `default`, token `pruneAttempts()` removals (called from the gate/begin/callback), and vault-reconciliation changes.
- First `GET /connections` or `/connections/status` after boot awaits `reconcileWithVault()` for hydrated entries (one Keychain `hasSecret` probe per active record by its stable `conn_…` id), then persists any changed status. No Keychain access at boot; no lifecycle/vault is created for a profile with no persisted scopes.
- Corrupt store: `loaded:false, degraded:true`, empty state, connections list is empty (200); the next successful mutating route writes a valid 0600 file and `degraded` returns to `false` (tested).
- Write failure (disk full/read-only) is swallowed: the route still succeeds and `persistence.store.degraded` becomes `true`; metadata may be stale after restart (limit).
- Vault lookup remains per `(userKey, workspaceId, providerId)` through the existing registry/vault factory; the persisted `conn_…` id is the vault key, so hydrate → `getAccessCredential` / `disconnect` address the same Keychain item (tested at lifecycle and runtime level: disconnect removes only that id's item).

---

## Callback-session hardening (binding-cookie admission)

At `POST …/:provider/begin` the state-indexed attempt now also records:

- `sessionId = authContext.session.id` (the first-party session that started the attempt),
- `accountId = authContext.principal.accountId` (null only in the legacy, unauthenticated runtime).

At `GET …/:provider/callback` the **binding-cookie admission** (`pluginConnectionCallbackBindingAdmission`) — used only when no valid Strict session cookie was sent — now requires, in addition to the state hash and binding-cookie hash:

1. a stored `sessionId` + `accountId` (missing → fail closed),
2. the `shall_account_sessions` row exists, `revoked_at` is null, `account_id === attempt.accountId`,
3. `authNowMs() < absolute_expires_at` and `< idle_expires_at`,
4. the account and user are `active`, and `account.user_id === attempt.userKey`.

A failure returns `null` from admission → the gate answers **401 `auth/not-signed-in`** (the same as any unadmitted signed-out request); the handler/lifecycle/verifier is never reached. A resolved-but-locked session cookie still reaches the existing **423 `session/locked`** path; a resolved non-owner session still gets **403** before any fallback.

| Event on the originating session | Binding-only callback |
| --- | --- |
| live session | admitted (then lifecycle checks as before) |
| `POST /api/v1/auth/logout` (session revoked) | **401** `auth/not-signed-in` |
| `POST /api/v1/auth/lock` (session revoked with locked reason) | **401** binding-only; **423** with the locked cookie |
| idle / absolute expiry passed | **401** |
| re-auth replaced the session (`reauth-replaced` revoke) | **401** |
| account/user suspended | **401** |
| legacy runtime (auth gate off) | unchanged (no session exists) |
| auth enabled but an old attempt has no bound session | **401** fail-closed |

The session's idle timer is **not** slid by the cross-site callback (only verified against its current `idle_expires_at`); the normal Strict-session path keeps its existing behaviour.
Limits: membership/role changes are not re-evaluated beyond `active` account/user and matching `user_id` (these routes are instance-owner-only anyway). The check uses the same DB the session gate uses; a session that is revoked after the gate check but before the handler's await is not re-checked a second time.

---

## Tests added (`apps/local-runtime/test/v65-provider-persist.test.js`, 9)

| # | Test | Covers |
| --- | --- | --- |
| 1 | lifecycle export/hydrate round-trips records, defaults, audit and attempts without secrets | connect + pending attempt → export has no token/code/state/nonce/verifier; attempt keys are allow-listed; fresh lifecycle over same vault hydrates and `getAccessCredential` reads the same id; replay stays rejected; pending attempt becomes `attempt_expired` (interrupted). |
| 2 | hydrate revalidates against current flows, drops tampered fields and never throws | injected `accessToken`/`refreshToken`, forged capabilities, unknown provider, malformed records, injected audit field: all dropped; changed flow re-derives capabilities and downgrades to `Reconnect required`; null/string/array/wrong-version input never throws; skipped counts + issues. |
| 3 | hydrated credential whose vault item is missing is marked Reconnect required | same metadata over an empty vault: metadata alone does not probe; `reconcileWithVault()` → `{checked:1,present:0,missing:1,errors:0}`, status Reconnect required, `credentialPresent:false`, `errorCode:'credential_missing'`, audit event, `getAccessCredential` → `reconnect_required`. |
| 4 | metadata store writes 0600 atomically, reads fail-safe and allow-lists fields | missing → empty; atomic write leaves only the target file; mode 0600; tampered attempt raw state/nonce/verifier dropped; unknown scope-state keys stripped; corrupt JSON / wrong version / array / symlink / oversized → `ok:false` + empty state. |
| 5 | runtime restart hydrates connections, defaults and audit over stable vault ids with no secret on disk | temp `dataDir` + file DB; initial `persistence` shape; two accounts, default switch; file 0600; records/defaults/audit/attempt hash-only; scan of **all** data-dir files (incl. sqlite) for tokens/codes/state/nonce/binding; restart → same ids/status/account/default; vault scope `(user, workspace, provider)` factory call; audit `seq` continues; default switch after restart; disconnect removes only that vault id. |
| 6 | missing vault bundle marks Reconnect required and reconnect reuses the id | restart with empty vault → list reconciles to Reconnect required, persists status; reconnect same subject reuses the **same** `conn_…` id and stores the new credential under it. |
| 7 | pending attempt index is hash-only, interrupted callback expires cleanly, old attempts pruned | file attempt has `stateHash=sha256(state)`, `bindingHash=sha256(binding)`, no raw state/nonce/binding/verifier; restart 11 min later → callback with old state+binding → 410 `attempt_expired` "interrupted", verifier not called; +1 h retention → next begin prunes old app index + lifecycle attempt, file has only the new attempt; very old callback → 400 `state_mismatch`. |
| 8 | corrupt metadata file ignored fail-safe and repaired by next write | garbage JSON → `loaded:false, degraded:true`, empty list 200, no vault/lifecycle; connect works, file rewritten 0600 valid, `degraded:false`; unsupported version document also refused fail-safe. |
| 9 | lock, logout and idle expiry revoke binding-cookie callback admission via originating session | gated test-mode auth (env + injected `authTestIdp`, minted first-party sessions); valid control completes (200); after logout → 401; after lock → 401 binding-only, 423 with locked cookie; idle-expired session → 401; a new live session completes; verifier call count stays at 1 through every refused case. |

## Verification evidence (2026-12-22, Asia/Dubai)

```bash
node --test apps/local-runtime/test/v65-provider-persist.test.js
# tests 9 · pass 9 · fail 0 · skipped 0

node --test apps/local-runtime/test/v65-plugin-connection-api.test.js apps/local-runtime/test/v65-provider-callback.test.js
# tests 20 · pass 20 · fail 0 · skipped 0   (existing 15 + 5, unchanged)

node --test packages/shall-plugins/test/v65-connection-lifecycle.test.js
# tests 18 · pass 18 · fail 0

node --test apps/local-runtime/test/*.test.js
# exit 0 · tests 564 · pass 561 · fail 0 · skipped 3 (pre-existing opt-in GUI suites) · duration ≈ 52.7 s

node --test packages/shall-plugins/test/*.test.js
# exit 0 · tests 62 · pass 61 · fail 0 · skipped 1 (pre-existing optional live Playwright probe) · duration ≈ 2.5 s

npm test    # all workspaces
# exit 0 · 26 workspace test summaries · tests 1443 · pass 1438 · fail 0 · skipped 5

node scripts/secret-scan.mjs
# secret scan passed: 850 tracked text files, 0 findings (current tree only; re-run after commit)
```

## Limits / remaining work

1. **Pending OAuth attempts do not resume after a restart.** State / nonce / PKCE verifier / codes / cookies are intentionally never persisted, so a persisted pending attempt is only a hash-index tombstone: a late callback gets `attempt_expired` once (410) and is consumed; no token exchange occurs. Attempts are pruned at `expiresAt + 1 h` on the next begin/callback/gate prune; there is no background timer, so an idle app keeps expired hash entries in the file until the next connection activity.
2. **The metadata file is not encrypted**, only 0600 under the profile data dir. It contains public account metadata (subject, username, email/displayName, scopes, timestamps, audit, hashes). At-rest confidentiality is the OS user/profile directory — same trust boundary as the local DB. Credentials stay in Keychain; no access/refresh token, code, state, nonce, verifier or cookie value is ever written (tested by scanning all data-dir files).
3. **Vault reconciliation is one-directional and once per process.** On the first list/status after a boot hydration, `hasSecret(conn_id)` marks missing bundles `Reconnect required` and audits `credential_missing`. If Keychain itself is unavailable/locked (probe throws), the record is left as persisted and the probe is not retried in this process (a later credential access will return `storage_failed`). Keychain items with no metadata record (e.g. after a corrupt/overwritten file) are not enumerated or deleted — the vault has no list API (`orphan` Keychain items need manual/future cleanup).
4. **Persist failures are swallowed.** A disk-full/read-only metadata write leaves `persistence.store.degraded:true` but the connection route still succeeds; after restart metadata may be stale/absent while the vault item remains. No retry queue / no user-visible error beyond the `persistence.store.degraded` flag.
5. **Corrupt metadata starts empty; the next mutation overwrites it.** No quarantine/copy of the damaged file is kept, and records from it are not recoverable (vault items stay but are not listed). `persistence.store.degraded` shows the state until the next successful write clears it. The same applies to an unsupported store/lifecycle state version.
6. **Reconciliation touches Keychain on the first list/status after restart** (only for scopes with hydrated records and only once). Boot itself never touches Keychain. If the host injects a vault factory that throws, that scope is not hydrated this boot (its sanitised raw scope state is preserved into the next saved document on a best-effort basis; it is not retried until a later boot).
7. **Only connection HTTP routes persist.** `getAccessCredential` refresh / expiry transitions are not exposed over HTTP here; if a host adapter calls the lifecycle in-process (`getAccessCredential`, `refreshCredential`), those record/audit changes are not written to disk until a later connection-route persist (which snapshots the whole lifecycle). A follow-up could add an explicit `persist()` hook for host adapters.
8. **Session-check scope.** The originating-session check (lock/logout/idle/absolute expiry/account disabled/user mismatch) applies to binding-cookie admission in an auth-gated runtime only; the legacy (unconfigured auth) runtime has no session and is unchanged. Re-auth-replaced sessions are covered because the old session row is revoked. Membership/role changes are not re-evaluated beyond the active account/user + `user_id` match (these routes are owner-only). A revoke that lands after the gate check but before the handler's await is not re-checked.
9. **`persistence` shape changed only when the file store is enabled** (`metadata:'json-file'`, `pendingAttempts:'json-file-hash-index'`, extra `store`). The `:memory:`-without-`dataDir` test shape keeps exactly the old three-field object (`process-memory`). UI/consumers that read `persistence` should treat `metadata === 'json-file'` as the new durable mode.
10. **No change to `index.js` exports** (direct source import in the runtime); no new dependencies, migrations or manifests. The 8 provider placeholders, flow validation, verifier hooks, refresh semantics and the six routes' request/response shapes are otherwise unchanged.
11. **Manual vault orphan cleanup from an earlier process is still outstanding** (vault has no enumeration API); this workstream closes the metadata-side orphan gap (metadata hydrated + missing vault detected) and keeps the stable id so a reconnect reuses the same Keychain key.

## Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-78-provider-persist
node --test apps/local-runtime/test/v65-provider-persist.test.js                    # 9 pass
node --test apps/local-runtime/test/v65-plugin-connection-api.test.js \
           apps/local-runtime/test/v65-provider-callback.test.js                    # 20 pass
node --test apps/local-runtime/test/*.test.js                                      # 564 tests · 561 pass · 3 skipped · 0 fail
node --test packages/shall-plugins/test/*.test.js                                  # 62 tests · 61 pass · 1 skipped · 0 fail
npm test                                                                           # 26 summaries · 1443 tests · 1438 pass · 5 skipped · 0 fail
node scripts/secret-scan.mjs
git status --short                                                                 # app.js + lifecycle + connection-store + new test + this doc
```
