# APPJS Architecture Audit — baseline `40b35a32` (2026-12-25)

- **Task:** `APPJS-ARCHITECTURE-AUDIT P0` · founder Round 230 critical-risk addendum
- **Timeline tree:** `tree-5b69afa374319480`
- **Worktree / branch / HEAD:** `.worktrees/worker-792-appjs-audit` · `swarm/appjs-architecture-audit` · `40b35a3237d4591bddf0a23b06adc6fad9394417`
- **Source under audit:** `apps/local-runtime/src/app.js` — **16,407 lines / 1,021,695 bytes** · SHA-256 `61d58149b5dcf24aa53bdec107389d2b4c9e023e1ec72ab0424bf923373458b1`
- **Machine evidence:** `reports/evidence/appjs-architecture-audit-2026-12-25.json` (schema `shall.appjs-architecture-audit.v1`)
- **Reproducer:** `node scripts/local/appjs-architecture-audit.mjs`
- **Scope:** READ-ONLY on `app.js` and all existing runtime files. New script, this document and the evidence JSON only; local git only; no network, spend, credentials, Keychain, pins/R01 edits, push/PR/merge, or full L4.

> **Bottom line:** `app.js` is still one closure doing three jobs — service construction, policy routing, and 848 route registrations. `createApp` is **95.6% of the file** (15,691 lines / 977,075 bytes) and owns **104 destructured options**, **551 direct-scope declarations**, **19 mutable `let` bindings** and an **82-key return contract**. The change history is a single-lane integration record: **260 app.js commits in the 30-day window, 96.9% by the `Shall` identity, 254/260 non-merge**, peaking at **92 commits in one day**. No textual merge-conflict marker exists for app.js in the 6 local merges (remerge-diff), so the serialization risk is structural — same file, same closure, same policy block — not a measured conflict count. Extract by domain through the already-used `register*Routes(app, deps)` pattern; do **not** start with pure-helper or namespace-only reshuffles.

---

## 0. Executive findings and recommended order

| # | Finding | Evidence at this HEAD |
|---|---|---|
| 1 | **One function is most of the module** | `createApp` lines **717–16407**, body **909–16407**: 15,691 lines, 977,075 bytes, 95.6% of both. 65 top-level declarations: 50 `const`, 15 `function`, 0 `class`; 6 exports. |
| 2 | **One closure holds the whole assembly** | Inside `createApp`: 551 direct-scope declarations (`const` 523 incl. 3 destructures, `let` 19, `function` 9), 104 options, 82-key return. 211 of the 551 declarations precede the first route (line 3819); 340 follow it. 56 `new *Service(` call sites (54 distinct), 16 `createV7*` factory calls, 260 `db.prepare(` occurrences. |
| 3 | **Route registration is a single shared edit surface** | **848** direct static-path registrations (GET 368, POST 437, PATCH 25, DELETE 13, PUT 5) in **107** domain namespaces, all on the one `new Hono()` at line 1123. Plus **4** interpolated-template registrations (loop-generated) and **5** variable-path loop registrations. **24** registrar call sites delegate other routes to separate modules. Route call spans cover **7,088 lines = 43.2%** of app.js. No duplicate METHOD+path pair. |
| 4 | **Policy is layered and spread** | `authGateAuthorizeRequest` = **lines 2217–3633, 1,417 lines = 9.0% of createApp**, containing **100** `authzRequire`, **69** `authGateDeny`, **16** `authIsInstanceOwner`, **97** `path ===`, **11** `path.startsWith`, **98** distinct API path literals across **42** prefixes. Elsewhere **121/848** route spans mention at least one of 9 policy helper identifiers; **88** mention `v7BoundaryFacadeOn`, **68** `v7SinkGate`, **90** `v7Boundary`. |
| 5 | **Coupling is local and acyclic except one package module** | Static graph: **307 nodes, 421 unique internal module edges** (426 static resolution outcomes incl. duplicates), **1 module cycle** (`packages/shall-knowledge/src/index.js` ↔ `governance.js`), **0 package-level cycles**, runtime subgraph 125 nodes / 142 edges / 0 cycles. `app.js` out-degree **122** (76 local-runtime src + 46 package src file targets) and is imported in scope only by its two entry points `index.js` and `server.js`. |
| 6 | **Change frequency = serialization, not merge conflicts** | Window ending at HEAD committer time `2026-12-25T19:04:23Z`: **30d = 90d = all history** (first app.js commit 2026-11-26T07:38:42+04:00). 260 commits: 254 non-merge, 6 merges, +20,420/−4,013, 5 author identities, top `Shall` **96.9%**; 7 active days, peak **92/day on 2026-12-21**. Last 7 days: 226 commits (98.7% Shall). **6/6 merge commits remerge cleanly for app.js → 0 conflict markers**; 2 commit messages mention "conflict" only as semantic/feature terms. |
| 7 | **Tests boot the whole composition, or read its source** | **557** local-runtime `*.test.js` files: **316 (56.7%) reference `createApp`** with **531 call sites**, **243 (43.6%) import app.js**, **56** contain a direct `readFileSync(...app.js...)` read (60 on a broader pattern). 330/557 (59.2%) touch app.js in some way. `node --test` gives per-file process isolation, so the coupling is assembly/source-pin coupling, not shared in-process singletons. |

**Top five extraction picks (detail in §6):**

| Priority | Extraction | Routes | Structural evidence | Outer-name fan-in (estimate) |
|---:|---|---:|---|---:|
| **1** | `v7/routing` + `v7/team` → **`v7RoutingTeamRoutes.js`** | **55** | block 9903–9997; routes 9932–9997; 38-line covered block at 9954–9997; `v7RtError/Get/Post` at 9918–9931 | **6** |
| **2** | `game-studio` → **`gameStudioRoutes.js`** | **39** | lines 13381–13450; 66 covered lines in a 70-line block; largest single namespace | **18** |
| **3** | `previews` (+ `previewRouteOwnerOnly` middleware) → **`previewRoutes.js`** | **23** | lines 16012–16051; middleware 16000–16009; `app.use` 16010–16011; 40 covered lines | **10** |
| **4** | `v7/context` + `v7/backups` → **`v7ContextBackupRoutes.js`** | **39** | context 8423–8511 (23 routes, 89 covered lines) + backups 8838–8934 (16 routes, 97 covered lines); existing `v7ContextBackup` runtime | **9 + 14** |
| **5** | `authGateAuthorizeRequest` → **`createRequestAuthGate(deps).authorizeRequest(c, ctx)`** | policy for all data routes | 1,417 lines, 98 API path literals, 42 prefixes, 25 outer identifiers | **25** |

**Next safe extraction after w787 merges:** do pick **#1** first. It replaces 55 route registrations and the three `v7Rt*` helpers with one `registerV7RoutingTeamRoutes(app, { v7RoutingTeam, v7JsonBody, v7BadBody })` call at the same sequence point, then re-run the contract check. It has the highest route count per required dependency (55 routes / ~5 injected values) and the least policy-predicate code to re-home. `authGate` is the largest single prize but goes **last** because it is the authorization contract of every data route.

---

## 1. Method, exact windows and definitions

Everything below is computed by `scripts/local/appjs-architecture-audit.mjs` from the worktree at `40b35a32` and printed into the JSON evidence. The script uses Node built-ins only: a small lexical tokenizer (strings, template literals including nested `${}`, comments, regex literals, bracket depth) and local `git` subprocesses. It is **not** a full AST parser.

- **Anchor/time windows:** each window ends at the HEAD committer time (`--until`, `2026-12-25T19:04:23Z`) and starts `N*24h` earlier (`--since`). Commit counts come from `git log --format=%cI`; line churn from `git log --numstat`. Merge commits have no numstat by default and are counted separately, **not** in line churn.
- **Window arithmetic:** the first commit touching app.js is `2026-11-26T07:38:42+04:00`; therefore `days30` and `days90` are the whole app.js history (260 commits) and equal. `days7` and `days14` are also equal (226 commits) because of the concentrated Dec-21…25 burst.
- **"Static-path route registration":** a lexical `app.<get|post|put|patch|delete|all|options|head>(...)` call in `app.js` whose first argument is a string literal or template literal. 844 are constant strings; 4 are template literals with a loop variable (`${action}` at lines 10467, 11470, 11741, 15392) and are included as static-path call sites. 5 further `app.get(variable,…)` calls (asset loops at 16258/16261/16264/16278/16280) are reported separately and **not** in the 848. No `app.route(...)` mounts exist; 3 `app.use` calls exist (3684 `*`, 16010–16011 `/api/v1/previews` + wildcard).
- **"Route coverage":** line union from each route-call token to its matching `)`; 7,088 lines = 43.2% of 16,407. It includes comments/blank lines and may overlap helper declarations inside handlers; it is not an exclusive ownership partition.
- **"Direct-scope declaration":** token at curly depth 1 inside `createApp`'s body (`const/let/var/function/class` at paren/bracket depth 0). Declarations inside nested handlers are excluded. The returned declaration list also includes 3 destructuring statements (6625, 6676, 8959).
- **"Policy mention":** identifier substring in the raw route-call span. It measures lexical spread, **not** proof that a gate runs or is bypassed.
- **"Outer-name fan-in estimate":** count of distinct identifiers inside a candidate block that match a top-level declaration, createApp direct declaration, import binding or createApp option, after subtracting identifiers declared inside the block. It is a lexical heuristic (parameters/shadowing are not type-resolved); use it to rank extraction difficulty, not as an exact DI list.
- **"Author identity":** git `%aN` as recorded. `Shall` (252/260) is an integration identity, not evidence of one human; it is evidence that almost all app.js commits land through one git identity.
- **"Conflict":** for each merge commit in the app.js ancestry: `git show --remerge-diff --format= <sha> -- apps/local-runtime/src/app.js`; count conflict-marker lines. A merge whose result differs from both parents is **not** counted as a conflict. This is local-ancestry evidence only; it cannot see squashed/hosted conflict resolutions.
- **Static graph scope:** `apps/local-runtime/src/**/*.(js|mjs)` + `packages/*/src/**/*.(js|mjs)` = 307 nodes; static imports + re-exports resolved through package `exports`/`main`/extension fallbacks; Node builtins and npm packages are leaves. 1 unresolved: `v3-client.js` imports the browser-served `/v3/render/index.js` (expected, browser path).
- **Test scan:** `apps/local-runtime/test/*.test.js` text scan; package test script is `node --test test/*.test.js`. Direct readFileSync metric regex is `readFileSync\\([^)]*app\\.js`; the broader variant allows 120 chars between `readFileSync(` and `app.js`.
- **No test run was performed for this audit** (read-only, no `node_modules` in the worktree, no full L4). All numbers here are static measurements at `40b35a32`. `app.js` was not modified; SHA-256 above is both pre- and post-script.

Reproduce:

```bash
node scripts/local/appjs-architecture-audit.mjs
# writes reports/evidence/appjs-architecture-audit-2026-12-25.json and prints the summary
node scripts/local/appjs-architecture-audit.mjs --help
```

---

## 2. Structure at this HEAD

### 2.1 File phases (line coverage)

| Phase | Lines | Lines | Share | Contents / anchor |
|---|---:|---:|---:|---|
| `module_imports` | 1–245 | 245 | 1.5% | 136 static imports: 135 distinct sources, 376 bindings, 3 dynamic-import sites (`5315`, `5509`, `5569`). Imports start line 4. |
| `module_constants_and_helpers` | 246–716 | 471 | 2.9% | 64 of the 65 top-level declarations (50 `const` + 14 `function`; `createApp` is the 15th at 717); asset/route maps, keychain-channel resolution, diagnostics probes, Google-OIDC helpers. 6 exports. |
| `createApp_signature` | 717–908 | 192 | 1.2% | `export function createApp({…} = {})`; **104** destructured options. |
| `createApp_pre_route_wiring` | 909–3818 | 2,910 | 17.7% | authority/readiness capture, DB open (`950`) + migrate (`951`), service construction, auth helpers, the **1,417-line auth gate** (`2217–3633`), host fence `app.use('*')` (`3684`–`3807`), help/registrar wiring. |
| `createApp_route_block` | 3819–16299 | 12,481 | 76.1% | 848 direct route registrations and the handler closures/helper consts interleaved with them; 7,088 coverage lines (43.2% of file). |
| `createApp_startup_and_return` | 16300–16407 | 108 | 0.7% | asset-route loops (16258–16283), SW route, scheduler tick 16351 / watchdog 16367, release route 16372, 82-key `return {` 16377, closing brace 16407. |

Key anchors (all from evidence `structure.anchors`): `createApp` 717; body open 909; `const db = openStore(databasePath)` 950; `migrate(db)` 951; `const app = new Hono()` 1123; `authGateAuthorizeRequest` 2217–3633; first `app.use` 3684; first direct route 3819; last direct route end 16299; `if (autoStartScheduler)` 16302; `scheduler.start()` 16303; `proactiveScheduler.start()` 16304; `scheduleTickTimer` 16351; `v7WatchdogTimer` 16367; `registerReleaseRoute` 16372; final `return {` 16377.

### 2.2 Imports and exported surface

| Import category | Distinct sources |
|---|---:|
| runtime-local relative (`./foo.js`) | 76 |
| `@shall/*` package specifiers | 28 |
| package source relative paths (`../../../packages/...`) | 18 |
| Node builtins (`node:*`) | 7 |
| external npm (`hono`, `hono/cookie`, `qrcode`) | 3 |
| other repo relative (`scripts/...`) | 3 |
| **Total** | **135 distinct sources / 136 statements / 376 bindings** |

- **6 exports:** `KEYCHAIN_CHANNEL_PROFILES`, `resolveKeychainChannel`, `VANTHOR_IDENTITY`, `VANTHOR_ASSET_ROUTES`, `VANTHOR_COMPAT_ALIASES`, `createApp`.
- Top-level declarations: **65** = 50 `const` + 15 `function` (no `class`); `createApp` is one of the 15 functions.
- 3 dynamic imports with literal specifiers: `node:child_process` (5315), `@shall/shall-cloud` (5509, 5569).

### 2.3 `createApp` composition

- Signature lines 717–908: **104** options (in `contractSnapshot.createAppOptionNames`), from `dbPath` at the top to `v7ReleaseEvidenceGateMode` at the end.
- Body lines 909–16407: 15,691 lines, **977,075 bytes** = **95.6%** of file bytes; 551 direct-scope declarations (523 `const` including 3 destructures, 19 `let`, 9 `function`); **211** declarations before the first route, **340** after it.
- **82-key return contract** at line 16377 (`structure.createApp.returnKeys`, also in `contractSnapshot`).
- Representative largest direct blocks (full top-25 in JSON):

| Lines | Kind | Name | Range |
|---:|---|---|---|
| 1,417 | const (arrow) | `authGateAuthorizeRequest` | 2217–3633 |
| 528 | function | `runPromptRun` | 6009–6536 |
| 186 | const | `v7ReadinessCollect` | 7542–7727 |
| 130 | function | `collectRuntimeDiagnosticsSnapshot` | 14318–14447 |
| 83 | const | `materializeNightShiftPrompt` | 7011–7093 |
| 79 | const | `createOutboxPromptExecutor` | 14634–14712 |
| 77 | const | `v7ReadinessFlags` | 7464–7540 |
| 62 | const | `pluginConnectionHydrateFromStore` | 12557–12618 |
| 54 | const | `materializeScheduledPrompt` | 6732–6785 |
| 49 | const | `V7_REMOTE_ERROR_STATUS` | 9099–9147 |

- **Mutable closure state:** 19 `let` bindings (all listed in `structure.sharedState.lets`): `v7Boundary` (942), `v7Runtime` (1127), `v7Spending` (1128), `v7UnifiedSpendingOn` (1129), `v7WatchdogTimer` (1130), `authClientIdValid` (1165), `goalPromptWorker` (6621), `v7Lifecycle` (6629), `v7Integration` (6631), `v7LastHostFactsSnapshot` (6827), `v7RemoteMobile` (7145), `cockpitProc` (10872), `pluginAdapterListCache` (11836), `pluginConnectionMetadataStore` (12158), `pluginConnectionEnvFlows` (12192), `pluginConnectionTestVerifier` (12242), `pluginConnectionPersisting` (12524), `pluginConnectionVaultReconcilePromise` (12619), `scheduleTickTimer` (16301). Every route handler closes over all of them; assignment ordering is part of boot correctness (e.g. `v7Runtime` is null until after scheduler construction).
- **Service construction inside the closure:** 56 `new …Service(` call sites / 54 distinct service classes, 16 distinct `createV7*` factories, plus 260 `db.prepare(` and 2 `db.exec(` occurrences. Services and raw SQL live side by side in handlers. In addition to the 19 `let`s there are many shared `const` caches/objects, e.g. `pluginConnectionAttempts`, `activePermissionAborts`, `outboxAccountSlots`.

### 2.4 Routes by method, namespace, shape

| Method | Count |
|---|---:|
| GET | 368 |
| POST | 437 |
| PATCH | 25 |
| DELETE | 13 |
| PUT | 5 |
| **Total** | **848** |

- **Surfaces:** `/api/v1/v7/*` 213 (25.1%); other `/api/*` 610; non-API UI/asset routes 25.
- **107 distinct domain namespaces.** Top 15 by route count (full 107-row table in `structure.routes.domainRows`):

| Domain | Routes | Covered lines | First–last line |
|---|---:|---:|---:|
| `game-studio` | 39 | 66 | 13381–13450 |
| `v7/team` | 38 | 38 | 9954–9997 |
| `remote-control` | 24 | 517 | 9167–9738 |
| `previews` | 23 | 40 | 16012–16051 |
| `v7/context` | 23 | 89 | 8423–8511 |
| `v7/lifecycle` | 21 | 53 | 10043–10144 |
| `plugins` | 20 | 433 | 11828–13206 |
| `compute` | 17 | 33 | 16055–16095 |
| `missions` | 17 | 154 | 13559–13728 |
| `product-intelligence` | 17 | 80 | 15862–15944 |
| `schedules` | 17 | 71 | 11596–11686 |
| `v7/qualification` | 17 | 183 | 7816–8012 |
| `v7/routing` | 17 | 20 | 9932–9951 |
| `flow` | 16 | 159 | 10298–11036 |
| `v7/backups` | 16 | 97 | 8838–8934 |

- **Additional registrations:** 4 template expressions (loop `${action}` at 10467, 11470, 11741, 15392); 5 variable-path `app.get` calls (asset loops, 16258–16280); **24 registrar call sites into separate modules**: `registerHelpRoutes`, `registerApprovalRoutes`, `registerV7RestoreRoutes`, `registerV7WorkspaceTreeRoutes`, `registerRichResponseRoutes`, `registerV7AccountSecurityRoutes`, `registerV7RecoveryDiagnosticsRoute`, `registerV7QualificationEvidenceRoute`, `registerV7ReliabilityDiagnosticsRoute`, `registerV7GovernanceDiagnosticsRoute`, `registerV7ContextGovernanceDiagnosticsRoute`, `registerV7ContextQualityRoute`, `registerV7PowerRecoveryRoute`, `registerV7OwnerReadinessDiagnosticsRoute`, `registerV7ProjectHealthRoute`, `registerV7ProjectGraphRoute`, `registerMissionControlRoutes`, `registerAutoTeamExplainRoute`, `registerPromptQueueRoutes`, `registerGoalRoutes`, `registerGoalEvidenceGateRoutes`, `registerMarketplaceRoutes`, `registerV7PluginHealthRoute`, `registerReleaseRoute` (lines in `structure.routes.registrarCalls`). This is the existing extraction pattern in this repo.
- **Route shape:** 245 one-line registrations, 222 of 2–5 lines, 320 of 6–20, 49 of 21–50, 10 of 51–100, 2 >100. Longest inline handlers: 175 lines `POST /api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/execute` (9456–9630); 105 `GET /api/v1/auth/google/callback` (3960–4064); 92 `POST /api/v1/auth/google/start` (3867–3958); 83 `POST /api/v1/execute/:workItemId` (10554–10636); 79 `POST /api/v1/emergency/stops` (4622–4700). Namespace prefixes alone are cheap; the handler bodies and shared closure are the real coupling.
- **Shared identifiers across domains** (outer names appearing inside route spans of >1 domain; token heuristic): `app` 107, `db` 55, `productError` 35, `route` 22 (also an import name plus local loop shadowing — treat cautiously), `v7BoundaryFacadeOn` 22, `bootstrap` 21, `v7SinkBlocked` 21, `v7SinkGate` 20, `v7SinkBodySha256` 17, `ownerIdForRequest` 14, `v7BadBody` 13, `v7JsonBody` 12, `explicitProject` 11, `scopedProject` 10, `join` 8, `authzAccessibleIds` 7. Full list in `structure.routes.crossDomainSharedIdentifiers`.

### 2.5 Policy enforcement spread

- `authGateAuthorizeRequest` (const arrow, lines **2217–3633**, 1,417 lines, 9.0% of createApp): 100 `authzRequire`, 69 `authGateDeny`, 16 `authIsInstanceOwner`, 97 `path ===`, 11 `path.startsWith`, 140 `return null`, 98 distinct API path literals, 42 distinct path prefixes.
- File-wide identifier occurrences vs inside the gate vs route spans mentioning it:

| Identifier | File identifiers | Inside gate | Route spans mentioning |
|---|---:|---:|---:|
| `authGateDeny` | 124 | 69 | 15 |
| `authzRequire` | 105 | 100 | 1 |
| `authIsInstanceOwner` | 55 | 16 | 7 |
| `v7PolActor` | 13 | 0 | 12 |
| `v7PolDenyOwner` | 13 | 0 | 12 |
| `v7SinkGate` | 73 | 0 | 68 |
| `v7BoundaryFacadeOn` | 98 | 0 | 88 |
| `v7Policy` | 23 | 0 | 11 |
| `v7Boundary` | 18 | 0 | 90 |

- **121/848 route spans** mention at least one of those 9 identifiers; 727 do not. This is spread inside the same closure: the central gate does path→authz for sessions, while routes add their own `v7SinkGate`/`v7Policy*`/owner gates and owner-only middleware. Both kinds have to be preserved exactly.
- **`app.use` inventory:** `*` host/origin/API-token/session fence at 3684–3807 (124 lines); `previewRouteOwnerOnly` at `/api/v1/previews` and `/api/v1/previews/*` (16010–16011), defined 16000–16009, returning `403 authz/previews-owner-only` when auth is configured and the session is not the instance owner.
- **Owner/session/auth gate edges:** gate path checks include 98 API literal paths; the gate falls back to `authIsInstanceOwner(ctx)` → `authGateDeny(403,'authz/route-not-wired')` for any non-wired route. Any extraction must keep this ordering and error body.

### 2.6 Lifecycle, timers, and the specific hotspot names

- **Only two `setInterval` loops in app.js**, both inside `if (autoStartScheduler)` at 16302: `scheduleTickTimer` at **16351** (`schedules.tick`, optional `scheduleExecutor.tick` / `nightShiftExecutor.tick` / qualification tick) and `v7WatchdogTimer` at **16367** (`v7Runtime.observeActivePromptRuns`, optional hardware unload). Both are `.unref?.()`-ed; `unrefSites` = 3 (also 7357 tick retry).
- **Other startup side effects:** `modelRelease.start()` at 6580 (guarded, earlier in the closure); `scheduler.start()` 16303; `proactiveScheduler.start()` 16304; `max` six `setTimeout` sites (7353, 10892, 11007, 11018, 11186, 11879) for retries/probes/kill timers; `registerReleaseRoute` 16372; `return {…}` 16377.
- **Compute/heartbeat:** there is **no** periodic compute heartbeat interval in app.js. The only compute heartbeat code is two request handlers: `POST /api/v1/compute/nodes/:id/heartbeat` (16059) and `POST /api/v1/compute/leases/:id/heartbeat` (16064), using `denyWorker` and `computeNetwork`. The whole compute namespace is 17 routes spanning 16055–16095 (33 covered lines; 11 outer identifiers incl. `v7SinkGate`/`v7BoundaryFacadeOn`), so it is a route-thin candidate, not a timer bottleneck.
- **Startup orchestration:** the tail block 16300–16407 is 108 lines but has ~102 outer-name matches (it returns 82 keys and references most services); it is real orchestration but a broad-fan-in extraction. Defer until domain modules exist; then make it `startRuntimeLoops(ctx)` returning `{ scheduleTickTimer, v7WatchdogTimer, stop() }` and pass explicit context, not a closure grab-bag.
- **Release/goal policy binding is already mostly extracted:** `goalRoutes.js`, `goalUseCases.js`, `goalPromptWorker.js` exist; what remains in app.js is thin binding: `goalActorFor` (6615), `goalPromptWorker` (6621), `createGoalPromptWorker` (6696), `goalUseCases = createGoalUseCases` (11546), `registerGoalRoutes`/`registerGoalEvidenceGateRoutes` (11556–11559), and the release option `v7ReleaseEvidenceGateMode` (908) passed at `registerReleaseRoute` (16372–16375). Leave these in the composition root; do not carve another micro-boundary.
- **`runPromptRun`** (6,009–6,536, 528 lines) is the second-largest block and a genuine prompt-execution hub; ~52 outer identifiers make it a later-stage candidate (after route extractions), not a starter.

---

## 3. Domain coupling, dependency direction, test isolation

### 3.1 Domain coupling in the one closure

- **All 107 domains share** the single Hono `app` (`app` appears in every domain's route spans), the single `createApp` scope, `bootstrap.owner`, and imports. `db` appears in route spans of **55** domains; `productError` in **35**; `bootstrap` in 21; `ownerIdForRequest` in 14; `explicitProject`/`scopedProject` in 11/10; `authzAccessibleIds` in 7.
- **Policy gate cross-cuts domains**: `v7BoundaryFacadeOn` appears in 88 route spans across 22 domains; `v7SinkBlocked` 21 domains; `v7SinkGate` 20 domains; `v7SinkBodySha256` 17. This is shared policy behaviour, not namespace boilerplate.
- **Mutable state connecting domains:** the 19 `let`s above are read/written by route handlers throughout (e.g. `v7Runtime` 48 identifier occurrences, `v7Spending` 36, `v7RemoteMobile` 22, `v7UnifiedSpendingOn` 20, `v7Lifecycle` 20, `v7Boundary` 18). Boot order matters: `v7Runtime`/`v7Spending` start `null` (1127–1128) and are assigned only after the scheduler is created; `goalPromptWorker` is assigned at 6696 after its factory; `v7Lifecycle`/`v7Integration` have deferred assignments. Any split that moves consumers must preserve lazy lookup or pass getter functions, or initialization will break.
- **Cohabiting domains / blocks to treat as one cohesion unit or separate sequentially:**
  - `v7/routing` + `v7/team` share `v7RoutingTeam`, the `v7RtError/Get/Post` helpers and route order; 55 routes in ~97 lines. Best single unit.
  - `v7/context` + `v7/backups` share `v7ContextBackup` (and `v7BadBody/v7JsonBody`, `v7CbError`, host facts cache); 39 routes in two blocks, 9+14 outer identifiers. Extract context first, backups second, or one registrar with a split namespace.
  - `previews` owns `previewRouteOwnerOnly` and two `app.use` lines next to 23 routes; keep the middleware and routes in the same extraction so defence-in-depth cannot be lost.
  - `game-studio` uses `authzAccessibleIds`, `authIsInstanceOwner`, `ownerIdForRequest`, `bootstrap`, `db`, `gameStudio`, `gameBuilds`, `gameCreativeProvidersForRequest`, `permissions`, `v7Sink*`; 18 outer identifiers → a wider dependency facade but one obvious service family.
  - `compute` owns `denyWorker` + `ownerLease` + 17 routes in 46 lines; route-thin, 11 outer identifiers (needs `v7SinkGate` handling). Good candidate after the five picks.
- **Existing extraction precedent:** 24 registrar calls already mount `goal*`, `marketplace`, `promptQueue`, `missionControl`, `help`, diagnostics, release, etc. via `registerX(app, deps)`; e.g. `goalRoutes.js` is 143 lines with `deps` object `{useCases, actorFor, errorResponse, accessibleGoalIds}`. Use that exact pattern instead of inventing a framework.

### 3.2 Static import graph (307 nodes)

- **421 unique internal module→module edges**; 426 static resolution outcomes internal (duplicates/self collapsed: 0 self edges); 323 Node-builtin outcomes, 4 external npm outcomes, 4 other-repo (`scripts/...`) outcomes, 1 unresolved browser path (above).
- **1 module cycle** (2 nodes): `packages/shall-knowledge/src/index.js` ↔ `packages/shall-knowledge/src/governance.js` (`index.js:6 export * from './governance.js'`; `governance.js:16 import { KnowledgeService, … } from './index.js'`). **0 package-level cycles** after aggregating modules to package nodes; 29 package→package directed edges.
- **Runtime subgraph:** 125 nodes, 142 edges, **0 cycles** — the runtime module graph is clean; the only cycle is pre-existing inside `shall-knowledge`, not introduced by app.js.
- **`app.js`:** out-degree **122** internal (76 local-runtime `src` files, 46 package `src` files) via 135 distinct import sources; in-degree **2** — `apps/local-runtime/src/index.js` and `apps/local-runtime/src/server.js` only. No runtime module imports app.js beyond those entry points. `reachableFromApp` = 255/307 nodes; `canReachApp` = 2.
- **Top in-degree (shared leaf) modules:** `workspaceLifecycle.js` 7, `encryptedBackup.js` 7, `principalAuthorization.js` 6, `plugins/catalog.js` 6, `adapter-contract.js` 5, `contextManager.js` 5, etc. (JSON `importGraph.topInDegree`). A new route module importing pure runtime helpers does not create a cycle; keep it importing only leaf helpers, never `app.js`.

### 3.3 Test isolation difficulty

- `apps/local-runtime/test` has **557** `*.test.js` files, 451,473 lines (split count), total 531 `createApp(` call sites in 316 files.
- **316 (56.7%)** reference `createApp`; **243 (43.6%)** import `../src/app.js`; **56** directly `readFileSync(...app.js...)` (60 with the broader 120-char pattern); **14** read app source without importing `createApp`; **227** files are untouched by this coupling. Union = **330/557 (59.2%)** touch app.js in some way.
- `apps/local-runtime/package.json` runs `node --test test/*.test.js`; Node's default isolates each test **file** in a child process. So there is no shared singleton across files — the difficulty is that **each test file must build the whole app** (service graph + sqlite + middleware) to test a domain, and 56 files pin app.js **source text** rather than behavior. A moved block can break unrelated "static marker" assertions and forces broad re-runs.
- Tests are evidence of coupling, not a functional baseline executed by this audit: no test suite was run here.

---

## 4. Change frequency and contention (local git, precise windows)

**Anchor:** HEAD committer time `2026-12-25T19:04:23Z`. **All-time** first app.js commit `2026-11-26T07:38:42+04:00`; last `2026-12-25T22:38:14+04:00`; 260 commits (`254` non-merge, `6` merge; 250 first-parent).

| Window | app.js commits | repo commits (share) | non-merge / merge | +lines / −lines | distinct authors | top author | active days (peak) |
|---|---:|---:|---:|---:|---:|---|---|
| last 7d | 226 | 2,280 (9.9%) | 220 / 6 | +19,211 / −3,973 | 4 | Shall 98.7% (223) | 5 (92 on 2026-12-21) |
| last 14d | 226 | 2,280 (9.9%) | 220 / 6 | +19,211 / −3,973 | 4 | Shall 98.7% (223) | 5 (same) |
| last 30d | 260 | 2,348 (11.1%) | 254 / 6 | +20,420 / −4,013 | 5 | Shall 96.9% (252) | 7 (92 on 2026-12-21) |
| last 90d | 260 | 2,348 (11.1%) | 254 / 6 | +20,420 / −4,013 | 5 | Shall 96.9% (252) | 7 (same) |

- **30d author breakdown (commits / + / −):** `Shall` 252 / +20,217 / −3,500; `shall-agent` 5 / +151 / −11; `w304-mission-extract` 1 / +42 / −498; `Mohamed S. El-Shall` 1 / +6 / 0; `w580-ws-tree-ui` 1 / +4 / −4. Only 4–5 git identities in total; the top identity is 96.9%. This is consistent with one integration lane owning the file, not with many equal committers.
- **Net = +16,407 lines**: the whole current file was added in this history (the first commit is inside the 30-day window). 7-day velocity: 226 app.js commits = 87% of all 260, all in 5 active days, peak 92 commits on 2026-12-21.
- **Co-change (30d)**: of commits whose name list includes app.js, the most frequent co-changed files are `CURRENT_CHECKPOINT.md` 97, `v3-client.js` 88, `app.test.js` 74, `TEST_EVIDENCE.md` 74, `README.md` 63, `packages/shall-backup/test/backup.test.js` 57, `packages/shall-store/test/store.test.js` 56, `packages/shall-knowledge/test/governance.test.js` 49, `ARCHITECTURE_DECISIONS.md` 46, `scripts/verify-backup-roundtrip.mjs` 39. An app.js edit fans out to tests, docs and the client; that is the serialization cost.
- **Conflict evidence (local ancestry only):** 6 merge commits touch app.js (`182646ca`, `4a70983d`, `374c4bed`, `91b8b6ac`, `a6f1f0a2`, `8718ab5d`); `git show --remerge-diff` for app.js is **empty for all 6** → **0 conflict-marker lines**; `mergesWithConflictMarkers=0`, `commitMessagesMentioningConflict=2` but both are feature-level conflict topics (Steer revision-conflict UI; shared-resource conflict audit), not merge conflicts. There is **no measured textual merge-conflict count for app.js** in the reachable local history. This does not measure hosted/squashed conflicts. The evidence for contention is the single-lane concentration above + the current wave.
- **Concurrency snapshot (moving target, git metadata only):** at initial checkout (2026-12-25 23:11 GST) 8 worktrees (lead + 7 workers w787…w793) pointed at `40b35a32`; at evidence generation (see `generatedAt` in the JSON) it was **4 worktrees / 4 branch refs** (`swarm/wire-ci-merge-gate`, `swarm/storage-inventory-management`, `swarm/appjs-architecture-audit`, `swarm/cloud-token-measurement`) as peers committed and advanced. Total local worktrees = 282. These snapshots only count refs at the same commit; they do not read or attribute another worker's file scope. Lead brief: **w787 owns app.js concurrently with this audit**.
- **Interpretation:** the file is a single-writer handoff point for the wave. Even with zero recorded merge conflict markers, every domain landing here queues behind the same file and the same integration lane (96.9% `Shall`). Reducing the number of direct-registration blocks and policy branches held in app.js increases the number of independent edit surfaces without changing public behavior.

---

## 5. Genuine bottlenecks vs harmless namespace boilerplate

| Area (lines) | Measured at HEAD | Genuine bottleneck? | Recommended handling |
|---|---|---|---|
| **Service wiring + shared closure** (909–2216 etc.) | 551 direct declarations; 19 `let`; 104 options; 82-key return; 56 service ctor sites; 260 `db.prepare`; `v7Runtime` starts `null` and is assigned after scheduler | **Yes — highest structural risk** | Make app.js the thin composition root; move domain route registrars and pure adapters out; leave boot order explicit. Do not attempt a big-bang split first. |
| **Route registration** | 848 direct registrations in 107 namespaces, all interleaved with handlers, 7,088 lines coverage; 24 registrars already exist | **Yes — route code + handler closure is the shared edit surface** | Extract domain route modules via `registerX(app, deps)`, one domain per change, in original registration order. Namespace prefix alone is not a boundary. |
| **Policy / auth middleware** | authGate 1,417 lines; 100 `authzRequire`; 69 `authGateDeny`; 98 API path literals; 97 `path ===`; 88 routes mention `v7BoundaryFacadeOn` | **Yes — policy regression risk + largest single block** | Extract last, behind a decision-matrix/contract test; `createRequestAuthGate(deps)` returns `{authorizeRequest}`; keep host/session middleware order unchanged. |
| **`runPromptRun`** (6009–6536, 528 lines) | 52 outer-name matches; second-largest block; prompt execution/policy/lifecycle coupling | Yes, but high fan-in | Defer; after route modules, extract a prompt-run module with explicit ports, not a closure cut. |
| **`v7ReadinessCollect`/`v7ReadinessFlags`** (7542–7727 / 7464–7540) | 186 + 77 lines; 23 + 14 outer names; depends on runtime/spending/auth/hardware | Real but intertwined | Defer; not a first-cut candidate. |
| **Startup / lifecycle orchestration** (16300–16407) | 108 lines; 2 `setInterval` (16351, 16367); `scheduler.start` 16303; 3 `.unref`; ~102 outer names; returns handles | **Genuine coordination**, but broad fan-in | Extract after domain modules: `startRuntimeLoops(ctx)` with explicit context + fake-timer tests; do not treat it as low-hanging fruit. |
| **Compute / heartbeat** (16055–16095) | 17 routes; 33 covered lines; heartbeat is two request handlers 16059/16064; **no compute setInterval** in app.js | **Not an interval bottleneck** | Treat as route-thin domain (candidate after top five); no timer extraction needed. |
| **Release/goal policy binding** | Goal: `goalActorFor` 6615, `goalPromptWorker` 6621, `createGoalPromptWorker` 6696, `goalUseCases` 11546, registrars 11556–11559. Release: option 908 → `registerReleaseRoute` 16372–16375 | **Already extracted; residual binding is small** | Leave in composition root. Don't create a new micro-module for it. |
| **Pure top-level helpers/constants** (246–716) | 471 lines: keychain resolver, diagnostics probes, OIDC helpers, asset maps, cookies constants; 14 functions/50 const (64 declarations); low closure coupling | **Not the serialization bottleneck** | Optional hygiene after the domain work; keep re-exports (tests import `resolveKeychainChannel` etc.). Not a substitute for route/policy extraction. |
| **Namespace-only regrouping** | 107 domains; 848 routes; no `app.route` mounts | **Harmless at best** | Don't do prefix-only reorganizations; only move handler bodies + their tests. |
| **Longest inline remote-control handler** (9456–9630, 175 lines) | 24 routes, 517 covered lines; 22 outer names (v7Remote*, v7Sink*) | Real but entangled with boundary gates | Separate later; do not start here. |

---

## 6. Prioritized extraction proposals

All proposals preserve the public surface: same `createApp(options)` signature (104 options), same 82-key return, same 6 exports, same routes in the same **order**, same status/body shapes, same `app.use` order. No microservice, no new HTTP framework, no rewrite of service internals. Use the existing registrar style (`registerX(app, deps)` in its own `apps/local-runtime/src/*Routes.js` module), never import `app.js` from a route module.

### Pick 1 — `v7RoutingTeamRoutes.js` (v7/routing + v7/team, 55 routes)

- **Why:** highest route count per dependency; 55 routes cover 38 + 17 of the 107 namespaces; the entire block sits at 9903–9997 (95 lines: comments + `v7RtError/Get/Post` 9918–9931 + routes 9932–9997), 55 routes in 66 route lines (9932–9997), 20 covered routing lines + 38 covered team lines. Only **6** outer identifiers: `app`, `registerAutoTeamExplainRoute`, `v7BadBody`, `v7JsonBody`, `v7RoutingTeam`, `v7RoutingTeamErrorStatus`; `v7RoutingTeamErrorStatus` can be imported directly from `v7RoutingTeamRuntime.js`. The inline `registerAutoTeamExplainRoute(app)` call at 9997 must stay at the same point.
- **Boundary / new module:** `apps/local-runtime/src/v7RoutingTeamRoutes.js` → `export function registerV7RoutingTeamRoutes(app, { v7RoutingTeam, v7JsonBody, v7BadBody, registerAutoTeamExplainRoute })`. Move the three helper consts with it; `v7RtError` uses `v7RoutingTeamErrorStatus` (import in the new module). The module imports `hono` only via its `app` argument (type-free) and never `./app.js`.
- **Call-site delta:** add 1 import + replace the 95-line block at the exact same sequence point with 1 `registerV7RoutingTeamRoutes(app, {...});` call; remove `v7RoutingTeamErrorStatus` from app.js's import only if no remaining use (today its only use is line 9920). app.js shrinks by ~85 lines; new module ≈ 100 lines.
- **Tests:** existing test files mentioning `v7/routing|v7/team` = 6 (grep). Before move: assert exact 55 METHOD+path set + order from evidence; after move compare `--compare` snapshot PASS and run those 6 files plus a characterization matrix for owner vs signed-in non-owner (gate fallthrough) and one write per route class. Direct-unit-test the new registrar with a fake `app` object to assert exact registrations in exact order (no full createApp boot).
- **Risks:** Hono matches in registration order; `registerAutoTeamExplainRoute` is interleaved at the end of the block — keep it after the 55 routes. `GET /api/v1/v7/team/...` both GET and POST delete-alias routes exist (`DELETE .../workspaces/:workspaceId` and `POST .../delete`); do not dedupe. No JSON shape changes.

### Pick 2 — `gameStudioRoutes.js` (game-studio, 39 routes)

- **Why:** largest single namespace (39; GET 14, POST 25), tightly co-located: 13381–13450 = 70-line block, 66 covered lines. It is also the most direct domain-with-service example. Outer identifiers ≈ **18** (services `gameStudio`, `gameBuilds`, `db`, `authIsInstanceOwner`, `authzAccessibleIds`, `ownerIdForRequest`, `bootstrap`, `permissions`, `pushStep`, `scheduler`, `gameCreativeProvidersForRequest`, `productError`, `proposalDecisionRequiresSinkGate`, `v7SinkBlocked`, constants `GAME_BUILD_TARGETS`, `GAME_COST_CLASSES`, `GAME_CREATIVE_CATEGORIES`).
- **Boundary / new module:** `apps/local-runtime/src/gameStudioRoutes.js` → `export function registerGameStudioRoutes(app, deps)` with a named `deps` object grouping `{ gameStudio, gameBuilds, db, auth: { isInstanceOwner, accessibleGameIds, ownerIdForRequest }, bootstrap, permissions, scheduler, pushStep, gameCreativeProvidersForRequest, productError, proposalDecisionRequiresSinkGate, v7SinkBlocked }`; import the static `GAME_*` constants from their existing module. Move `gameCreativeProvidersForRequest` (defined 2130) beside the routes or pass it in; keeping it in app.js is acceptable for a first step.
- **Call-site delta:** 1 import + 1 registrar call at 13381 position; remove the 39 registrations + any moved helper → about −70 lines from app.js; new module ~90–120 lines. The `registerGameStudioRoutes` call must remain **before** the next `/api/v1/intelligence` block at 13452.
- **Tests:** 28 existing files mention `game-studio`; add a pre/post behavior matrix for GET games (owner/no-auth local mode vs session; shared grants), a create/write, a 404 path, and an owner-only `engines/discover`/`configure`. Verify the block's error mapping via `productError` unchanged. Direct registrar test with fake app asserts 39 METHOD+paths in order.
- **Risks:** authorization branches per route (session visibility filtering, `authIsInstanceOwner` checks, `bootstrap.owner.id` writes); direct DB queries inside handlers (games list, cost checks). This is a larger review surface than pick 1; move mechanically (copy verbatim) and do not “fix” any existing auth semantics in the same change.

### Pick 3 — `previewRoutes.js` (previews, 23 routes + owner middleware)

- **Why:** small self-contained security boundary; routes 16012–16051 = 40 covered lines, middleware 16000–16009, two `app.use` lines 16010–16011 immediately before. Only **10** outer identifiers: `app`, `previews`, `actionCenter`, `db`, `effectiveDataDir`, `existsSync`, `join`, `readFileSync`, `previewRouteOwnerOnly`, `productError`.
- **Boundary / new module:** `apps/local-runtime/src/previewRoutes.js` → `export function registerPreviewRoutes(app, deps)`; move `previewRouteOwnerOnly` verbatim, register both `app.use('/api/v1/previews', …)` and `app.use('/api/v1/previews/*', …)` inside the new function before routes, then all 23 routes. Deps `{ previews, db, actionCenter, effectiveDataDir, productError }`; node fs/path can be imported inside the module. The middleware needs `authRouteGateEnabled`, `authIsInstanceOwner`, `authGateDeny` — pass them as `{ auth: { authRouteGateEnabled, isInstanceOwner, deny } }`, or pass a prebuilt middleware if preferred; do **not** lose the auth-disabled legacy pass-through.
- **Call-site delta:** 1 import + 1 registrar call replacing 15994–16051 (58 lines including the comment block) and the two `app.use` lines; new module ~70 lines. Registration order matters: middleware first, exactly as today.
- **Tests:** only **2** existing test files mention `/api/v1/previews` (grep prefilter), so add substantive characterization: auth unconfigured → allowed; auth configured, no session → 401; authenticated non-owner → 403 `authz/previews-owner-only`; owner → list 200; `POST /api/v1/previews` 201; `GET /api/v1/previews/:id` scope check; capture file serve. Direct middleware unit test with fake `c`/`next` for all four principal states.
- **Risks:** it is a security boundary, not a pure move: `previewRouteOwnerOnly` is defence-in-depth next to the central gate and is deliberately active only when `authRouteGateEnabled`; a mistake opens/over-closes previews and browser control. Keep all exact error codes/messages. Static file serving uses `readFileSync/join/existsSync`; preserve path checks.

### Pick 4 — `v7ContextBackupRoutes.js` (v7/context 23 + v7/backups 16 = 39 routes)

- **Why:** the runtime seam already exists (`v7ContextBackup`); routes are two compact blocks 8423–8511 (89 covered lines) and 8838–8934 (97 covered lines); 9 and 14 outer identifiers respectively. Good second wave after 1–3; can be split into two registrars or one module with two exported functions.
- **Boundary / new module:** `apps/local-runtime/src/v7ContextBackupRoutes.js` → `export function registerV7ContextBackupRoutes(app, deps)` or two exports `registerV7ContextRoutes`, `registerV7BackupRoutes`; deps include `{ v7ContextBackup, v7Runtime, v7HostFactsCache, getLastHostFactsSnapshot, v7BadBody, v7JsonBody, v7ErrorResponse, v7CbError, v7BoundaryFacadeOn, v7SinkGate, v7SinkBlocked, v7SinkBodySha256, v7StopError, v7StopResumeLegacyEmergencies, applyRetention }` (exact set from candidate scan; getter needed for the mutable `v7LastHostFactsSnapshot`). `v7AnnotateHardwareReport` is a pure helper import in the runtime module.
- **Call-site delta:** 2 registrar calls (context at ~8423, backups at ~8838) in original sequence positions — or 1 if keeping one module. app.js shrinks ~190 lines; new module ~220 lines with the two existing blocks.
- **Tests:** 22 existing files mention `/api/v1/v7/(context|backups)`; run those plus a boundary case that exercises `v7BoundaryFacadeOn`/`v7SinkGate` and the legacy path. Direct registrar snapshot for 39 METHOD+paths. Context reads involve mutable host-facts snapshot; add a test that checks it reflects the latest captured value when reading.
- **Risks:** `v7LastHostFactsSnapshot` is a `let` modified elsewhere; a naive move freezes a stale value. `v7CbError`, `v7StopError`, `v7StopResumeLegacyEmergencies` are shared helpers; pass getters or keep adapters in the composition root. Route order/ranges separated by ~300 lines of other domains, so extract context and backups independently if review size is a concern.

### Pick 5 — `createRequestAuthGate(deps)` from `authGateAuthorizeRequest` (1,417 lines)

- **Why:** by far the largest cohesive block and the policy edge of every data route; 1,417 lines, 98 API path literals, 42 path prefixes, 100 `authzRequire`, 69 `authGateDeny`, 16 `authIsInstanceOwner`, 97 `path ===` and 11 `path.startsWith`. **Defer until after 1–4** because it is the highest-regression-risk extraction; but leave it in the plan — the final shape without it would still leave a 1.4k-line policy island inside the composition root.
- **Boundary / new module:** `apps/local-runtime/src/requestAuthGate.js` → `export function createRequestAuthGate(deps) { return { authorizeRequest }; }`, with `authorizeRequest` currently body verbatim. The lexical outer-name scan at this HEAD returned 25 names: `PrincipalAuthorizationError`, `authGateDeny`, `authIsInstanceOwner`, `authorizeProjectGraphGate`, `authorizeProjectHealthGate`, `authzApprovalTargetRequire`, `authzBacklogRequire`, `authzErrorResponse`, `authzOrganizationIds`, `authzRequestProjectId`, `authzRequire`, `authzRequireTenantCost`, `authzTenantCostAllowed`, `db`, `memoryRowIsRevoked`, `modelEvolutionReviewAccessForRequest`, `ownerIdForRequest`, `pluginConnectionAttempts`, `pluginConnectionNowMs`, `pluginConnectionStateHash`, `principalAuthz`, `templateHasVerifiedOwnership`, `templateManageableBySession`, `templateRowOwnership`, `templateVisibleToSession`. Template helpers and plugin-connection binding functions must be passed in or imported from their own modules; do not duplicate them. Re-run the scan after any w787 merge (range 2217–3633 is baseline-specific).
- **Call-site delta:** replace the const arrow at 2217–3633 with `const authorizeRequest = createRequestAuthGate(deps).authorizeRequest;` (or destructure) plus the existing `await authGateAuthorizeRequest(c, context)` call site at ~3778 uses `authorizeRequest`. One import line + one construction block; app.js −1,400 lines. There is a comment block and helper defs before 2217; keep them where they are unless separately moved.
- **Tests:** before change, record a decision matrix: every gate path literal prefix (42) × representative methods (GET/HEAD vs POST/PATCH/DELETE) × principal classes (no auth, session non-owner, session owner, device/partner routes, plugin callback binding exceptions). Run both old and new gate via `app.request` with a temp/memory DB and compare status/body. Existing gate-related tests ≈25 files (grep for `authGate|authGateAuthorizeRequest`); include them. Add direct unit tests of `authorizeRequest` with fake `c`/`ctx` for allow/deny branches and unknown-path fallthrough (`authz/route-not-wired` / `authz/forbidden`), plus path-ordering checks (e.g. `/api/v1/v7/release/provenance`, plugin callbacks, `/api/v1/emergency/*`).
- **Risks:** auth/policy regression; hidden order sensitivity (first matching path branch returns); shared state `pluginConnectionAttempts` and `v7*` policy variables; the gate calls `db` and template helper lookups. No behavioral cleanup in the same change. Do not merge picks into one PR; each one is its own reviewable move with the same test gate.

### 6.1 After the five (do not queue as part of this wave)

- **Compute (17 routes; 16055–16095; 33 covered lines; 11 outer names):** small, independent next candidate; it has **no compute interval** in app.js (heartbeats are handlers 16059/16064).
- **`v7/lifecycle` (21 routes; 10043–10144; 53 covered; 12 outer names):** next after compute.
- **`runPromptRun` (528 lines, ~52 outer names):** needs explicit ports; do not start until route modules are out.
- **Startup loops / tail (16300–16407):** extract after services are named exports and domain modules exist: `startRuntimeLoops({...})` returning handles; use fake timers to assert `schedules.tick/scheduleExecutor.tick/nightShiftExecutor.tick/qualification.tickActive` ordering and watchdog tick. High fan-in makes it a later step.
- **Pure top-level helper block (246–716):** optional final hygiene only; keep `resolveKeychainChannel` re-export for existing importers/tests.

---

## 7. Thin composition-root target and ownership rule

### Target shape (no new microservices)

```
apps/local-runtime/src/app.js                  # thin composition root (~ one screen of wiring)
  import { createAppServices } from './appServices.js'        # openStore/migrate + service graph, returns named services
  import { createRequestAuthGate } from './requestAuthGate.js'
  import { registerV7RoutingTeamRoutes } from './v7RoutingTeamRoutes.js'
  …
  export function createApp(options) {
    const services = createAppServices(options)                # no Hono import
    const app = new Hono()
    app.use('*', buildHostFence(services, gate))
    register…Routes(app, services…)                            # one call per domain, same order as today
    const runtime = startRuntimeLoops(services)                # explicit context, returns handles
    return { app, …82-key contract }
  }
  export { KEYCHAIN_CHANNEL_PROFILES, resolveKeychainChannel, VANTHOR_*, createApp }
```

Rules:
1. **Route modules own transport only** (parse request, call use-case/service, map error); they never import `app.js` or mutate closure state. All shared state is passed as `deps` (getters for mutable values).
2. **One domain per extraction commit**, route registrations moved verbatim; no new routes, no renames, no status/body changes, no error-path clean-ups in the same change.
3. **Registration order is part of the contract:** replace the block in place so Hono precedence and the interleaved `registerAutoTeamExplainRoute` stay identical. `routeTableOrderDigest` (order-sensitive) guards this; `routeTableDigest` is the sorted set hash.
4. **Single-writer ownership:** while this wave runs, app.js has one writer (w787 currently); every extraction must be claimed (one row: worker, branch, path, SHA, status, next command) and merged by the integrator only after the previous extraction lands. No concurrent edits to app.js from two workers. Keep this rule in the new audit/ownership ledger and on the task-board claim row; do not silently hand off.
5. **Budget ratchet (proposal):** after pick N lands, direct `app.<method>(path)` count must drop by exactly the routes moved (55, 39, 23, 39, n/a for gate). New routes after that are added only in a domain registrar, never as new literal registrations in app.js. The audit script's `--compare` is the mechanical check.
6. **No source-text dependency creep:** while moving each block, replace the relevant `readFileSync(app.js)` static marker assertions with behavior tests or imports of the new route module. At minimum update the 56 source-pin files in the same extraction commit and list them in the PR evidence.

### Acceptance gates for every extraction commit

1. **Before/after contract snapshot:** `node scripts/local/appjs-architecture-audit.mjs --out /tmp/appjs-after.json --compare reports/evidence/appjs-architecture-audit-2026-12-25.json` must print **PASS** for: `moduleExportNames` (6, order), `createAppOptionCount` 104 + names, `createAppReturnKeyCount` 82 + keys, `routeMethodPathCount` 848, `routeByMethod`, `routeDomains` (107 names/counts), `routeTableDigest`, and `routeTableOrderDigest`. For pick 1 the app.js hash legitimately changes; compare ignores hash/head. After a deliberate route addition/removal, update the snapshot in the same reviewed change and record why.
   - Current snapshot values: sorted route digest `b6c4d39bbb627df7f5369d1b0b81eb7d47e456ecd165808889b8e5509316da5b`; **order** digest `29fcccf93546363abdcb19e905af432009e7e280bbb73807441490fbb12b63d2`; 848 routes; 104 option names; 82 return keys; 6 exports.
2. **Behavior matrix:** for the domain moved, call its endpoints through `app.request` with an in-memory DB before and after, covering: legacy no-auth local mode, signed-in owner, signed-in non-owner, unknown/404 path, and at least one success + one error body per route class. Compare exact status + JSON body. For pick 3 include all four `previewRouteOwnerOnly` states (auth off; auth on no session; non-owner session; owner session). For pick 5 build the 42-prefix × method-class × principal matrix. This is the test that turns “moved verbatim” into evidence.
3. **Boundary check:** new module does not import `app.js` or a module that imports app.js; `buildImportGraph` cycle count stays 1 (the existing shall-knowledge cycle); runtime subgraph cycles stay 0; no new unresolved specifier. Update JSON and diff the graph fields.
4. **Targeted + regression suites:** run the 6 existing routing/team files, 28 game-studio mentions, 2 preview files, 22 context/backups mentions, ~25 authGate mentions (these file counts are grep prefilters, not a claim every file exercises the route); plus the full `apps/local-runtime` test command per repo policy in the integration worktree (this audit did not run tests). Verify 56 source-read files are updated or converted.
5. **Static invariants after each commit:** direct static-path registrations = 848 − routes moved (848→793 after pick 1→754 after pick 2→731 after pick 3→692 after pick 4; gate move leaves 692); `createApp` line total drops by at least the moved block; the 82-key return and 6 exports unchanged; no new top-level `let` in app.js; no new `app.use` order change; no app.js line added outside the registrar call.

### Ownership record to add to the task board (proposal)

```
APPJS-EXTRACT-<N> | owner=<worker> | branch=swarm/appjs-… | path=apps/local-runtime/src/app.js |
base=<HEAD> | next=register<V7RoutingTeamRoutes>(app, deps) | status=claimed
```

Only the owner edits app.js for that slice; the integrator merges sequentially and re-runs the snapshot after each merge. Keep the audit JSON as the baseline; if w787 changes app.js first, **re-run** the audit at the new HEAD (the script is reproducible and the numbers above are explicitly `40b35a32`).

---

## 8. Limitations / unverified

- **Static only:** no test suite, no server boot, no HTTP call, no L4. Counts are lexical/token-based; the tokenizer is not a JS parser and does not resolve aliases/shadowing. Outer-name and cross-domain identifier counts are heuristics (useful for ranking; not an exact dependency graph).
- `app.js` and runtime code were not modified. `--compare` against the baseline JSON is the only mechanical contract check; every extraction still needs the behavior matrix above.
- Conflict stats are local-ancestry only (remerge-diff on 6 merges): 0 markers does **not** prove no one ever resolved a conflict for app.js outside local history. The concurrency snapshot is point-in-time and changed during this audit as peers advanced.
- Token coverage counts may overlap (route spans include comments; declarations can live inside handlers). Phase shares sum to 100.0% by line, but "route-covered lines" (43.2%) and "direct-declaration-covered lines" (6,170) are not disjoint categories.
- Test file counts are text-scan prefilters, not executed coverage. No credentials/network/Keychain were touched. The only git queries were local refs, log, show, rev-list, cat-file-independent metadata; no other worktree files were read.

---

## 9. Evidence index

- Script: `scripts/local/appjs-architecture-audit.mjs` (reproducible; `--help`; `--out`; `--compare <baseline.json>`).
- Evidence JSON: `reports/evidence/appjs-architecture-audit-2026-12-25.json` — contains: anchor/source hash; git windows/authors/churn/conflict remerge-diff rows/co-change/concurrency; `importGraph` (nodes, edges, cycles, top in-degree, app in/out); `tests`; `structure` (imports, exports, top-level declarations, createApp options/return keys/blocks, phases, anchors, route rows/domain rows, policy spread, shared state, service wiring, timers); `contractSnapshot` (export names, 104 options, 82 return keys, route digests, byMethod, domain counts); `findings`.
- This report: `docs/implementation/APPJS_ARCHITECTURE_AUDIT_2026-12-25.md`.
