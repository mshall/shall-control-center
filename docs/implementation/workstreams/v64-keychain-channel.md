# V6.4 D06 — Stable/Development macOS Keychain channel isolation

**Status:** BUILT · VERIFIED_TEST (unit + disposable-temp-keychain integration + full workspace suite) · not merged
**Branch:** `swarm/v64-keychain-channel` · **Base:** `625aeed` · **Worktree:** `.worktrees/worker-140-keychain-channel` · **As of:** 2026-12-22 08:58 GST (Asia/Dubai), Node v24.15.0, Darwin 27.0.0 arm64, Swift 6.4.2
**Owner:** worker `w140-keychain-channel` (report to lead / Integrator; never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-keychain-channel`
**Scope (only these files changed):** `scripts/macos-keychain-vault.mjs`, `apps/local-runtime/src/app.js`, new `apps/local-runtime/test/v64-keychain-channel.test.js`, this handoff.

> **Headline:** Stable and Development previously addressed the **same** generic-password service for the same macOS user + provider (`com.shall.controlcenter.credentials.<user>.<provider>`), so a repeated `connectionId` gave them the same `(service, account)` pair. The Keychain service now includes the runtime profile id: Stable `shall-control-center`, Development `shall-control-center-dev`. `app.js` resolves that id from the packaged `Contents/Info.plist` (`ShallProfileName`/`ShallChannel`, the strongest signal), explicit option/env, or the runtime-profile directory (`SHALL_STATE_DIR` etc. from `runtime-config`), and always passes `channel` to the default vault. A direct `createMacosKeychainVault({…})` without `channel` keeps the legacy name. Real disposable-keychain tests write the same `(user, provider, connectionId)` into Stable and Development vaults and prove each gets a distinct service/item and returns `null` for the other's secret.

## Finding at base `625aeed` (D06 verification)

`scripts/macos-keychain-vault.mjs` built the item service as
`${servicePrefix}.${escaped(userKey)}.${escaped(providerId)}` — no channel/profile/bundle component. `apps/local-runtime/src/app.js` constructed the default vault as `createMacosKeychainVault({ userKey, providerId })` (no channel), and the vault itself had no channel option. On one macOS user account, Stable and Development therefore used the **identical** service for the same user/provider, and the identical account `${namespace}.v1.${connectionId}` for the same connection id. Nothing in the credential item identity separated the two channels: independent profiles/SQLite/ports did not help Keychain, and the macOS login/default keychain search list is shared. This is the D06 gap; it is now closed.

## What changed

| File | Change |
| --- | --- |
| `scripts/macos-keychain-vault.mjs` | Optional validated `channel` option on `createMacosKeychainStore` / `createMacosKeychainVault` / `keychainItemNames` / `validateKeychainNames`; channel component inserted into the item service; `describe()` (and store/vault objects) report `channel`. Omitted/null keeps the legacy service byte-for-byte. |
| `apps/local-runtime/src/app.js` | New exported pure `resolveKeychainChannel({ option, env, dataDir, sourceRoot })` + `KEYCHAIN_CHANNEL_PROFILES`; new `createApp({ keychainChannel })` option; default macOS vault is built with `channel: pluginConnectionKeychainChannel`; injected `pluginConnectionVaultFactory` receives an additional `channel` field. |
| `apps/local-runtime/test/v64-keychain-channel.test.js` | New 5 tests: naming/validation, injected-runner isolation, resolver precedence, `createApp` wiring, real disposable-keychain Stable-vs-Development isolation. |
| `docs/implementation/workstreams/v64-keychain-channel.md` | This handoff. |

No other file was edited: no package/lockfile, Swift/native host, package script, `connection-lifecycle.js`, `secure-store-contract.js`, routes, UI or other docs. No new dependency.

## Keychain name layout and public API

```text
legacy (no channel):
  service = com.shall.controlcenter.credentials.<escaped userKey>.<escaped providerId>
channel-scoped (channel = shall-control-center | shall-control-center-dev):
  service = com.shall.controlcenter.credentials.<escaped channel>.<escaped userKey>.<escaped providerId>
account   = shall.plugins.connections.v1.<connectionId>     (unchanged)
```

Dots in any component are `%2E`-escaped, so a channel can never collide/blur into another service component. `channel` is optional: an omitted/null value produces the old 3-component service, so existing direct `createMacosKeychainVault` callers/tests do not change. A supplied channel must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; bad values throw `KeychainVaultError { code: 'invalid_request' }` before any helper call.

```js
import {
  createMacosKeychainVault,
  createMacosKeychainStore,
  keychainItemNames,
  validateKeychainNames,
} from '../../scripts/macos-keychain-vault.mjs';

// New, channel-scoped vault (production via app.js default factory):
const vault = createMacosKeychainVault({ userKey, providerId, channel: 'shall-control-center-dev' });
// service === 'com.shall.controlcenter.credentials.shall-control-center-dev.<user>.<provider>'
// vault.describe().channel === 'shall-control-center-dev'
// legacy direct call, unchanged:
const legacy = createMacosKeychainVault({ userKey, providerId });
// service === 'com.shall.controlcenter.credentials.<user>.<provider>'; describe().channel === null

keychainItemNames({ userKey, providerId, connectionId, channel });
// -> { service: '<prefix>.<channel>.<user>.<provider>', account: '<namespace>.v1.<connectionId>' }
validateKeychainNames({ userKey, providerId, channel }); // -> { ok, errors[] }
```

`createMacosKeychainStore({…, channel})` returns the same `{get,set,delete,describe}` shape plus `channel`; `createMacosKeychainVault({…, channel})` returns the lifecycle vault contract plus `service`, `channel`, `describe()`. Existing `describe()` fields are unchanged apart from the additive `channel` (`null` for legacy). Secret transport is untouched: the value still goes to the Swift helper on stdin only; the helper argv adds only the non-secret service string.

### app.js resolver and wiring

```js
import { createApp, resolveKeychainChannel, KEYCHAIN_CHANNEL_PROFILES } from '../src/app.js';

createApp({ keychainChannel: 'shall-control-center-dev' });
// optional seam; default null. Invalid explicit option throws TypeError.

resolveKeychainChannel({ option, env, dataDir, sourceRoot });
// -> profile id string ('shall-control-center' | 'shall-control-center-dev' | explicit valid id)
```

`resolveKeychainChannel` precedence (highest first):

| # | Source | Detail |
| --- | --- | --- |
| 1 | explicit `createApp({ keychainChannel })` | accepts a profile id or channel name (`stable`/`release` → Stable profile, `development`/`dev` → Development profile); wins over everything. Invalid option throws. |
| 2 | packaged `Contents/Info.plist` of the bundle that runs the JS | resolves `SOURCE_ROOT` = `.../Contents/Resources/runtime`, reads sibling `Contents/Info.plist`; uses `<key>ShallProfileName</key><string>…</string>` then `<key>ShallChannel</key>` (maps `stable`/`development`). Deliberately beats ambient env: the native host forwards launch env and `SHALL_CHANNEL` is also an unrelated production signal. |
| 3 | env for a source/dev run | `SHALL_KEYCHAIN_CHANNEL`, then `SHALL_PROFILE_NAME`, then `SHALL_CHANNEL`; accepts profile id or channel name. Invalid env values are ignored (startup is not broken). |
| 4 | known runtime-profile directory name | scans path segments of `SHALL_STATE_DIR`, `SHALL_DATA_DIR`, the app `dataDir` and default `DATA_DIR` for exactly `shall-control-center` / `shall-control-center-dev`. Only these known names are accepted from a path (an arbitrary temp dir never becomes a channel). The packaged launcher's `runtime-config` writes `SHALL_STATE_DIR=…/Application Support/<profileName>` and the host passes it to the runtime. |
| 5 | fallback | `shall-control-center` (Stable profile) for a bare source/test run, so app.js always supplies a channel. |

The default factory call is now
`createMacosKeychainVault({ userKey, providerId, channel: pluginConnectionKeychainChannel })`.
The injected factory seam is called with `{ userKey, workspaceId, providerId, channel }` (existing factories that destructure only the old three fields are unaffected). On non-darwin the memory vault path is unchanged and still non-persistent. No route returns a secret; the channel only appears in non-secret vault descriptions/service names/test assertions.

## Legacy login-keychain names — migration implication

- Credentials written by the pre-change runtime/default factory live in the user's login keychain under the **legacy** service `com.shall.controlcenter.credentials.<user>.<provider>` with account `shall.plugins.connections.v1.<connectionId>`.
- After this change `app.js` **always** passes a channel, so new lookups use `…credentials.shall-control-center.<user>.<provider>` (Stable) or `…credentials.shall-control-center-dev.<user>.<provider>` (Development). Existing legacy items are **not read** and are **not auto-migrated**. The channel vault is a new `(service, account)` identity, so `getSecret` returns `null` for a legacy-only item (verified in the disposable-keychain test: the legacy service has no channel item and channel vaults never see the legacy item).
- There is intentionally **no fallback to the legacy service**. A fallback would let Development read Stable's legacy item (same user/provider/connection id), reintroducing exactly the D06 cross-channel access. `createMacosKeychainVault({…})` without `channel` still addresses only the legacy name; this compatibility is for direct callers/tests, not a production lookup path.
- Migration options for an existing legacy item: reconnect/re-authorize the provider so the lifecycle stores a new channel-scoped item (then delete the old item in Keychain Access), or manually re-file the old generic-password item's service to the channel-scoped name (same account). No migration script is added here and no secret is ever exported/printed. Old items otherwise remain orphaned in the login keychain until the user removes them.
- No Keychain/login-keychain item was read or written by the automated tests: the integration test creates a disposable temp keychain (random ephemeral password), passes its explicit path to every call, and deletes it in `t.after`; the user search list is asserted unchanged before/after.

## Test evidence (2026-12-22, Asia/Dubai)

Environment: Darwin 27.0.0 arm64, Node v24.15.0, `/usr/bin/swiftc` present, `/usr/bin/security` present.

```bash
cd .worktrees/worker-140-keychain-channel

node --test apps/local-runtime/test/v64-keychain-channel.test.js
# tests 5 · pass 5 · fail 0 · skipped 0 · duration ≈ 0.86 s (real temp-keychain test ran)

node --test apps/local-runtime/test/v65-keychain-vault.test.js apps/local-runtime/test/v65-plugin-connection-api.test.js
# tests 22 · pass 22 · fail 0 · skipped 0

node --test apps/local-runtime/test/*.test.js
# tests 867 · pass 849 · fail 0 · skipped 18 (all pre-existing opt-in live GUI/Playwright/packaged e2e)

npm test    # every workspace test script (root npm test --workspaces --if-present)
# tests 1816 · pass 1796 · fail 0 · skipped 20 (the 18 opt-in live tests + vendor/cezar not initialized + optional playwright live probe)

node scripts/secret-scan.mjs
# secret scan passed (current tree): 0 findings
```

| # | New test | Covers |
| --- | --- | --- |
| 1 | channel names are validated and add a distinct service component while preserving the legacy default | legacy exact service/account; Stable vs Development service differ with same account; `channel:null` legacy; dot escaping; invalid channel (`''`, space, `/`, `..`, >64, non-string) rejected before helper call; `createMacosKeychainStore` invalid channel does not call runner |
| 2 | channel-scoped vaults isolate the same user/provider in the injectable helper runner | three distinct services (Stable/Development/legacy); same key `conn_shared`; Stable secret readable only by Stable, Development only by Development, legacy only legacy; remove/update isolation; `describe().channel`; argv-like fields contain no secret material |
| 3 | resolveKeychainChannel: option > packaged Info.plist > env > profile path > stable fallback | option mapping (`development`/`stable`/profile id/TypeError), packaged `ShallProfileName`/`ShallChannel` resolution from `Contents/Resources/runtime`, packaged value beats decoy env, env names/mapping/invalid ignored, `SHALL_STATE_DIR`/`SHALL_DATA_DIR`/`dataDir` profile basename, unrelated path and no-signal fallback |
| 4 | createApp resolves the Keychain channel and passes it to the connection vault factory | real Hono `begin` route triggers lifecycle + vault creation; factory receives `channel` = fallback Stable, explicit option overriding dev env, `SHALL_CHANNEL=development`, `SHALL_STATE_DIR=.../shall-control-center-dev` |
| 5 | macOS integration: Stable and Development vaults get distinct Keychain services/items and cannot read each other | real disposable temp Keychain: distinct services per channel; put same `(user, provider, conn_shared)` in both; cross reads `null`; `security find-generic-password -s/-a` proves both items; legacy service has no channel item; remove/update isolation; legacy direct vault works separately; `describe()` has no token; temp keychain deleted; user search list unchanged |

Existing keychain suite (7 tests, incl. 2 real temp-keychain tests) and the 15 plugin-connection API tests still pass unchanged; the new test file adds 5 tests. Full-suite fixtures use only synthetic `fixture-*` values.

## Honest limits

- **No fresh packaged-app/DMG/LaunchServices run is claimed here.** The resolver is unit-tested against the exact XML plist shape written by `scripts/v64-package-helpers.mjs` (`ShallProfileName` + `ShallChannel`), and the packaged layout `Contents/Resources/runtime` + `Contents/Info.plist` is asserted. A full two-channel packaged UI e2e (the existing v64 channel-isolation opt-in test) was not rerun; the non-opt-in contract tests passed.
- **No automatic migration.** Existing pre-change login-keychain items under the legacy service are orphaned as described above; reconnect or manual service re-file is required. No login-keychain item was touched by this work.
- **Namespace, not cryptographic isolation.** Distinct service names stop the runtime's vault API from reading the other channel's item. All processes of the same macOS user can still reach the shared login keychain subject to the existing Keychain ACL/prompt model (unchanged from the vault's documented limits).
- **Source dev must select Development explicitly** (`SHALL_CHANNEL=development` / `SHALL_KEYCHAIN_CHANNEL=…` / a `…/shall-control-center-dev` state/data dir); a bare source checkout has no bundled Info.plist and defaults to the Stable profile. Packaged Stable/Development bundles resolve from their own Info.plist; ambient `SHALL_CHANNEL` cannot flip them.
- **Relies on existing packaging metadata:** the change is confined to `app.js` + the keychain module; it does not modify the Swift host, launcher or package script. If a future package renames `ShallProfileName`/`ShallChannel` or moves `Contents/Resources/runtime`, the resolver falls back to env/profile directory/Stable as documented. `SHALL_PROFILE_NAME` is an accepted internal alias, not a variable the current launcher sets.
- Keychain integration remains macOS + Swift-toolchain + deprecated file-based `SecKeychain*` generic-password items only, as merged; no Data Protection keychain, iCloud sync or Touch ID claims. Non-darwin keeps the non-persistent memory vault.

## Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-140-keychain-channel
node --test apps/local-runtime/test/v64-keychain-channel.test.js              # 5 pass (real temp keychain)
node --test apps/local-runtime/test/v65-keychain-vault.test.js               # 7 pass
node --test apps/local-runtime/test/v65-plugin-connection-api.test.js        # 15 pass
SHALL_KEYCHAIN_VAULT_TEST=0 node --test apps/local-runtime/test/v64-keychain-channel.test.js  # unit/wiring pass, integration skipped
node --test apps/local-runtime/test/*.test.js                                 # 867 tests · 849 pass · 18 skipped · 0 fail
npm test                                                                      # 1816 tests · 1796 pass · 20 skipped · 0 fail
node scripts/secret-scan.mjs                                                  # 0 findings
git status --short
```
