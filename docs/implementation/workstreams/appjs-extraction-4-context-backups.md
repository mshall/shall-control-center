# APPJS-EXTRACTION-4 — v7 context + backups routes (w822)

**Status:** **BUILT / TESTED locally** — extraction complete, no push/PR/fetch.
**Commit:** see `git log -1` on the branch (single local extraction commit; docs amended into it).
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/extract-context-backups-routes`
**Base HEAD:** `32c6857b7e3b342b106419e45817f7c93143dcb2`
**Scope:** `apps/local-runtime/src/app.js` (composition wiring only), NEW
`apps/local-runtime/src/v7ContextRoutes.js`, NEW
`apps/local-runtime/src/v7BackupRoutes.js`, NEW
`apps/local-runtime/test/w822-context-backup-extraction.test.js`, additive
repeatable `--expand-route-module` support in
`scripts/local/appjs-architecture-audit.mjs`. No pins/R01 edits, no
schema/migration, no other route family, no network/spend/credentials.

## What moved

Two cohesive blocks were moved **verbatim** (handler text byte-identical;
old-route-body SHA-256 `fe80f32e…` context / `11baed7a…` backups):

| Block | Original lines (32c6857b) | Routes | Methods |
|---|---:|---:|---|
| `/api/v1/v7/context/*` → `v7ContextRoutes.js` | 8505–8593 | **23** | get 7, post 15, delete 1 |
| `/api/v1/v7/backups/*` → `v7BackupRoutes.js` | 8920–9016 | **16** | get 7, post 9 |

`v7CbError` stays in `app.js` (one shared definition) and is passed to both
registrars. No other helper moved. The backups registrar receives
`{ v7ContextBackup, v7JsonBody, v7BadBody, v7CbError, v7BoundaryFacadeOn,
v7SinkGate, v7SinkBlocked, v7SinkBodySha256 }`; the context registrar receives
`{ v7ContextBackup, v7JsonBody, v7BadBody, v7CbError }`.

`v7LastHostFactsSnapshot` is **not** referenced by either current route block
(only by `v7HardwarePayload` at app.js:8486 after extraction, which stays in app.js), and no
other moved dependency is a mutable `let`: `v7BoundaryFacadeOn` is a `const`
boolean. Direct object/function values therefore preserve the old closure
semantics; no getter was needed. `app.js` still has 19 top-level `let`s.

`app.js` adds two imports plus these calls at the exact original sequence
points (surrounding direct routes unchanged):

```js
registerV7ContextRoutes(app, { v7ContextBackup, v7JsonBody, v7BadBody, v7CbError });
registerV7BackupRoutes(app, {
  v7ContextBackup, v7JsonBody, v7BadBody, v7CbError,
  v7BoundaryFacadeOn, v7SinkGate, v7SinkBlocked, v7SinkBodySha256,
});
```

Context: previous direct route `POST /api/v1/v7/hardware/evaluate`, next
`GET /api/v1/v7/egress/status` (then the untouched context-quality / power /
readiness / project health+graph registrar calls). Backups: previous
`POST /api/v1/v7/stop-control/resume`, next `POST /api/v1/v7/hardware/profile`.
No `/api/v1/v7/context` or `/api/v1/v7/backups` literal remains in app.js.

## Files and stats

| File | Change | Lines | Bytes | SHA-256 |
|---|---|---:|---:|---|
| `apps/local-runtime/src/app.js` before | — | 16,332 | 1,000,346 | `9553e940…c227d07c` |
| `apps/local-runtime/src/app.js` after | −184 lines | **16,148** | **988,685** | **`c7e429d428d7e9df8401cb37db9fd3eb347e6d91a068cf64cee9b6c0dc4223df`** |
| `apps/local-runtime/src/v7ContextRoutes.js` new | 1 export; 23 routes | **106** | 6,113 | `22f4c42a3369bc5c3282964ee13409f9ff480eb8efbe131b31a9e7019b65f500` |
| `apps/local-runtime/src/v7BackupRoutes.js` new | 1 export; 16 routes | **119** | 8,081 | `600c0a628e87a9cbb4f7223fb13b4a87cc979203865d0ddc46a560ff4ee07b2c` |
| `apps/local-runtime/test/w822-context-backup-extraction.test.js` new | 6 tests | 783 | 41,913 | `f1e5d64607ae465d8c6b5388297112fb99a84bba217bb0185c08830f1d0b9f63` |
| `scripts/local/appjs-architecture-audit.mjs` | repeatable flag + fallback | 1,556 | 79,044 | `28402839344a626e9cb0638302013d1ade90fdcb49cba60066bfab93993b2aa0` |

`createApp` 15,608→15,422 lines; direct static-path registrations
733→694; domains 104→102; registrar calls 30→32; route coverage
6,938→6,752 lines. Exports 6→6, options 113→113, return keys 92→92.

## Audit contract (before → after)

Fresh baseline was generated from clean `32c6857b` before any edit:
`node scripts/local/appjs-architecture-audit.mjs --out /tmp/w822/appjs-before.json`.
A plain baseline is app.js-local (733 routes), so an effective baseline was
generated with the existing three extracted modules expanded
(`v7RoutingTeamRoutes.js`, `gameStudioRoutes.js`, `previewRoutes.js`):
**850 routes**, byMethod `{get:369,post:438,patch:25,delete:13,put:5}`,
108 domains, table digest `085e39db8b51f6babffa314fa9ddf39d084730d2813e1b3a07cafb0f1d1d6d68`,
order digest `278bad798014904937c9e02510a614220441045045c445624eaaa74f62688234`.

After extraction, app.js-local: **694 routes**, byMethod
`{get:313,post:349,patch:21,delete:10,put:1}`, 102 domains; local table
digest `375d613eba544175dd39ab7f4faad22a7a13838a6966607775d724512f9badb2`.

After extraction, **effective** (all five modules expanded at their app.js
call lines): **850 routes**, same byMethod, 108 domains, same table and order
digests. `--compare` against the effective baseline **PASS** on all 10
contract fields (exports, 113 options, 92 return keys, route count, byMethod,
domains, table digest, order digest). Import graph 325→327 nodes, 447→449
internal edges, cycles 1→1 (existing shall-knowledge), package cycles 0→0,
unresolved 1→1; neither new module imports app.js or hono (both have zero imports).

Reproduce (run from repo root; `--expand-route-module` is repeatable, order
independent, and backwards compatible for one flag):

```bash
node scripts/local/appjs-architecture-audit.mjs --out /tmp/w822/after.json \
  --compare /tmp/w822/appjs-before-effective.json \
  --expand-route-module apps/local-runtime/src/v7RoutingTeamRoutes.js \
  --expand-route-module apps/local-runtime/src/gameStudioRoutes.js \
  --expand-route-module apps/local-runtime/src/v7ContextRoutes.js \
  --expand-route-module apps/local-runtime/src/v7BackupRoutes.js \
  --expand-route-module apps/local-runtime/src/previewRoutes.js
# contract check ...: PASS
```

The audit emits `extractedRouteExpansions` (all modules) and, for a single
flag only, the original singular `extractedRouteExpansion` field. Each
detail still carries `appDirectContract` (the app.js-local pre-expansion
contract). Repeated flags merge module routes by their app.js call lines;
two registrars on one line are rejected as ambiguous.

## Tests

Run from `apps/local-runtime` with a worktree-local `node_modules/@shall`
link set (dependencies unchanged; no install/network):

- **New `w822-context-backup-extraction.test.js`: 6/6 pass** — exact 23+16
  route manifests/order/method counts via a fake app; app.js call sites,
  neighbours, absence of moved handler text; effective 850-route parity with
  type/method/digest checks; direct boundary-gate blocked/legacy paths for
  backup `security` + `stage`; real `createApp` context happy/validation/404
  and backup status/create/verify/security/404 paths (temp SQLite/dataDir
  only, no stage/commit/discard/restore); auth-configured loopback-IdP test:
  signed-out 401, signed-in non-owner 403, owner admitted, no state changed
  by non-owner.
- Context/backups route files (22), `app.test.js`, `v64-auth-route-gate`,
  `v64-security-matrix`, four `v7-p002-*` extraction/characterization files
  + new test: **230 pass, 5 skipped, 0 fail** (9.7 s).
- `v7-p002` strict app.js `<16500` extraction gates pass (16,148 lines).
- `node --check` on app.js + both new modules + new test + audit script:
  OK. `git diff --check`: clean. `node scripts/secret-scan.mjs`: **PASS**
  (3,256 text files, 0 findings; includes the new untracked files).
- Full local-runtime discovery after commit (complete worktree
  `node_modules`): **4,160 tests, 4,014 pass, 33 fail, 113 skipped**, across
  29 test files. All 33 failures are stale app.js pins/manifests that expect
  `16332`, `9553e940…` or 733 direct routes; all 29 files are in the
  round-235 pin-refresh set (including the prior extraction tests `w815`,
  `w817`, `v7-routing-team-extraction`). None is a handler/HTTP behavior
  failure. w678 owns this refresh — no pin or evidence file was edited here.
  (An initial run without external `node_modules` in this worktree also
  failed W518's temp-tree child on missing `hono`; it passes 9/9 after
  completing the worktree dependency link set.)

## Residual work

1. w678: refresh app.js line/sha/byte/route-baseline pins from
   `16332 → 16148`, `9553e940… → c7e429d4…`, `1000346 → 988685`; recompute
   the three prior extraction tests' route baselines for the now-five-module
   effective contract (850 routes, digests above). New test's
   `APP_LINES_AFTER` 16148 / module line constants are already at the new
   values and will need the same follow-up if w678 changes app.js again.
2. Lead: review + integrate; rollback is one `git revert` of this commit
   (new files are additive).
