# APPJS-EXTRACTION-5 — central request authorization gate (w830)

**Status:** **BUILT / TESTED locally** — extraction complete; no push/PR/fetch.
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/extract-request-auth-gate`
**Base HEAD:** `e9bf83ccd8a72f2059fba75742e675766d7e52de`
**Scope:** `apps/local-runtime/src/app.js` (composition wiring only), NEW
`apps/local-runtime/src/requestAuthGate.js`, NEW
`apps/local-runtime/test/w830-request-auth-gate-extraction.test.js`, NEW
`apps/local-runtime/test/w830-request-auth-gate-matrix.fixture.json`
(756-cell frozen decision matrix). Existing tests edited only to relocate
static auth-gate source assertions into the new module. No pin/R01 edit, no
route change, no option/return-shape change, no migration, no spend/credential/
network, no push/PR/fetch.

## What moved

`authGateAuthorizeRequest` at `e9bf83cc` is the 1,429-line arrow function at
**app.js 2247–3675** (80,424 B, block SHA-256
`0ec6070ebe4f76c1d58d9b63ba24a3d39e96c618cc21547186f9fe6d9e728a8a`). Its
1,427-line interior (2248–3674, SHA-256
`102e4540bdd90b4b7ec6e65f212baa4194d814c89d3958ca4de283c5e5cd62e7`) moved
**verbatim** to `requestAuthGate.js`:

```js
export function createRequestAuthGate(deps) {
  const { /* the 22 early-bound deps */ } = deps;
  const authorizeRequest = async (c, ctx) => {
    const { pluginConnectionAttempts, pluginConnectionStateHash, pluginConnectionNowMs } = deps;
    /* original 1,427-line body, byte-identical */
  };
  return { authorizeRequest };
}
```

The only new line inside the arrow is the late-deps destructure above. The
new test asserts the interior SHA-256 equals the pre-extraction interior.
`requestAuthGate.js` has **zero imports** and exports only
`createRequestAuthGate`. No policy branch, literal, status/body, code, message,
comment or ordering inside the body changed.

### Dependencies (exact 25 outer identifiers at extraction)

The lexical scan of the moved block returned exactly these 25 names (no
mutable `let` dependency):

`PrincipalAuthorizationError`, `authGateDeny`, `authIsInstanceOwner`,
`authorizeProjectGraphGate`, `authorizeProjectHealthGate`,
`authzApprovalTargetRequire`, `authzBacklogRequire`, `authzErrorResponse`,
`authzOrganizationIds`, `authzRequestProjectId`, `authzRequire`,
`authzRequireTenantCost`, `authzTenantCostAllowed`, `db`, `memoryRowIsRevoked`,
`modelEvolutionReviewAccessForRequest`, `ownerIdForRequest`, `principalAuthz`,
`templateHasVerifiedOwnership`, `templateManageableBySession`,
`templateRowOwnership`, `templateVisibleToSession`,
`pluginConnectionAttempts`, `pluginConnectionNowMs`, `pluginConnectionStateHash`.

The first **22** are destructured once in the factory (all are declared before
the original gate position). The last **3** are declared later in `createApp`
(plugin-connection state at the old line ~12217), so app.js passes them as
**getter properties**:

```js
    get pluginConnectionAttempts() { return pluginConnectionAttempts; },
    get pluginConnectionStateHash() { return pluginConnectionStateHash; },
    get pluginConnectionNowMs() { return pluginConnectionNowMs; },
```

and `authorizeRequest` reads them from `deps` at request time. This preserves
the original closure semantics (never a construction-time TDZ read, never a
stale snapshot). The unit test moves the backing `Map`/clock between calls to
prove the getters are live.

### app.js wiring

* One import line (`import { createRequestAuthGate } from './requestAuthGate.js'; // APPJS-EXTRACTION-5: ...`).
* The original `const authGateAuthorizeRequest = async (c, ctx) => { ... };`
  is replaced in place (2248–2260 after extraction) by
  `const authGateAuthorizeRequest = createRequestAuthGate({ ...25 deps/getters } }).authorizeRequest;`.
* The original call site is unchanged:
  `await authGateAuthorizeRequest(c, context);` inside the same central
  `app.use('*', async (c, next) => { ... })` middleware, in the same order
  (after session resolution, before `await next()`).
* The surrounding gate helper definitions (`authGateDeny`, `authzRequire`,
  `authzApprovalTargetRequire`, template helpers, etc.) stay in app.js as
  before; nothing was split into cosmetic fragments.
* No app-local route, middleware order, static route, option name or return
  key changed. `previews` owner middleware still runs in addition to the gate.

## Files and stats

| File | Change | Lines | Bytes | SHA-256 |
|---|---|---:|---:|---|
| `apps/local-runtime/src/app.js` before | — | 16,148 | 988,837 | `4b441ffdf1622f63eacaaf5bc3c17ef550e13e3e4caeb5eee29e492f5cf5f712` |
| `apps/local-runtime/src/app.js` after | −1,415 lines (+1 import/−1,416 in createApp) | **14,733** | **909,364** | **`9c6d6823f9eaa02fbb4b7c9e2820345fffff736636f92ae21a10c4c1768a15ed`** |
| `apps/local-runtime/src/requestAuthGate.js` new | 1 export; 1,494 lines; 1,427-line verbatim interior | **1,494** | **83,327** | **`cdfa096f738cee09a6b7f8bdc1bfbc03335baaa4d15baaa359db7817b642dc84`** |
| `apps/local-runtime/test/w830-request-auth-gate-extraction.test.js` new | 6 tests | see file | see file | see file |
| `apps/local-runtime/test/w830-request-auth-gate-matrix.fixture.json` new | 42 prefixes × 6 methods × 3 principals = 756 expected cells | — | 50,497 | `3c176aec605c5b37869fad4ef97538029fe2ebd1b4df8ca4f5e6e2958b9df7c9` |

`createApp` 15,422→**14,006** lines (943,074→863,464 B); app.js 16,148→
**14,733** lines (988,837→909,364 B). The 1,429-line gate was replaced by a
13-line dep call + 4-line composition comment; +1 import line.

## Audit contract (before → after)

Fresh baseline was generated from clean `e9bf83cc` before any edit:
`node scripts/local/appjs-architecture-audit.mjs --out /tmp/w830/before-effective.json`
with the five existing extracted modules expanded. After extraction the same
command with `--compare /tmp/w830/before-effective.json` prints **contract
check: PASS** (10 compared fields, 0 mismatches):

* exports **6** → 6; createApp options **113** → 113; return keys **92** → 92
* effective routes **850** → 850; byMethod `{get:369,post:438,patch:25,delete:13,put:5}` → same; domains **108** → 108
* `routeTableDigest` `085e39db8b51f6babffa314fa9ddf39d084730d2813e1b3a07cafb0f1d1d6d68` → same
* `routeTableOrderDigest` `278bad798014904937c9e02510a614220441045045c445624eaaa74f62688234` → same
* app.js-local direct static routes **694** → 694; byMethod `{get:313,post:349,patch:21,delete:10,put:1}` → same; domains **102** → 102; registrar calls **33** → 33
* imports 144 statements / 389 bindings / 143 sources → **145 / 390 / 144** (the one new import)
* import graph 329 nodes / 451 internal edges → **330 / 452**; cycles 1→1 (existing shall-knowledge), package cycles 0→0, unresolved 1→1 (`v3-client.js` browser path)
* shared mutable `let`s 19→19; createApp direct declarations 557→557
* audit `policySpread.gate` now sees the 13-line composition call in app.js (expected; the 1,429-line policy body is in `requestAuthGate.js`, measured by the new test via SHA-256 + 102 literals / 42 prefixes)

Reproduce after extraction (all five `--expand-route-module` flags in any order —
same as w822):

```bash
node scripts/local/appjs-architecture-audit.mjs --out /tmp/w830/after-effective.json \
  --compare /tmp/w830/before-effective.json \
  --expand-route-module apps/local-runtime/src/v7RoutingTeamRoutes.js \
  --expand-route-module apps/local-runtime/src/gameStudioRoutes.js \
  --expand-route-module apps/local-runtime/src/v7ContextRoutes.js \
  --expand-route-module apps/local-runtime/src/v7BackupRoutes.js \
  --expand-route-module apps/local-runtime/src/previewRoutes.js
```

No new routes were added; no `--expand-route-module` change was needed.

## Tests

New `w830-request-auth-gate-extraction.test.js` — **6/6 pass**:
1. static: byte-identical moved body, exact 25 deps (22 destructured + 3
   late getters), one import + one factory call, original call site/order,
   old gate absent from app.js, no duplicated branch text, policy-only module.
2. static: 102 API path literals / 42 prefixes preserved; the fixture's 42
   representative paths all come from the gate literals.
3. unit: branch order + exact denials (release provenance before generic
   fallthrough, help GET/HEAD owner-only and owner POST 403, workspace-tree,
   remote-control, repairs, previews session/owner rule, plugin catalog
   read-shared vs write fallthrough, emergency/capture/marketplace bypass,
   unknown-path `authz/route-not-wired`).
4. unit: `%`-decoded project ids and read/write/manage action mapping; live
   getter deps for plugin-connection callback binding (wrong user 403,
   same-user workspace write, live map/clock changes and retention expiry).
5. **decision matrix**: real `createApp` + loopback IdP + 42 prefixes ×
   GET/HEAD/POST/PUT/PATCH/DELETE × signedOut/nonOwner/owner = **756 cells**,
   compared against the frozen pre-extraction fixture; identical. Endpoint
   handlers are replaced in the Hono match result by a 200 sentinel, so only
   middleware/gate decisions run (no handler side effects). A signed-out cell
   is never `ALLOW`; snapshot sanity: 84 ALLOW, 157 NO_ROUTE, 210 signed-out
   401, plus previews/help/workspace-tree/remote-control 403 families.
6. HTTP: real createApp with loopback IdP — signed-out 401
   `auth/not-signed-in`; non-owner 200 on w58/delegated routes and exact 403
   code+message on owner-only families (incl. previews-owner-only); owner
   admitted on the same routes and a real owner project POST returns 201;
   non-owner owner-workspace project create is authz-denied and writes no row;
   `/api/v1/health` public; unconfigured legacy mode stays open.

Focused after-extraction run: `w830` 6/6 pass; pre-extraction baseline of the
critical auth/security/route-gate/isolation set **216/216 pass**.

Broad auth/security/route-gate/principal/isolation + app + extraction suite
(91 test files, including new test): **715 tests, 691 pass, 12 fail, 12
skipped**. All 12 failures are the expected w678 app line/sha pin refresh only
(no handler/HTTP or gate-decision failure):

| Test file | remaining pin |
|---|---|
| `v10-help-pwr-v145-independent.test.js` (2 tests) | APP_SHA / Help v1.4.6 evidence sha `4b441ffd…` → `9c6d6823…` |
| `v10-r02-w683-f1-independent-audit.test.js` | app.js lines 16148 → 14733 |
| `v7-p011-plugin-action-boundary-wired.test.js` | app.js lines 16148 → 14733 |
| `v7-p011-plugin-action-boundary-wiring-validation.test.js` | app.js lines 16148 → 14733 |
| `v7-p108-project-graph-route-wired-validation.test.js` (2 tests: guard + final) | app.js lines 16148 → 14733; BASE_SOURCE_DIGESTS app.js `4b441ffd…` → `9c6d6823…` |
| `v7-p108-project-graph-route-wired.test.js` | app.js lines 16148 → 14733 |
| `v7-routing-team-extraction.test.js` | app.js lines 16148 → 14733 |
| `w815-game-studio-extraction.test.js` | APP_LINES_AFTER 16148 → 14733 |
| `w817-previews-extraction.test.js` | APP_LINES_AFTER 16148 → 14733 |
| `w822-context-backup-extraction.test.js` | APP_LINES_AFTER 16148 → 14733 |

Full local-runtime discovery (`node --test test/*.test.js`, 4,187 tests)
reported **4,039 pass, 34 fail, 114 skipped** at that point. One of the 34
was a gate-source assertion in `w794-global-swarm-admission-worker.test.js`
(`app.js` still must contain the swarm-admission branch); it was legitimately
relocated to `requestAuthGate.js` and that file re-ran **13/13 pass**. The
remaining 33 failures are all the same w678 app.js line/sha/bytes pin family:
line count 16148→14733, bytes 988837→909364, sha `4b441ffd…`→`9c6d6823…`,
plus the dependent real-source manifest and committed evidence JSON
fingerprints (regenerate in the w678 pin-refresh round). No handler/HTTP or
gate-decision failure was observed. A post-commit re-run on the clean tree
(`node --test test/*.test.js`, 4,187 tests) gave **4,040 pass, 33 fail, 114
skipped** — the same remaining w678 pin/manifest set only.

Route baseline digests in the prior extraction tests still pass (route table
is unchanged); only the app line/sha pins above fall to w678. w678 expected
values: **app.js 14733 lines, 909,364 bytes, SHA-256
`9c6d6823f9eaa02fbb4b7c9e2820345fffff736636f92ae21a10c4c1768a15ed`;
createApp 14,006 lines / 863,464 B**. The 1,429-line gate metrics from the
audit (old app.js-local) are replaced by module file 1,494 lines / 83,327 B /
`cdfa096f…`; effective contract unchanged.

Static gate-source assertions in these test files were legitimately relocated
(not weakened) from `app.js` to `requestAuthGate.js`:
`v7-p002-mission-extraction`, `v7-p010-release-provenance-route`,
`v7-p010-release-route-independent`, `v7-p010-release-route-failclosed-independent`,
`v7-p108-project-graph-route-wired`(-validation),
`v7-p108-project-health-route-wired`(-validation), `v7-routing-explain`,
`v7-routing-updates-plan`, `v10-help-pwr-v145-independent`,
`v10-r02-w683-f1-independent-audit`, `w794-global-swarm-admission-worker`,
`w815-game-studio-extraction`, `w817-previews-extraction`. They now assert
the same exact branch text against the module (and in several cases that
app.js no longer carries it).

Checks: `node --check` on app.js + requestAuthGate.js + new test (OK);
`git diff --check` clean; `node scripts/secret-scan.mjs` PASS; strict
`v7-p002` `<16500` line gates pass (app.js 14,733).

## Residual work

1. **w678**: refresh the remaining line/sha pins listed above from 16148 →
   14733 and `4b441ffd…` → `9c6d6823…`; route baselines unchanged.
2. Lead: review + integrate; rollback is one local `git revert` (new module
   and fixture are additive).
3. No behavior change was made: if any parity test disagrees, revert rather
   than adjust a decision.
