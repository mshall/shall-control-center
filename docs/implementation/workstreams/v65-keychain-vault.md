# V6.5 §6.4 — macOS Keychain-backed credential vault

**Status:** BUILT · TESTED (7/7 tests, incl. 2 real disposable-keychain integration tests on macOS) · not merged
**Branch:** `swarm/v65-keychain-vault` · **Base:** `c3d3b89` · **Worktree:** `.worktrees/worker-72-keychain-vault` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, Darwin 27.0.0 arm64, Swift 6.4.2
**Owner:** worker `w72-keychain-vault` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-keychain-vault`

> **Headline:** a new, dependency-free macOS Keychain backend now sits behind the existing secure-store contract. It ships both a `{get,set,delete}` store and the connection-lifecycle vault contract (`{putSecret,getSecret,removeSecret,hasSecret}`). A generic-password item is namespaced `service = prefix.user.provider` / `account = namespace.v1.connectionId`; names are validated; secret material travels to a small Security-framework helper over **stdin/stdout only** (never argv, env, files or logs); not-found maps to `null`/idempotent delete and denied maps to `keychain_denied`. Tests include a real disposable temp keychain created, unlocked and deleted in a temp dir — the login/default keychain was never used by the suite.

## Files added (new files only)

| File | Purpose |
| --- | --- |
| `scripts/macos-keychain-vault.mjs` | Keychain store + lifecycle vault wrapper, name validation, OSStatus mapping, secret-safe Swift helper (embedded source, compiled once into a private temp cache), process runner, error type. |
| `apps/local-runtime/test/v65-keychain-vault.test.js` | 5 unit tests (injected runner: names, validation, secret-not-in-argv, status mapping, vault contract) + 2 real macOS Keychain integration tests on a disposable temp keychain (skipped when macOS / `/usr/bin/security` / `swiftc` unavailable or `SHALL_KEYCHAIN_VAULT_TEST=0`). |
| `docs/implementation/workstreams/v65-keychain-vault.md` | This handoff. |

No existing file was edited: no `package.json`, lockfile, `secure-store-contract.js`, `connection-lifecycle.js`, `index.js`, routes, UI or other docs. No new dependency. Nothing merged or pushed.

## Requirement → evidence map

| V6.5 §6.4 requirement | Implementation | Test(s) |
| --- | --- | --- |
| Real macOS Keychain-backed vault implementing `{get,set,delete}` or the lifecycle vault contract | `createMacosKeychainStore()` returns `{backend:'macos-keychain', persistent:true, get,set,delete, describe()}`; `createMacosKeychainVault()` wraps it with the existing `createCredentialVault()` so the lifecycle contract (`putSecret/getSecret/removeSecret/hasSecret`) is satisfied. Real items via `SecItemAdd/SecItemUpdate/SecItemCopyMatching/SecItemDelete`. | unit "connection-lifecycle vault contract…"; integration "disposable keychain supports the full vault contract…" and "store backend round-trip…" |
| Namespaced service/account per user/provider/connection | `service = ${servicePrefix}.${escaped(userKey)}.${escaped(providerId)}`, `account = ${namespace}.v1.${connectionId}` (`keychainItemNames()` exposes the exact pair). Dots inside a component become `%2E` so `a.b`+`c` ≠ `a`+`b.c`. Different user or provider → different service; different connection → different account. | "names are validated and namespaced…"; integration writes the same `conn_alpha` for user A/B and github/slack and proves isolation |
| Use stdin / avoid secrets in argv; never log or print secrets | Helper protocol: service/account/keychain path are the only argv; the credential is written to the helper's **stdin**; `get` returns base64 on stdout to Node memory only. Errors from helper stdout/stderr are never interpolated into messages. Helper stdout/stderr are not logged. | unit "store round-trips through the injectable runner and keeps secrets out of argv-like fields"; "Security status mapping… failures are redacted" (stderr/stdout content absent from error) |
| Validate names | `validateKeychainNames()` (non-throwing) and throwing `assertKeychainNames`: userKey 1–64 `[A-Za-z0-9._@+-]`, providerId 1–40 `[A-Za-z0-9._-]`, servicePrefix, namespace, connectionId, plus store-key regex (3–255, no whitespace/control), absolute keychain path, timeout bounds. Invalid input throws `KeychainVaultError` `invalid_request` before any helper call or Keychain access. | "names are validated…"; "store rejects invalid names, paths, keys and values before calling the runner" |
| Error mapping: not-found / denied | `mapKeychainStatus()`: `0→ok`, `-25300→not_found`, `-25293/-25308/-128→denied`, `-25291/-25294/-25295/-4→unavailable`, `-50→invalid_request`, else `failed`. `get` → `null` for not-found; `delete` idempotent for not-found; other errors raise `KeychainVaultError` with stable `.code`. Vault wrapper surfaces contract `SecureStoreError('store_failed')` without backend text. | "Security status mapping…"; integration calls `get` on a missing item (`null`) and deletes a missing item twice |
| Test on disposable temp keychain; never touch login/default keychain; honest headless limit | Integration tests: `mkdtempSync` → `security create-keychain -p <random> …/disposable.keychain-db` → `unlock-keychain` → vault/store → `delete-keychain` + `rm -rf` in `t.after`; every call passes the explicit path (`kSecUseKeychain` on add, `kSecMatchSearchList` on read/update/delete). User keychain search list is snapshotted before and asserted equal after. Explicit path is fail-closed: Node checks the file exists/is regular and the helper calls `SecKeychainGetStatus` (because `SecKeychainOpen` alone succeeds for a non-keychain path and would let `SecItemAdd` fall back to the login keychain). | integration tests; "fail-closed explicit paths" test rejects a `not-a-keychain.txt` path with `keychain_unavailable` status `-25295` |
| No existing files edited; scoped commit | only the 3 new files above | `git status --short` / commit diff |

## Public API

```js
import {
  KEYCHAIN_BACKEND, KEYCHAIN_SERVICE_PREFIX, KEYCHAIN_ERROR_CODES, KeychainVaultError,
  validateKeychainNames, keychainItemNames, mapKeychainStatus,
  createMacosKeychainStore, createMacosKeychainVault,
} from '../../scripts/macos-keychain-vault.mjs';
```

### Lifecycle vault wrapper (primary wiring entry point)

```js
import { createMacosKeychainVault } from '../../scripts/macos-keychain-vault.mjs';
import { createConnectionLifecycle } from '../../packages/shall-plugins/src/connection-lifecycle.js';

const vault = createMacosKeychainVault({ userKey, providerId: 'github' });
// optional: { namespace, maxSecretBytes, servicePrefix, keychainPath, timeoutMs,
//             runHelper, helperPath, cacheDir, swiftcPath }

const lifecycle = createConnectionLifecycle({ flows, vault, verifyAuthorization, refreshCredential });
```

Returns the existing vault contract plus `service`:

`{ contractVersion, namespace, backend:'macos-keychain', service, describe(), putSecret(id,obj), getSecret(id), removeSecret(id), hasSecret(id) }`

- `putSecret(connectionId, secret)` → `{ stored:true, key:'shall.plugins.connections.v1.<connectionId>' }`; JSON object bundles only, 32 KiB default (contract unchanged).
- `getSecret` → parsed object or `null`; `removeSecret` → `true` (idempotent); `hasSecret` → boolean.
- `describe()` → `{contractVersion, namespace, backend:'macos-keychain', maxSecretBytes, methods:[…], persistent:true, service, keychain:'default'|'explicit', keychainPath}`.
- Errors from the store are wrapped by `createCredentialVault` as `SecureStoreError { code:'store_failed' }` without backend text; direct store use exposes `KeychainVaultError` codes.

### Low-level store

```js
const store = createMacosKeychainStore({ userKey, providerId }); // { get,set,delete }
// store.get(key) -> UTF-8 string | null ; store.set(key, string|Uint8Array|ArrayBuffer) ;
// store.delete(key) -> void (missing = no-op)
// store.backend === 'macos-keychain', store.persistent === true, store.service, store.describe()
// store.describe() -> {backend, persistent, service, namespace, keychain, keychainPath, timeoutMs, helper, methods:['get','set','delete']}
```

Keys are the existing secure-store keys `namespace.v1.connectionId` (validated: 3–255 chars, letters/digits `. _ : -`, starts alphanumeric). With `createCredentialVault({ store })` the account attribute is exactly that key.

### Names, layout and validation

| Field | Rule | Used for |
| --- | --- | --- |
| `userKey` | `^[A-Za-z0-9][A-Za-z0-9._@+-]{0,63}$` | service component (dots `%2E`-escaped) |
| `providerId` | `^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$` | service component (dots `%2E`-escaped) |
| `connectionId` | `^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$` | account tail via `credentialStoreKey()` |
| `namespace` | `^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$` (default `shall.plugins.connections`) | account prefix |
| `servicePrefix` | `^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$` (default `com.shall.controlcenter.credentials`) | service prefix |
| `keychainPath` | absolute path (≤1024 chars, no newline/NUL) or omitted | explicit keychain; omitted = default keychain (production) |

`keychainItemNames({userKey, providerId, connectionId, namespace?, servicePrefix?})` → `{service, account}` (for audit/Keychain Access). `validateKeychainNames()` → `{ok, errors[]}`. `mapKeychainStatus(osStatus)` → `'ok'|'not_found'|'denied'|'unavailable'|'invalid_request'|'failed'`.

### Error codes (`KEYCHAIN_ERROR_CODES` / `KeychainVaultError.code`, `.status`, `.operation`)

| Code | When | Store behaviour |
| --- | --- | --- |
| `invalid_request` | name/key/path/timeout/value validation (`-50` also maps here) | throws before helper call |
| `keychain_unavailable` | non-macOS, no swiftc/helper build failure, missing/non-keychain explicit path, `errSecNoSuchKeychain`/`errSecInvalidKeychain`/`errSecNotAvailable`/unimplemented | throws |
| `keychain_denied` | `errSecAuthFailed(-25293)`, `errSecInteractionNotAllowed(-25308)`, `errSecUserCanceled(-128)` | throws |
| `keychain_not_found` | helper reports `errSecItemNotFound(-25300)` | `get`→`null`; `delete`→no-op; other operations throw |
| `keychain_failed` | any other OSStatus, malformed/absent helper JSON, nonzero exit without JSON | throws (no stdout/stderr text in message) |
| `keychain_timeout` | helper/compile exceeded `timeoutMs` / 120 s | throws |
| fixed `store_failed` | `createCredentialVault` wraps any store error for the lifecycle contract | throws `SecureStoreError('store_failed')` |

### Options (store and vault)

| Option | Default | Meaning |
| --- | --- | --- |
| `userKey`, `providerId` | required | namespace scope; validated at construction |
| `namespace` | `shall.plugins.connections` | vault namespace / account prefix |
| `servicePrefix` | `com.shall.controlcenter.credentials` | item service prefix |
| `keychainPath` | `null` | explicit keychain file; all operations restricted to it. Tests always set a temp path. |
| `timeoutMs` | `15000` | helper process timeout (500–600000) |
| `maxSecretBytes` | contract default 32768 | vault only |
| `runHelper` | `null` | unit-test injection: `async ({operation, service, account, keychainPath, stdin}) => {status, stdout, stderr, timedOut?}`. Bypasses Swift/Keychain entirely. |
| `helperPath` | `null` | use a prebuilt compatible helper binary |
| `cacheDir`, `swiftcPath` | temp dir, `/usr/bin/swiftc` or `xcrun --find swiftc` | helper compile overrides (tests/deployments) |

## Security model (why no secret is in argv)

1. The store invokes a small **Swift helper** (source embedded in the module; uses the Security framework) with argv `[operation, service, account, keychainPath]` — no secret. The value to store is piped to the helper's **stdin**; `get` returns a one-line JSON `{ok:true, found:true, valueBase64}` on stdout, read into Node memory only. The helper never prints the secret in an error message (errors are `{ok:false,status:<OSStatus>}` only).
2. The helper is compiled once with `swiftc -O` into `os.tmpdir()/shall-keychain-vault-helper/keychain-helper-<sha256(source)[:16]>` (directory created 0700, binary 0700; source/binary temp names are removed afterwards). It is spawned directly (never via a shell). All item operations go through this same binary, so the Keychain ACL created with the item trusts the helper that later reads/updates/deletes it.
3. `/usr/bin/security` is **not** used for item writes: its CLI only takes the password prompt when no keychain argument is possible (last-option `-w` ⇒ default keychain), and `-w <password> <keychain>` puts the secret in argv. Rejected. `/usr/bin/security` is used only by the test fixture for the disposable keychain (create/unlock/delete; ephemeral random temp password, no vault data).
4. Explicit `keychainPath` scoping: `kSecUseKeychain` on add; `kSecMatchSearchList` on copy/update/delete; Node checks the file exists & is regular; helper calls `SecKeychainGetStatus` after `SecKeychainOpen`. This last check is essential: `SecKeychainOpen` succeeds for a non-keychain path and `SecItemAdd` would otherwise silently write to the login keychain (verified during development; guard test added).
5. No logging in the module. `KeychainVaultError` messages contain only operation, numeric OSStatus and fixed text. Child stdout/stderr are never included in messages. Helper compile/run failures are generic.
6. No secrets in the repo: tests use `fixture-*` values only.

## Test evidence (2026-12-22, Asia/Dubai)

Environment: Darwin 27.0.0 arm64, Node v24.15.0, `/usr/bin/security` present, Swift 6.4.2 (`/usr/bin/swiftc`). The two integration tests **ran (not skipped)** against a disposable temp keychain and cleaned it up; `security list-keychains -d user` was unchanged before/after.

```bash
node --test apps/local-runtime/test/v65-keychain-vault.test.js
# tests 7 · pass 7 · fail 0 · skipped 0 · duration ≈ 0.99 s

node --test apps/local-runtime/test/*.test.js
# tests 506 · pass 505 · fail 0 · skipped 1 · duration ≈ 68.8 s   (the 1 skip is the pre-existing optional live Playwright probe)

node --test packages/shall-plugins/test/v65-connection-lifecycle.test.js
# tests 18 · pass 18 · fail 0

node scripts/secret-scan.mjs
# secret scan passed: 830 tracked text files, 0 findings (current tree only)
```

| # | Test | Covers |
| --- | --- | --- |
| 1 | names are validated and namespaced… | service/account shape, user/provider/connection separation, dot escaping, custom namespace/prefix, 8 invalid-name cases throw `invalid_request` |
| 2 | store rejects invalid names, paths, keys and values… | invalid scope/path/timeout at construction; invalid get/set/delete keys and non-string/bytes value; zero runner calls; vault construction validation |
| 3 | store round-trips through the injectable runner… | set/get/delete, string + Uint8Array + ArrayBuffer, missing→null, idempotent delete, service/account/keychainPath passed, **secret only in stdin, absent from argv-like fields**, `describe()` |
| 4 | Security status mapping… | 0/-25300/-25293/-25308/-128/-25291/-25294/-25295/-4/-50/-1 mapping; denied on get/set/delete; not-found→null/idempotent (set throws `keychain_not_found`); unavailable; failed; stdout/stderr secret not echoed; timeout; non-macOS |
| 5 | connection-lifecycle vault contract… | putSecret/getSecret/hasSecret/update/removeSecret/idempotent remove, contract envelope + size validation, contract `store_failed` wrapping, describe() has no secret |
| 6 | macOS integration: disposable keychain… | real keychain: put/get/has/update/remove; attribute lookup via `security find-generic-password -s/-a <path>` (no `-w`, no secret printed) proves the namespaced service/account landed in the temp keychain; same connectionId isolated by user and provider; other user's item survives delete; search list unchanged; temp keychain deleted |
| 7 | macOS integration: store backend round-trip… | direct `{get,set,delete}` real round-trip; missing→null + idempotent delete; non-keychain file rejected (`keychain_unavailable`, status -25295) and nothing written to temp keychain; missing path rejected before spawn; search list unchanged |

Test gating: `process.platform === 'darwin'`, `/usr/bin/security` exists, `swiftc --version` works (or `xcrun --find swiftc`), and `SHALL_KEYCHAIN_VAULT_TEST !== '0'`; otherwise the two integration tests report as skipped with the reason.

## Integration notes for the lead

1. **One vault per `(userKey, providerId)`.** `createConnectionLifecycle` accepts one `vault` object and calls `putSecret(connectionId, …)` without a scope argument, so wire either:
   - one lifecycle per `(userKey, providerId)` (simplest; each gets `createMacosKeychainVault({userKey, providerId})`), or
   - a host-side router vault that, for a given `connectionId`, finds the owning connection's `(userKey, providerId)` in the lifecycle records and delegates `putSecret/getSecret/removeSecret/hasSecret` to the matching `createMacosKeychainVault` instance (cache instances per scope).
   The vault cannot infer user/provider from the opaque `connectionId` alone; the scope is part of the constructor by design.
2. **Production default keychain:** omit `keychainPath` to use the user's default keychain search list (normal macOS login keychain). **Tests/dev must always pass an explicit temp path** (never the login keychain).
3. **First use compiles the Swift helper** (1–3 s, output cached in temp dir). If `swiftc` is not installed, operations fail with `keychain_unavailable` and a fixed message ("Install Xcode Command Line Tools…"); there is no argv-based fallback. Packaging can ship/prebuild a compatible helper and pass `helperPath` to avoid the compiler.
4. **The vault wrapper returns the contract object plus `service`**; `describe()` adds `persistent`, `service`, `keychain`, `keychainPath`. Passing it to `createConnectionLifecycle({ vault })` is enough.
5. **No metadata, attempts, defaults or audit are touched here** — that stays with `connection-lifecycle.js` (in-memory) as before. This module only persists credential bundles.
6. **Revocation:** this vault has no revoke call; `disconnectConnection` removes the local item via the vault and returns provider instructions as before.

## Honest limits / remaining work

1. **macOS + Swift toolchain only.** Uses the file-based Keychain (generic passwords) via deprecated-but-working `SecKeychain*` APIs on macOS 27; no Data Protection keychain (`kSecUseDataProtectionKeychain`), iCloud Keychain sync, Touch ID gating or Secure Enclave.
2. **Not wired into the app.** No existing file was changed; no HTTP route, lifecycle factory call site, UI, or feature flag enables this vault. The secure-store default remains the memory reference; wiring is the lead's integration step.
3. **Scope routing** (see above) is not solved by this module alone: the lifecycle's single `vault` needs one lifecycle per user/provider or a host router.
4. **Denied mapping is unit-tested**, not live-simulated: we did not lock a test keychain (a locked-keychain Security query can show a GUI prompt, which is exactly the headless risk we avoided). Real `errSecAuthFailed`/`errSecInteractionNotAllowed`/`errSecUserCanceled` OSStatus values map to `keychain_denied` and the contract wraps them as `store_failed`.
5. **Keychain ACL prompts:** items are created trusting the helper binary. If the cached helper is rebuilt with a changed source hash (cache miss/cleanup/update), macOS may prompt the user once to allow the new helper to access existing items. This was not exercised headless (the same helper read/updated/deleted its own items without prompts; `security find without -w` for attributes also did not prompt). Production should keep the helper path/build stable or call `helperPath` to a stable prebuilt binary.
6. **Disposable test keychain password is on the `security` CLI's argv** (`security create-keychain -p` / `unlock-keychain -p` have no stdin form): it is a random ephemeral value for a temp file in `mkdtempSync`, never printed, and the keychain is deleted. This is *not* a vault secret; vault secrets never appear in argv (unit-asserted). `security create-keychain` did not add the temp keychain to the user search list in our runs (list snapshot asserted equal).
7. **Binary values:** `get` decodes stored bytes as UTF-8 text; fine for the JSON-envelope vault contract (UTF-8 JSON from `putSecret`). Arbitrary non-UTF-8 binary payloads are not round-tripped bit-exactly through `get`.
8. **Concurrency:** operations are independent processes; helper install is atomic-rename-safe; no additional cross-process locking/rotation. Keychain serialises item updates.
9. **Helper cache lifetime:** `os.tmpdir()/shall-keychain-vault-helper` is not auto-cleaned (temp OS cleanup applies). Source/binary temp compilation files are removed.
10. **Not run:** full workspace `npm test` (this worker ran the complete local-runtime suite, the connection-lifecycle package test and the secret scan). No live provider OAuth exchange (out of scope; unchanged).

## Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-72-keychain-vault
node --test apps/local-runtime/test/v65-keychain-vault.test.js   # 7 pass (2 real temp-keychain integration)
SHALL_KEYCHAIN_VAULT_TEST=0 node --test apps/local-runtime/test/v65-keychain-vault.test.js  # 5 pass, 2 skipped
node --test apps/local-runtime/test/*.test.js                    # 506 tests: 505 pass, 1 pre-existing skip
node --test packages/shall-plugins/test/v65-connection-lifecycle.test.js  # 18 pass
node scripts/secret-scan.mjs                                      # 0 findings
git status --short                                                # only the 3 new files
```
