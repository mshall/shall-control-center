# W857 — independent adversarial audit of the new owner surfaces (R233–R245)

> **Status:** COMPLETE · **Verdict:** **PASS_WITH_FINDINGS** · **Task:** INDEPENDENT-ADVERSARIAL-AUDIT-NEW-SURFACES P1
> **Tree:** `tree-5b69afa374319480` · **Worker:** `w857-new-surfaces-audit`
> **Worktree:** `.worktrees/worker-857-new-surfaces-adversarial-audit` · **Branch:** `swarm/new-surfaces-adversarial-audit` · **Base HEAD:** `46de42677b59ab8e77d72ab3b9bf4009319731c5` (verified)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/new-surfaces-adversarial-audit-r246/`](../../../reports/evidence/new-surfaces-adversarial-audit-r246/README.md)
> **Scope:** AUDIT ONLY — new tests, repro script, evidence and this report. **No product source, pin or R01 file was edited.**

## 1. Answer first

**PASS_WITH_FINDINGS.** The new owner-only, read-only surfaces survived the
adversarial invariants that matter most for a release claim: no auth bypass, no
cross-project data returned, no cross-site POST, no prototype pollution, no raw
path/exception/ledger-text echo, no-store is set, GET paths do not write, and
the unmeasured/unsupported paths fail closed. The strict query/body allowlists,
UTC/DST window boundaries, scanner symlink/protected/cap rules and the Help
promotion write-safety checks all held in independent tests.

Seven findings remain. **F1 and F2 are Medium** and should be fixed before any
broad "new surfaces are safe/bounded" claim:

| # | Severity | Finding |
|---|---|---|
| F1 | **Medium** | Budget forecast GET is O(forecasts × usage rows) synchronous work: 20,000 usage rows × 100 applicable budgets (200 forecasts) blocks the event loop ~21–22 s; `source.truncated` says `false`. |
| F2 | **Medium** | `POST /api/v1/outcome-economics/usage` with `tokensInput: 2^53` answers **400 but commits the row**; the project's token-accounting GET then returns **500 permanently**. |
| F3 | Medium-Low | Storage scanner `maxDurationMs` is silently not enforced when `now` is a number (a documented type) and `clock` is omitted; a backwards clock also resets elapsed time to 0. The HTTP handler passes its own clock, so the shipped route is bounded. |
| F4 | Low-Medium | Help review-store validator accepts event-log-inconsistent evidence: `decision.note`/`sourceVersion` need not equal the latest event, event seq order is not checked, non-ISO parseable timestamps pass. |
| F5 | Low | Help review API accepts a malformed store (`articles: []`), returns 200 `decision_recorded`, then the decision is silently lost on reload. |
| F6 | Low | Storage scanner directory symlink TOCTOU: lstat→readdir race lets entries outside the policy root be counted, with `measured:true` and `symlinksSkipped:0`. |
| F7 | Low | Accepted `bytes=Number.MAX_SAFE_INTEGER` preview makes `projectedDeviceUsedBytes`/device headroom non-safe integers (off by 1; silent precision loss). |

No finding is an authentication/authorization bypass, a cross-project data
disclosure, a CSRF bypass, a path leak, or an arbitrary write. F1 is a local
availability issue (owner-only route), F2 is a persistent project-local ledger
poisoning/correctness bug; both are reachable through owner-authenticated HTTP
on the default local runtime (which, with auth unconfigured, is the implicit
single-owner mode).

## 2. What was audited

Files in the round-233..245 surface, read and exercised:

- `apps/local-runtime/src/tokenAccountingApi.js` (W833) + `v3-client.js` W834 block
- `apps/local-runtime/src/budgetForecastApi.js` (W842) + W844 UI block
- `apps/local-runtime/src/storageAdmissionApi.js` + `storageInventoryScanner.js` (W845/W853) + W847/W850 UI block
- `apps/local-runtime/src/helpReviewApi.js` (W838) + W841 UI block + packaged-store paths (W852)
- `scripts/help-review-promote.mjs` + `scripts/help-review.mjs` record/store code (W854)
- mission view wiring / UI tests referenced by W823/W826/W827 (ran existing suites only)
- shared seams: request-auth gate, host/origin/`sec-fetch-site` middleware, `authzRequire` cost predicate

Also inspected without modifying: `packages/shall-product/src/storageBudget.js`,
`budgetLedger.js`, `budgetForecast.js`, `tokenAccounting.js`, `outcomeEconomics.js`
(the source of F2), and `apps/local-runtime/src/app.js` wiring lines only.

**Independent tests added:** `apps/local-runtime/test/w857-new-surfaces-adversarial-audit.test.js`
— 17 tests / 17 pass / 0 fail (see `w857-audit-suite.txt`). It reuses only the
in-repo loopback test IdP and synthetic temp dirs; reads the real Help
source/template but writes only temp copies.

**Repro script:** `scripts/audit/w857-new-surfaces-adversarial-repro.mjs` —
deterministic, asserts the BUGGY behaviour; exit 0 = all 7 findings reproduced.
Raw output: `reports/evidence/new-surfaces-adversarial-audit-r246/repro-output.txt`.

## 3. Findings — ranked

### F1 — Medium — Budget forecast GET amplifies usage rows × budgets; synchronous event-loop block

- **Where:** `apps/local-runtime/src/budgetForecastApi.js:691-699` (up to 100 applicable budget nodes),
  `:751-768` (up to 256 forecast items; each forecast re-scans `parsedUsage.rows` with `usageMatchesBudget`),
  `:424-476` (every request re-parses the whole `authority.usage` array), route is synchronous at `:1019-1030`.
- **Root cause:** the response bounds budget nodes (100) and forecast items (256), but not the usage
  rows or the `forecasts × usage` work. `source.truncated` only reflects budget/forecast truncation,
  so it says `false` even while the request blocks the single Node event loop for seconds.
  `buildBudgetForecastView` was measured on a synthetic legacy authority: 20,000 usage rows,
  100 workspace-scope budgets each with dailyMinor+monthlyMinor (200 forecasts), default query.
- **Repro (F1):** `usageRows: 20000, applicableBudgets: 100, forecasts: 200, truncated: false,
  elapsedMs: 21846` (second run 22210; see repro-findings.json). With 25 budgets/50 forecasts,
  10k rows took ~2.6 s and 50k ~13 s in earlier probes; a 50k×100 run was ~53 s.
- **Impact:** one owner-authenticated GET (the budget UI card calls this route) can stall every local
  UI/API request for tens of seconds on a plausible ledger. It is an owner-only local DoS, not a
  privilege escalation.
- **Suggested direction:** aggregate usage once per budget scope (index by scope keys) instead of
  re-filtering per forecast; add a usage-row/work budget with `source.truncated=true` honesty; or
  make the computation incremental/chunked.

### F2 — Medium — Unsafe-integer token write commits despite 400; token accounting then 500s forever

- **Where:** `packages/shall-product/src/outcomeEconomics.js:22-24` (`nonNegInt` checks
  `Number.isInteger` but not `Number.isSafeInteger`), `:137-139` (`INSERT` then `SELECT * WHERE id` read-back,
  no transaction/rollback); route `apps/local-runtime/src/app.js:14211-14215`;
  `apps/local-runtime/src/tokenAccountingApi.js:291` (`SELECT * FROM resource_usage …` all rows) and
  `:398-402` (catch-all → fixed 500).
- **Root cause:** a `tokensInput` of `9007199254740992` (2^53) passes the old write validator.
  better-sqlite3 accepts the bind and the row is committed; the read-back of that integer throws
  `Value is too large to be represented as a JavaScript number`, so the POST returns 400 while the
  row remains. The new token-accounting route's dedicated `SELECT *` then throws on the same row;
  its per-row `try/catch` only wraps normalization, after the SELECT has already failed, so the whole
  project returns 500 `token_accounting/unavailable` on every request.
- **Repro (F2):** `postStatus:400`, body `{"error":"Value is too large …: 9007199254740992"}`,
  `committedRows:1`, `tokenAccountingStatus:500`, body
  `{"ok":false,"error":"token accounting unavailable","code":"token_accounting/unavailable"}`.
  (Also reproduced via the same route using `tokensInput = MAX_SAFE + 1` before; `MAX_SAFE` itself
  is accepted and aggregates correctly — test A2.)
- **Impact:** persistent project-local loss of the token-accounting view (and likely other
  `resource_usage` readers) after a single owner POST that the client was told failed. It contradicts
  the claim that rows whose token values cannot be normalized are counted in `source.invalidRows`:
  they never reach normalization. Auth-unconfigured local mode is the implicit owner.
- **Suggested direction:** require `Number.isSafeInteger` in `nonNegInt` (and the other write
  validators); make insert+read-back atomic or validate before insert; make the token-accounting
  SELECT tolerant per row (CAST to TEXT / safe integer mode) and count unreadable rows as
  `invalidRows` instead of failing the project.

### F3 — Medium-Low — Scanner time budget disabled with numeric `now`; backwards clock resets elapsed

- **Where:** `apps/local-runtime/src/storageInventoryScanner.js:139-149`.
  `budgetClock = typeof clock === 'function' ? … : (typeof now === 'function' ? () => clockValue(now,'now') : () => startedAtMs)`;
  `elapsedMs = () => Math.max(0, budgetClock() - startedBudgetMs)`.
- **Root cause:** the documented `now` type is number|Function, but with a numeric `now` and no explicit
  `clock` the budget clock is frozen at `startedAtMs`: elapsed is always 0 and `maxDurationMs` never
  fires. In addition the budget uses a wall clock (`Date.now` from the handler) and clamps negative
  differences to 0, so a clock that moves backwards resets `elapsedMs` instead of stopping.
- **Repro (F3):** 20,000-entry temp tree, `maxDurationMs:1`:
  numeric `now` → `{measured:true, entries:20000, reasons:[], durationMs:0}`;
  `clock: () => Date.now()` → `{measured:false, entries:0, reasons:['limit:max-duration'], durationMs:7}`;
  backwards clock → `{measured:true, entries:20000, …}`.
- **Impact:** direct callers of the exported scanner API (the documented number-`now` usage style,
  including several tests and any future caller) get no time bound at all; entry caps still cap
  total work (defaults 8,000/20,000) but a raised entry cap or slow filesystem is unbounded by the
  advertised limit. The shipped HTTP handler always passes `clock: () => Date.now()`, so the
  `/storage/admission` route is bounded on this path.
- **Suggested direction:** default `clock` to `Date.now` (or `performance.now()`) regardless of how
  `now` is supplied, keep `now` for `generatedAt` only; treat a negative elapsed/clock rollback as
  a stop rather than 0; add a numeric-`now` regression test.

### F4 — Low-Medium — Help review-store validator accepts event-log-inconsistent evidence

- **Where:** `scripts/help-review-promote.mjs:406-413` (compares only decision, reviewer,
  humanAttestation, decidedAt, articleDigest — omits `note` and `sourceVersion`);
  `:380` sets `latestDecisionEvent` by array order, not by seq; `:346-396` only requires
  unique positive seq (no ordering/contiguity); `:74` `isTimestamp` accepts anything `Date.parse`
  accepts (e.g. "Dec 26, 2026 10:00:00 GMT") although the docs say exact ISO v1.
- **Repro (F4):** `tamperedNoteAccepted:true` (decision.note replaced, latest event still holds the
  original note), `seqSwappedAccepted:true` (two decision events with seq values swapped; current
  decision equals the array-last event), `nonIsoTimestampAccepted:true`.
- **Impact:** a locally tampered/corrupted packaged user store can pass `validateReviewStore` and be
  promoted as "validated" human evidence even though its append-only log contradicts its current
  decision fields or ordering. The promotion CLI's trust boundary is the validator; this weakens
  the tamper-evidence claim. It is not an auth bypass and requires write access to a user-store file.
- **Suggested direction:** compare note/sourceVersion (handle absent vs null consistently); require
  strictly increasing seq (and derive "latest" by max seq); enforce `new Date(x).toISOString() === x`
  for timestamps or narrow the documented claim.

### F5 — Low — Help review API accepts malformed store (`articles: []`), says decision recorded, loses it

- **Where:** `scripts/help-review.mjs:220-225` (`loadReviewStore` checks only schema + truthy
  `articles` object — an array passes), used by `helpReviewApi.js:324`; `ensureArticleEntry` at
  `scripts/help-review.mjs:243-252` assigns `store.articles[id] = …` on the array (works in memory);
  `writeStoreAtomic` JSON.stringify then drops non-index array properties.
- **Repro (F5):** store copy with `articles: []`; POST decision → `postStatus:200`,
  `mutation:{type:'decision_recorded', eventSeq:1}`, `savedArticlesIsArray:true`,
  `savedHasDecision:false`, `reloadStatus:'pending'`, `savedEvents:1`.
- **Impact:** the API's documented "invalid store → 503 storage-unavailable; server response is the
  source of truth" contract fails for this malformed shape: the UI gets a 200 with the new decision
  in the returned view, then it disappears on reload. Only malformed/tampered store content; Low.
- **Suggested direction:** strengthen `loadReviewStore` validation (plain-object `articles` with
  expected entries, array `events`, object `counters`) and validate the store before any write;
  fail closed with 503 as documented.

### F6 — Low — Storage scanner directory symlink TOCTOU follows entries outside the policy root

- **Where:** `apps/local-runtime/src/storageInventoryScanner.js:308` calls `readdirSync(dir)` by path
  after the directory was accepted via a path-based `lstatSync` (`:353-377`, stack push `:376`).
- **Root cause:** check-then-use on path names. If a directory entry is replaced by a symlink to a
  directory after its lstat (and after the parent `readdir` dirent said "directory") and before
  `readdirSync(dir)`, Node follows the symlink; the subsequent path-based lstat calls resolve through
  it. There is no fd-relative `opendir`/`fstatat` with no-follow.
- **Repro (F6):** an injected fs wrapper triggers a real `rm dir; symlink outside dir` immediately
  after `lstatSync(sub)` returns. Control scan: `bytes:8, measured:true`; raced scan:
  `bytes:1028, measured:true, symlinksSkipped:0, files:2` (4 inside + 1024 from
  `outside-secret.bin`). The wrapper only forces the interleaving; the actual readdir/lstat calls
  are real FS calls.
- **Impact:** a local process able to modify a policy root during a scan can make the logical
  byte count include files outside that root (only sizes, no names/content are returned). That can
  inflate usage and cause a false over-cap/deny (availability), not exfiltrate data. Policy roots
  include user-writable directories (caches, downloads, logs). Low.
- **Suggested direction:** hold an O_RDONLY|O_DIRECTORY|O_NOFOLLOW fd per directory and traverse
  fd-relatively (openat/fstatat nofollow), or re-verify (dev+ino+type) after readdir and fail the
  category closed on mismatch.

### F7 — Low — Accepted MAX_SAFE preview bytes produce non-safe projection/headroom numbers

- **Where:** `apps/local-runtime/src/storageAdmissionApi.js:249-250` (`projectedFreeBytes`,
  `projectedDeviceUsedBytes = snapshot.usedBytes + bytes`) and `:279`
  (`deviceBudgetHeadroomBytes = device.budgetBytes - projectedDeviceUsedBytes`); the query parser
  accepts `bytes` up to `Number.MAX_SAFE_INTEGER` (`:199-202`, documented).
- **Repro (F7):** snapshot used = 500,000,000,000; `bytes=9007199254740991` accepted;
  `projectedDeviceUsedBytes = 9007699254740992` vs exact `9007699254740991`
  (`Number.isSafeInteger` false; deviceBudgetHeadroomBytes also non-exact).
- **Impact:** silent off-by-one/precision loss in an accepted boundary response; no security impact.
  Low.
- **Suggested direction:** reject previews whose arithmetic would exceed the safe range, or compute
  the sums with BigInt and serialise only safe integers when representable.

## 4. Lower-severity observations (verified; not counted in F1–F7)

- **G1 — HEAD/OPTIONS differ from the "GET only / non-GET 404" wording.** Hono auto-serves GET
  handlers for HEAD: token accounting, budget forecast and Help review GET return **200 with an
  empty body**; storage admission returns **405 `Allow: GET`** for HEAD (its handler checks
  `method !== 'GET'`). OPTIONS is 404 on token/budget/storage and 405 `Allow: GET` on Help review.
  Any method is still read-only; note that HEAD on Help review runs its GET handler (packaged mode
  can seed the per-user store on that GET path). Evidence: `method-surface-probe.json`.
- **G2 — Help review body limit is checked after the whole body is read.**
  `helpReviewApi.js:470` `await c.req.text()` then `:474` byte-length check → 413. An
  owner-authenticated caller can force the runtime to buffer an arbitrarily large body before the
  refusal. Owner-only local route; hardening note.
- **G3 — Project-existence oracle for the instance owner.** Both project-scoped routes look up the
  project before the cost predicate (`tokenAccountingApi.js:381-390`, `budgetForecastApi.js:994-1003`):
  a foreign existing project returns an `authz/*` code (403/404) while an unknown id returns the
  surface-specific `*_not_found` 404. Verified in W857-E1 (foreign `authz/*`; owner+unknown 404
  with token/budget code; w833 test asserts the same contrast). The docs' phrase "not an authz
  oracle" is inaccurate; this leaks only existence of a project id to an already-instance-owner session.
- **G4 — Duplicate JSON keys are last-wins and not rejected.** `JSON.parse` in
  `helpReviewApi.js:478`; a body with two `reviewer` members was accepted with the last value
  (`Synthetic Admin`). Local API with no proxy/WAF differential; informational.
- **G5 — `categoriesProcessed` scoreboard can count categories later skipped by a global stop**
  (`storageInventoryScanner.js:211-223` increments before the `globalStopReason` branch). Cosmetic
  only; not a data/security issue.

## 5. Verified invariants (independent passing checks)

| Area | Check (test) |
|---|---|
| Token query | allowlist strict; duplicates, unknown keys, `__proto__`/`constructor`/`toString`, control-ish keys, non-canonical ints rejected; fixed bodies never echo (A1) |
| Token data | inclusive `[from,to]`; before/after excluded; undated/invalid counted; UTC day grouping for `+04:00`; measured/estimated/unavailable; null cached/reasoning never zero; zero recorded stays 0; other project absent; evidence text not echoed; `MAX_SAFE` single row aggregates (A2) |
| Token HTTP | fixed 400/404/no-store; no writes (`total_changes`); POST/PUT/PATCH/DELETE/OPTIONS 404; HEAD auto-200 empty (A3) |
| Budget query/window | strict allowlist incl. `.at`/`now` unknown keys; bounded integers; recent_window coupling; 13-zone × 11-instant DST/half-hour/month-boundary matrix brackets now and starts at the first local instant (B1/B2) |
| Budget HTTP | project slice: other project rows only counted; shared workspace cap flagged `sharedCap:true, coversProjectAs:'project_slice'`; project A budget/label never appears for B; foreign `budgetId` → zero forecasts; fixed errors/no-store/no write/ledger unchanged; GET-only HEAD auto-200 (B3) |
| Budget builder | periodStart included, periodEnd/after-now excluded; malformed rows counted; unreferenced budgetId → 0 forecasts + reason; no_budget never fabricates limits (B4) |
| Storage query | pair-only allowlist; proto keys fail membership; strict canonical bytes; max safe accepted; 0 valid (C1) |
| Storage handler | missing ctx→401; malformed ctx (disabled principal, revoked session, mismatched session account, wrong kind) →401 invalid-context; non-owner 403; isOwner throw fixed 500; direct handler non-GET 405 + Allow:GET; unmeasured preview fails closed with `category-usage-unmeasured`+`invalid-category-usage`; measured allow/block, cap headroom sign; scanner failure → fixed fail-closed marker; no root/policy path or secret leaf leaks; readOnly/sideEffects/deletion flags (C2) |
| Storage scanner | only lstat/readdir present and called; protected/rootless/missing/symlink/file/relative roots never visited; symlink file+dir skipped; bytes only regular files; mtimes/modes unchanged; no names/paths in inventory; quotas only trust measured (C3) |
| Storage caps | per-category entry cap, depth cap, global total cap (later categories unmeasured), root cap, category cap, 0ms budget; all mark truncated+unmeasured; truncation is honest (C4) |
| Storage cache | hit no-rescan; age; exact-TTL expiry; backwards clock misses; policy change misses; query cannot change scope; hash key opaque/deterministic (C5) |
| Storage real route | `createApp` default scan over temp policy root → source scanner, measured 33 bytes, no homedir/root leak, preview measured (C6) |
| Help review API | query allowlist; articleId bounds; unknown article 404; all invalid-field/wrong-type/unknown-field/attestation-not-boolean/placeholder-reviewer/control-char/note/comment-length/digest-409 cases; malformed JSON/non-object/wrong CT/413; `__proto__` key rejected without global pollution; 405+Allow; valid decision → mutation seq 1; valid comment → seq 2 status unchanged; bytes persisted, counters advanced; 409 leaves state; 5 concurrent POSTs serialize to seq 1..7 with no duplicates/loss (D1) |
| CSRF/host | cross-origin Origin 403; `sec-fetch-site:cross-site` 403; non-loopback Host 403; lookalike Host 403; lookalike Origin 403; no ACAO header; same-origin text/plain → 415; same-origin `{}` → 400; same-origin valid → 200 and one write; blocked attempts leave store byte-identical (D2) |
| Promotion CLI | validator rejects missing events/bad reviewer/unknown field; dry-run exit 0 & zero renames/backups; confirm copies bytes verbatim; no-op rerun no backup; divergent target refused exit 2; `--replace --confirm` creates exactly one 0600 backup equal to prior bytes, target mode 0o640 preserved, target=source bytes; symlink/hardlink FROM_EQUALS_TO exit 2; source never modified (D3) |
| Auth loopback | signed-out 401 auth/not-signed-in on all four routes; signed-in non-owner 403 authz/route-not-wired on all four; owner 200 on all four (token totals 42, budget, storage, Help review gate false); foreign project on token/budget → authz denial and no view/totals; owner unknown id → fixed 404; owner POST Help decision 200 events=1; non-owner 403 / signed-out 401 with store unchanged; real repo review store byte-identical before/after (E1) |

## 6. Confirmed false positives / hypotheses that did NOT reproduce

- Cross-project leakage on token accounting or budget forecast — **none found** (test A2/B3, E1;
  totals/labels/budget ids never crossed projects; only aggregate excluded counts are shown).
- CSRF on Help review POST because it is cookie-auth — **blocked** by the central host/Origin/
  `sec-fetch-site` fence plus the JSON content-type requirement (D2).
- Prototype pollution via JSON body or query — **none**; `__proto__` fields are own keys and rejected
  as unknown; parser allowlists use plain strings/`hasOwnProperty` (A1/B1/C2/D1).
- Path leakage from storage scanner/response — **none** in the response except the documented
  `snapshot.path` (server-owned volume path). Policy roots/notes and file names never appear (C2/C3).
- Protected Kiorly root visited — **never** (C3 spy: no lstat/readdir call under it).
- Scanner follows ordinary symlink entries/roots — **no** (C3); only the directory swap race (F6).
- Unmeasured storage category allowed via preview — **no**, fails closed both explicitly and via
  `invalid-category-usage` (C2).
- Truncated scan admitted as measured — **no**; all caps → `measured:false`, quota null (C4).
- Window DST/month boundary errors — **none** in the 143-zone-instants matrix (B2); existing
  W842 cases also pass.
- Help review `humanAttestation` inferred from session/truthy string — **no**; exact JSON `true`
  required; `"true"`, `1`, false, missing all 400 (D1).
- Help comments changing review status — **no** (D1).
- `--replace` without 0600 backup / symlink hardlink aliases — **no**; backup mode 0600, alias refused (D3).
- Owner check relies only on the central gate — handler rechecks are present on storage
  (`isOwner`), Help (`isOwner`); token/budget handler recheck is `isInstanceOwner(ctx)` and their
  `authorizeProject` cost predicate runs only when a context exists. In auth-configured mode the
  central gate rejects 401/403 before both (E1). A context-less direct call is the documented
  legacy-local owner path; this is a defence-in-depth dependency on always mounting the gate, not
  an observed bypass.
- Token-accounting query `from`/`to` exists — **no**, strict allowlist.
- `bytes` negative/float/exponent/leading-zero/oversize accepted — **no** (C1).
- `/storage/admission` returns an action/token/cleanup — **no** (`actionsAvailable:false`,
  `approvalToken:null`, `cleanupNotOffered:true`, `sideEffects:false`).

## 7. Tests run and results (all local; no network except in-repo loopback IdP)

| Command (abridged) | Result | Evidence |
|---|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/w857-new-surfaces-adversarial-audit.test.js` | **17 tests, 17 pass, 0 fail** | `w857-audit-suite.txt` |
| New suite + 16 relevant existing suites (w833, w834 UI, w842, w844 UI, w845, w847 UI, w853 scanner+api, w841 UI, help-review-api, w852, help-review-promote, w830, w826, w827 UI, w850 default-skipped) | **212 tests, 210 pass, 0 fail, 2 skipped** (W850 opt-in live) | `relevant-existing-tests.txt` |
| `app.test.js`, `v64-auth-route-gate`, `v64-auth-runtime`, `v64-security-matrix`, `v10-w761-owner-only-load-gating` | **47 pass, 0 fail** | `auth-app-regression-tests.txt` |
| `v7-mission-ui.test.js` + live (skipped) | 10 tests, 9 pass, 0 fail, 1 skipped | run log |
| `node scripts/audit/w857-new-surfaces-adversarial-repro.mjs` | **exit 0; 7 findings reproduced** | `repro-output.txt`, `repro-findings.json` |
| `node --check` on new test + repro script | clean | run log |
| `git diff --check` | clean | run log |
| `node scripts/secret-scan.mjs` | **passed: 3982 files, 0 findings** | `secret-scan.txt` |
| real `docs/help/shall-help.v1.json` / `docs/help/review/help-review-state.v1.json` / prep hashes | unchanged (`0258c2a9…`, `ce055f51…`, `0efab6de…`) | `summary.json` |
| `app.js` / product source | **unchanged; no tracked file modified** (`git status` = 5 new untracked files only) | commit diff |

### 7.1 Secret scan / diff check

- `node scripts/secret-scan.mjs` — **passed: 3982 tracked text files, 0 findings** (current tree
  only; run with the 12 new files staged). Raw output: `secret-scan.txt`.
- `git diff --check` / `git diff --cached --check` — clean (no whitespace errors).
- `git status --short` before commit shows only the 12 new audit files:
  `apps/local-runtime/test/w857-new-surfaces-adversarial-audit.test.js`,
  `scripts/audit/w857-new-surfaces-adversarial-repro.mjs`,
  `reports/evidence/new-surfaces-adversarial-audit-r246/` (9 files incl. `secret-scan.txt`),
  `docs/implementation/workstreams/w857-new-surfaces-adversarial-audit.md`.
  No tracked file was modified.

## 8. Limits

- **Audit, not a full penetration test or release verification.** I did not attempt memory-safety,
  browser-engine, dependency/supply-chain, Windows/other-platform packaging, or live-host
  behavioural testing.
- **No live browser/Playwright run.** UI escaping/a11y/mobile were covered only by running the
  existing W834/W844/W847/W841 UI suites and a static read of the token-accounting render block
  (`esc()` on group keys, notes, semantics, labels). w859 owns the UI note; full UI review is theirs.
- **No real host scan with the shipped default policy** (would read real user dirs). F1/F6
  scanner tests use synthetic temp roots; the W850 opt-in default-route E2E was skipped (2 tests).
- **No real Help review decision / source-store write.** All writes went to temp copies; hashes of
  the real source/store/prep are unchanged.
- **Owner/auth model:** the auth-configured matrix uses the in-repo loopback test IdP with
  synthetic accounts; auth-unconfigured legacy mode is the implicit single owner. No external
  network, credentials or spend. No Kiorly.
- **F1 timing is machine-dependent** (21.8–22.2 s for the same case in two runs; Node v24.15.0,
  darwin arm64). The issue is the unbounded work shape, not the exact milliseconds.
- F2's 2^53 write path was reachable via the owner-auth HTTP API on the default local runtime;
  I did not test whether any UI form can produce that value (the outcome-economics UI sends
  numbers; `Number.isInteger(2^53)` is true so a programmatic client can).
- Mission view/UI (W823/W826/W827) and packaged-store (W852) were only re-run as existing suites;
  no new adversarial tests were added for them beyond the auth loopback and Help review tests.
- No push/PR/fetch/`gh`; no pins/R01 edits; no full L4; no product source edit.

## 9. Recommended next actions (for the lead / surface owners)

1. **F1**: add a usage-row/work cap or one-pass scoped aggregation in `budgetForecastApi.js`; add a
   regression test with a large synthetic authority (e.g. 20k rows × 100 budgets) asserting a
   bounded duration or `source.truncated:true`.
2. **F2**: enforce `Number.isSafeInteger` in `outcomeEconomics.nonNegInt`, make `recordUsage`
   atomic (or validate all before insert), and make `tokenAccountingApi` count unreadable rows as
   `invalidRows` rather than 500 the project. Add regression tests for `2^53`, negative, float.
3. **F3**: default the scanner clock independently of numeric `now`; use a monotonic clock and
   treat rollback as stop. Add the numeric-`now` time-budget test.
4. **F4/F5**: tighten `validateReviewStore` field/seq/ISO checks and `loadReviewStore` shape checks.
5. **F6/F7**: fd-relative no-follow traversal for scanner; safe-range check/BigInt arithmetic for
   admission preview sums.
6. The lead should decide whether any of F1–F7 blocks the release claim; my verdict is
   **PASS_WITH_FINDINGS**, not "verified release-ready".
