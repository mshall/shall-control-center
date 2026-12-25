# APPJS-EXTRACTION-1 — v7 routing + Auto Team routes (w801)

**Status:** **BUILT / TESTED locally** — extraction complete, no push/PR/merge.
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/extract-v7-routing-team-routes`
**Base / pre-commit HEAD:** `c1ad4c957323e105f76b256f680e71a8ce9ccf8b`
**Scope:** `apps/local-runtime/src/app.js` (composition wiring only), NEW
`apps/local-runtime/src/v7RoutingTeamRoutes.js`, NEW
`apps/local-runtime/test/v7-routing-team-extraction.test.js`, static pin
relocation in two existing route tests, additive `--expand-route-module`
support in `scripts/local/appjs-architecture-audit.mjs`. No pins/R01 edits,
no schema/migration, no other route family, no network/spend/credentials.

## What moved

The complete block at the old lines 9972–10066 (95 lines) moved verbatim:
the top comment, `v7RtError` / `v7RtGet` / `v7RtPost`, and all **55** route
registrations — **17** `/api/v1/v7/routing/*` + **38** `/api/v1/v7/team/*`
(GET 22, POST 25, PUT 4, PATCH 3, DELETE 1). The moved handler text is
byte-identical to the old block (`oldBody === newBody`, 8,283 chars).

`app.js` now has one import plus one composition call at the exact original
sequence point:

```js
registerV7RoutingTeamRoutes(app, { v7RoutingTeam, v7JsonBody, v7BadBody });
registerAutoTeamExplainRoute(app); // unchanged trailing call
```

The previous route is `GET /api/v1/remote-mobile/travel-readiness`; the next
is `GET /api/v1/v7/lifecycle/status`. `registerAutoTeamExplainRoute(app)`
stays immediately after the last routing/team route on the same line text as
before. Auth-gate code is untouched (these routes still use the existing
owner-only `/api/v1/v7/*` branch); no route path literal remains in app.js.

## Files and stats

| File | Change | Lines | Bytes | SHA-256 |
|---|---|---:|---:|---|
| `apps/local-runtime/src/app.js` before (c1ad4c95) | — | 16,498 | 1,027,482 | `7521aeda…a286fc3f` |
| `apps/local-runtime/src/app.js` after | 7 insertions / 95 deletions (net −88) | **16,410** | **1,018,745** | `fe0c86eaceffe17c54f60e04f7c62dc4e8a02f34df89e7785aa017e3a27eacce` |
| `apps/local-runtime/src/v7RoutingTeamRoutes.js` new | 1 export; 1 import; 55 routes | **105** | 9,694 | `1bb36276cf9490eb9f9c82e65c5712c75a64c9e907cf7c6050b32b5adf41e040` |
| `apps/local-runtime/test/v7-routing-team-extraction.test.js` new | 5 tests (3 static, 2 HTTP) | 350 | 18,210 | `07da0e68200c575d5eaec45ec73efc2607e3c324250d111e2f476916ea3e2cd6` |
| `scripts/local/appjs-architecture-audit.mjs` | additive flag +96/−1 | 1,510 | 76,796 | `d6dd6ae8415bf1b49c1e50578966e54412ce3dba366c687df311ecf2e7ac9c3d` |

`createApp` direct-scope declarations fall 559→556; app.js direct static-path
registrations 848→793, domains 107→105, registrar calls 26→27. The removed
`v7RoutingTeamErrorStatus` import binding is now imported by the route module
from `./v7RoutingTeamRuntime.js`; app.js's remaining imports/exports are
unchanged (**6 exports**).

## Audit contract (before → after)

Baseline audit at c1ad4c95 (not the 40b35a32 report) reports **110 options**
and **89 return keys**, not the audit-document's historical 104/82. All
non-route contract fields are unchanged after extraction.

- Baseline (before): 848 routes; byMethod `{get:368,post:437,patch:25,delete:13,put:5}`;
  107 domains; table digest `b6c4d39bbb627df7f5369d1b0b81eb7d47e456ecd165808889b8e5509316da5b`;
  order digest `29fcccf93546363abdcb19e905af432009e7e280bbb73807441490fbb12b63d2`.
- After, app.js-local (default audit): 793 routes; byMethod
  `{get:346,post:412,patch:22,delete:12,put:1}`; 105 domains; table digest
  `977d54fca97819c9046998dd6ccd478525f252fac9fa0e92d625d51a5e12df6b`;
  order digest `28978f1bf57c7aa842ad0ec8601e8d1898e35fbbaccfb0d7d43d62f69916cc5b`.
  Plain `--compare` therefore reports the five route counters as expected
  mismatches: they intentionally count app.js only.
- After, **effective** (app.js + the called registrar's routes re-inserted at
  its call line): **848 routes**, identical byMethod, 107 domains, identical
  `routeTableDigest` `b6c4d39b…316da5b` and `routeTableOrderDigest`
  `29fcccf9…12b63d2`. `--compare` **PASS** on all 10 contract fields.

Reproduce:

```bash
node scripts/local/appjs-architecture-audit.mjs --out /tmp/before.json
# ... edit ...
node scripts/local/appjs-architecture-audit.mjs --out /tmp/after.json           # app.js-local (793)
node scripts/local/appjs-architecture-audit.mjs --out /tmp/after-effective.json \
  --compare /tmp/before.json \
  --expand-route-module apps/local-runtime/src/v7RoutingTeamRoutes.js              # PASS
```

`--expand-route-module` is additive and off by default: it tokenizes the
named module, re-inserts its literal `app.<method>('path')` calls at the
exported registrar's app.js call line, then rewrites only the route fields
of `contractSnapshot`. It records the app-local values under
`extractedRouteExpansion.appDirectContract`. Default output is unchanged.

## Tests

Run on the final tree (temp SQLite/dataDir only; `node --test`):

- New `v7-routing-team-extraction.test.js`: **5/5 pass** — exact 55-route
  manifest/order; single call + autoTeam order; effective 848-route digests;
  real createApp status/validation/409/404/explain HTTP; auth-configured
  signed-out 401 for routing/team/explain.
- Routing/team/explain/updates/autoteam/UI suites + new test: **47 pass,
  1 opt-in live-E2E skip**. (`v7-routing-team-wiring`, `v7-routing-explain`,
  `v7-routing-updates-plan`, `v10-b3-autoteam-explain`,
  `v10-w740-review-fixes`, `v7-routing-ui`, `v7-routing-ui-live-e2e`.)
- `v64-auth-route-gate`, `v64-security-matrix`, `app.test`, and the four
  `v7-p002-*` extraction/characterization files: **64/64 pass**.
- Default `node --test` discovery (whole repo): **6,634 tests, 6,489 pass,
  115 skipped, 30 fail**.
  - **29 failures are expected app.js line/sha/evidence pins** in 26
    `apps/local-runtime/test` files (the 16,498 → 16,410 budget, old sha
    `7521aeda…` → new `fe0c86ea…`, and app.js fingerprint evidence JSONs).
    Left untouched for **w678** pin refresh. `v7-p002-*` extraction checks
    themselves pass (the 16,500 gates hold with larger margin).
  - 1 unrelated environment failure: `packages/shall-plugins/test/v65-plugin-icons.test.js`
    `icons: provenance` (installed `simple-icons` version does not match its
    manifest; no file in this change touches packages or icons).
- `node scripts/secret-scan.mjs`: **PASS** (2,918 tracked text files, 0
  findings); `git diff --check`: clean.

## Residual work

1. w678: refresh app.js line/sha/evidence pins to 16,410 lines /
   `fe0c86ea…` / 1,018,745 bytes (and the two new after-line constants in
   the extraction test if w678 changes the count again).
2. Lead: review + integrate; no route/authz drift was found. Rollback is a
   single `git revert` of this commit (new files are additive).
