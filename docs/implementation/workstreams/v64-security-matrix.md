# V6.4 security matrix — adversarial auth / ownership / CSRF / secret probes (w165)

**Worker:** `w165-security-matrix` · **Branch:** `swarm/v64-security-matrix`
**Worktree:** `.worktrees/worker-165-security-matrix` · **Base:** `453a2c4b3edad440660943685215a8474c7abd67`
**Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-security-matrix`
**Status:** BUILT + FIXTURE_TESTED on the swarm branch. **D1 fixed in an approved follow-up** (one
`repairExecutor.js` change, 3-line status mapping; no `app.js` edit). Not merged, not pushed.

**Scope files:**
- initial commit `4e94bdd` — `apps/local-runtime/test/v64-security-matrix.test.js` (NEW, 11 top-level tests,
  33 probe groups, **270 recorded probe assertions**), `reports/evidence/v64-security-matrix-2026-12-22.json`
  (NEW, regenerated after the D1 fix), `docs/implementation/workstreams/v64-security-matrix.md` (this handoff);
- follow-up fix commit — `apps/local-runtime/src/repairExecutor.js` (only: backup-preflight catch now maps
  `repair/backup-conflict` and `repair/backup-too-large` to 409; D1 regression in the matrix + evidence +
  this handoff updated).

Nothing else is in either commit: no `app.js`, package, migration, UI or config change. No new dependency
(worktree-local `npm ci --ignore-scripts` only).

## 1. What was built

One consolidated **adversarial security matrix** over one auth-gated `createApp()`:

- one temp SQLite file, migrations through **`0065_v64_ownership_columns`**;
- one loopback test IdP (`SHALL_AUTH_TEST_IDP=1` + `SHALL_AUTH_TEST_DATA=1`) with **three linked accounts**:
  - **owner** — bootstrap legacy owner linked to Google sub 0,
  - **second** — `org_owner` of its own organization in the **same tenant**,
  - **third** — `org_owner` in a **different tenant** (cross-tenant probes);
- the owner additionally has a share target account in the second account's org (no session needed);
- real routes via `app.request()`; capture/repair/plugin-connection seams injected with temp paths and
  synthetic fixtures only; scheduler disabled; no vendor network and no real credential.

Every probe asserts a fail-closed status (and code where the contract has one) and the test records it in
the evidence ledger. For every refusal group the test also compares **table snapshots** (JSON of the exact
rows) or on-disk bytes before/after to prove **zero state mutation**. The evidence ledger is written only
when `SHALL_SECURITY_MATRIX_EVIDENCE` is set, so a normal test run has no side effect.

### Probe ledger shape (in the evidence JSON)

`groups[]` with per-group probe counts, `probes[]` (id, group, expected, status, code, pass), `defects[]`
(open), `resolvedDefects[]` (D1 fixed), `boundaries[]` (accepted, documented behaviours), `limits[]`, `scan`,
`counts`. The final test fails if any recorded probe failed, an open defect remains, or the matrix is
unexpectedly small.

**Totals from the recorded run after the D1 fix (2026-12-22): 11 tests · 11 pass · 0 fail · 33 groups ·
270/270 probes pass · 0 open defects · 1 resolved low-severity defect (D1) · 2 documented boundaries.**

## 2. Coverage matrix (what each probe group proves)

| Group | Probes | Proved |
|---|---:|---|
| `signedout` | 24 | Every target surface (capture, repairs, emergency, outbox, shares, approvals, specs, devices, auth/sessions, plugin connections, state summary) returns 401 `auth/not-signed-in` with `no-store`; zero rows changed. Migration **preview** is the one documented pre-link 200 (`step:verify-google`, not eligible). |
| `forged-headers` | 13 | 11 caller-supplied identity/role headers (incl. `x-shall-owner-id`, `x-shall-role`, `x-shall-tenant-id`, `x-user-id`, `x-forwarded-email`, `x-ms-client-principal`, `remote-user`) → 400 `principal/self-asserted-identity`, even on a public health request and on share-create; nothing written. |
| `csrf` | 6 | Foreign/`null`/other-port `Origin` → 403; `Sec-Fetch-Site: cross-site` → 403; foreign `Host` → 403; zero pairing rows written. Same-origin + `same-origin` is accepted (201) — the fence is not over-broad. |
| `device-pairing-boundary` | 2 | Documented boundary B1: a signed-in second account presenting the owner's one-time pairing code enrolls a device **owned by the token's user**, cannot list/manage it. Pairing code is the bearer authorization (v64-isolation-families §4.8). |
| `idor-approvals` | 12 | Second account (same tenant) and third tenant cannot list, decide or create on the owner's approval/project; body `requestedBy`/`actor` cannot override — `requested_by` = session user; approval rows byte-identical after refusals. |
| `idor-specs` | 15 | Cross-account/cross-tenant read, export, PATCH, APPROVE transition, mission, create/list in foreign project → 403/404 `authz/*`; spec rows unchanged. |
| `idor-devices` | 9 | Foreign list excludes the owner device; heartbeat/revoke → 403/404 `authz/*`; device row unchanged. |
| `idor-sessions` | 7 | Own-only session list; second/third cannot revoke an owner session (404 `session/not-found`, session row still unrevoked, `/auth/me` still 200); owner revokes own session → 401; idle-expired session → 401. |
| `capture-authz` | 24 | Second/third account cannot get/consent/cancel/permission-request/dispatch/audit an owner preview or list the owner workspace (404, no existence oracle); audit table and preview state unchanged. |
| `capture-overrides` | 10 | Body `roots` → 400 `capture/invalid-request`; outside-root selection → `capture/path-outside-roots`; `..` traversal refused; in-root symlink to outside → `capture/path-escape`; foreign workspace repo not a root; literal `userInitiated:true` required; foreign screenshot origin → `capture/origin-not-allowed`; body `allowedOrigins` rejected; `image.dataUrl` rejected (`capture/invalid-image`); allowlisted origin works; temp file bytes unchanged. |
| `capture-bounds` | 1 | >2 MiB capture body → 413 `capture/body-too-large`. |
| `share-delegate` | 4 | Owner grants workspace `['read','share']`; `createdBy` is the session account even with body `actorAccountId`/`createdBy`; delegate may list and see it in `/shares/mine`; third tenant does not. |
| `share-escalation` | 14 | Delegate (read+share only) trying to mint `write`/`execute`/`delete`/`approve`/`cost` or supersets → 403 `shares/forbidden`, zero shares/audit rows; delegate may grant only `read` (an action it holds); unshared resource list/create → 403/404; cross-tenant target → 403/404; the third tenant cannot list/create on owner resource. |
| `share-revoke` | 4 | Revoke is immediate: delegate loses share authority and workspace read, cannot create again; role row has `revoked_at`. |
| `outbox-isolation` | 11 | Second/third account list/events exclude owner commandId; resolve/attachment-progress → 404 `outbox/not-found`; enqueue into owner project → 403/404; owner row state+payload unchanged. |
| `outbox-body` | 13 | Unknown `actor`/`ownerId` → 400; payload `commandId`/`projectId` mismatches → 400; 6 credential-shaped keys and a URL secret value → 400 `outbox/secret-rejected` (sentinel never echoed, only JSON path); 70 KiB payload → 413 `outbox/payload-too-large`; >512 KiB body → 413 `outbox/body-too-large`; zero rows. |
| `outbox-replay` | 3 | Same body → 200 duplicate; same commandId + different text → 409 conflict (1 row); a second account reusing the same commandId gets its own entry (documented B2 per-account namespace). |
| `outbox-flush` | 5 | Second account flush creates only its own prompt; owner entry stays pending; owner flush creates exactly one prompt; second flush is a no-op; events carry no prompt text/secrets; scope filter hides inaccessible entry. |
| `migration-preview` | 3 | Foreign Origin → 403; no-ticket preview → 200 `verify-google`, `eligible:false`; verified preview `writes:false`; all-table snapshot identical before/after. |
| `migration-proof` | 7 | Missing Origin → 403 `migration/origin-required`; foreign Origin → 403; no ticket → 409 `identity/verification-required`; valid issue → 201, **only SHA-256 hash stored**; proof token is not a session cookie and not a Bearer (401); ticket cookie alone is not a session (401); no session row / proof consumption. |
| `migration-link-gates` | 8 | Missing/string confirm → 400; missing Origin → 403; foreign Origin → 403; `Sec-Fetch-Site: same-site` → 403; no proof → 400; no ticket → 409; another account's session cookie with no ticket → 409; zero claims/identities and proof not consumed. |
| `migration-cross-account` | 4 | A second verified identity that is already linked elsewhere previews `eligible:false` and link → 409 `identity/collision`, zero writes; non-owner `migration/status` and `rollback` → 403 `migration/owner-required`. |
| `migration-link` | 5 | Valid link → 200, `signedIn:false`, **no session cookie**, no owner session row, proof consumed; identical replay → 200 `idempotent:true` same claim, all-table snapshot identical; owner sign-in then status 200 (no proof/ticket/client secret in the body); other account still 403. |
| `provider-callback` | 10 | Cross-account / cross-tenant presenting owner state → 403 `authz/forbidden`, verifier not called, vault empty; state without cookie → 401; state + wrong binding cookie → 401; wrong state → 400 `state_mismatch`; wrong provider → 409 `provider_mismatch`; owner's pending attempt survives and completes with the binding cookie only (no Strict session) → 200; response never echoes token/binding/state; replay → 409 `attempt_replayed`, verifier called once, vault size 1. |
| `provider-idor` | 9 | Second/third list never contains owner connection; disconnect/default → 404; begin in owner workspace → 403/404; owner connection/vault unchanged; body `userKey`/`ownerId` override on begin is ignored — scope user is the session user. |
| `repair-authz` | 7 | Owner preview 200 (plan `preview`, 64-hex fingerprint); preview never creates the audit DB; second/third preview/apply/audit → 403 `authz/route-not-wired`; no bytes changed, no audit DB. |
| `repair-toctou` | 3 | Changed file mtime after preview + old fingerprint apply → 409 `repair/plan-stale`, no bytes changed; missing confirm → 400 `repair/confirmation-required`; forged fingerprint → 409. |
| `repair-unsafe` | 5 | Unexpected file in log root → plan `refused` (`not-allowlisted-log`); symlink escape in cache root → plan `refused` (`symlink-escape`), refused apply 409, outside target untouched, symlink remains; >64 KiB body → 413 `repair/body-too-large`; non-object body → 400. |
| `repair-backup-conflict` | 2 | Pre-existing deterministic backup path → **409 `repair/backup-conflict`** (D1 regression, documented status) and **fail closed with zero mutation** (every target/backup byte-identical). |
| `emergency-idor` | 22 | Second/third cannot get/effects/audit a stop (404 `emergency/not-found`), cannot reconcile/confirm/acknowledge/resume it (403/404 `emergency/*`), list/aggregates exclude it, create on the owner workspace denied; emergency tables unchanged. |
| `emergency-idempotency` | 6 | First idempotent stop 201; replay 200 `idempotent:true`, same stopId, no extra row/event; same key + different control → 409 `emergency/idempotency-conflict`; header/body mismatch → 400; the same key is per actor (second account gets its own row) and body `requestedBy`/`actorAccountId` cannot override; third tenant sees zero stops. |
| `emergency-bounds` | 1 | >128 KiB emergency body → 413. |
| `secret-scan` | 1 | 12 error-response samples (401/403/400/413/409) never contain the three session tokens, client secret or a submitted outbox secret; no stack traces / absolute host paths; all table/audit rows contain no raw session token/client secret; 6 on-disk files scanned, 0 findings; outbox secret sentinel never persisted. |

## 3. Defect found and fixed (D1, approved follow-up)

**D1 — low severity — `repair/backup-conflict` was returned as HTTP 500 instead of the documented HTTP 409.**
**Status: FIXED** in the follow-up commit on this branch (only `apps/local-runtime/src/repairExecutor.js`).

- **Contract:** `docs/implementation/workstreams/v64-repair-api.md` §1 status table lists
  **409 `repair/backup-conflict`** and **409 `repair/backup-too-large`**.
- **Observed before the fix:** `POST /api/v1/repairs/apply` with an existing deterministic backup file →
  **HTTP 500**, body `{ok:false, code:"repair/backup-conflict", ...}`; the refusal already did not mutate
  anything.
- **Fix:** the backup-preflight catch in `repairExecutor.js` changed from
  `refuse(code, code === 'repair/precondition-changed' ? 409 : 500)` to a `conflictRefusal` covering
  `repair/precondition-changed`, `repair/backup-conflict` and `repair/backup-too-large` → **409**; every
  other `repair/*` code still maps to 500. No other behaviour changed; the refusal paths are unchanged and
  still run before any target mutation.
- **Regression probe (in the matrix):** `repair:backup-conflict-is-documented-409` now **strictly expects
  409 `repair/backup-conflict`** plus byte-identical targets/backup. Before the fix the probe accepted
  409/500 and recorded D1 in `defects[]`; after the fix it is a hard assertion and `resolvedDefects[]`
  records D1 as FIXED (evidence counts: defects 0, resolvedDefects 1).
- **Exact reproduction** (all in temp roots, owner session):
  1. Make one expired cache entry under `repairRoots.cacheDir` (old mtime).
  2. `POST /api/v1/repairs/preview` → 200, `fingerprint`, `plan.actions[kind=prune-cache].backup.relativePath`.
  3. Create that expected backup path under `repairRoots.backupDir` (`repairs/<key12>/<name>.bak`).
  4. `POST /api/v1/repairs/apply` `{planFingerprint: fingerprint, confirm: true, confirmedBy: "matrix"}` → 409.
- **Impact of the original defect:** a client-visible precondition conflict was reported as an internal
  error (generic retry/failure UX, misleading metrics). No filesystem state changes, no data loss, no auth
  bypass.
- **Note (not in the approved D1 change):** the same catch still maps `repair/action-not-allowed` (e.g. an
  unsafe backup path) to 500, while the §1 table also lists that code under 409. It is not reached by this
  matrix; it is reported here as an observation only, not changed.

### Accepted, documented boundaries (not defects; recorded as B1/B2)

- **B1 — device pairing code is a bearer credential.** `/api/v1/devices/enroll` accepts any signed-in
  session when a valid one-time pairing code is presented; the code decides `devices.user_id`. A second
  account holding the owner's code creates a device owned by the owner and cannot list/manage it
  (v64-isolation-families §4.8).
- **B2 — outbox commandId is per-account.** The same commandId in another account's outbox store is an
  independent entry (partitioned SQLite store); it never conflicts with or touches the owner's entry
  (v64-outbox-wire §1.2).

## 4. Commands and evidence

Environment: Node v24.15.0, macOS arm64. Worktree-local deps via `npm ci --ignore-scripts --no-audit --no-fund`.

```bash
# 1) the matrix (11 tests; writes the evidence JSON only when requested)
SHALL_SECURITY_MATRIX_EVIDENCE=reports/evidence/v64-security-matrix-2026-12-22.json \
  node --test --test-concurrency=1 apps/local-runtime/test/v64-security-matrix.test.js
# tests 11 · pass 11 · fail 0 · skipped 0 · 33 groups · 270/270 probes · 0 open defects (D1 fixed)

# 2) full local-runtime suite (re-run after the D1 fix; log /tmp/w165-local-runtime-after-fix.log)
cd apps/local-runtime && npm test
# tests 959 · pass 936 · fail 0 · skipped 23 · exit 0 (≈63 s)

# 3) root workspace suite
cd ../.. && npm test
# 26 workspace summaries · tests 1912 · pass 1887 · fail 0 · skipped 25 · exit 0
# (pre-fix log /tmp/w165-root-npm-test.log; post-fix re-run /tmp/w165-root-npm-test-after-fix.log — same totals; transient evidence-file side effects were restored before commit)

# 4) housekeeping
node --check apps/local-runtime/test/v64-security-matrix.test.js
git diff --check
```

The evidence file is a direct dump of the in-test ledger (startedAt/finishedAt, node, environment,
groups, 270 probes, open defects, resolved defects, boundaries, limits, scan, counts). No claim in this handoff is inferred: every
number is in `reports/evidence/v64-security-matrix-2026-12-22.json`.

## 5. Limits / honest non-claims

- **Loopback test IdP only** (multi-signal test mode, synthetic temp data). No live Google sign-in, no real
  account, no vendor network; `SHALL_AUTH_TEST_DATA=1` is required by the existing test-mode gate.
- **In-process Hono `app.request()`**, not a live TCP/TLS browser session. No TLS proxy, `SHALL_API_TOKEN`
  deployment or `SHALL_TRUSTED_ORIGINS` configuration is exercised here (existing tests cover those).
- **Surface-scoped matrix, not a complete audit.** Representative cross-account/tenant, CSRF and body
  override probes per listed family; it does not enumerate every route × action × resource combination.
  Some route families already have their own exhaustive isolation suites (`v64-isolation-families`,
  `v64-owner-breadth`, `v64-simname-isolation`, per-surface tests); this matrix re-checks the security
  boundary critical paths plus the named adversarial angles.
- **No generic rate limiter** exists; the matrix tests the per-route body caps and existing TTL/attempt
  bounds only. A rate-limit claim would be false.
- **No hostile-OS-actor concurrency/TOCTOU proof.** Only scripted stale-plan and symlink scenarios are run.
- **In-memory capture/plugin-connection state** is exercised in one process; restart persistence is out of
  scope.
- **Session snapshots exclude `shall_account_sessions.last_seen_at` churn** caused by the normal
  `resolveSession` touch; session probe assertions compare the specific `revoked_at`/validity outcome and
  `/auth/me` responses rather than whole-session-row snapshots.
- Migration link is a **pre-session capability flow**: possession of the valid in-memory ticket cookie +
  the one-time owner proof + same-origin + confirm is the authorization, independent of any session
  cookie. The tests prove that proof/ticket alone never authenticate, every gate is required, collisions
  fail closed, and a second account's session grants nothing on status/rollback.
- One low-severity defect (D1, status mapping) was found and **fixed** in the approved follow-up; absence of
  other findings is scoped to these probes and this branch.
- No real owner profile path was read or written. Repair fixtures live under
  `mkdtempSync(tmpdir()/shall-v64-security-matrix-*)` and are removed in `finally`.

## 6. Verification record + integration notes

- Final matrix run: **11/11 pass**, 270/270 probes, 0 failed probes (evidence `counts`).
- Full local-runtime suite (`cd apps/local-runtime && npm test`, re-run after the D1 fix, exit 0): **959 tests · 936 pass · 0 fail · 23 skipped** (log /tmp/w165-local-runtime-after-fix.log).
- Full root `npm test` (all workspaces, re-run after the D1 fix, exit 0): **26 workspace summaries · 1912 tests · 1887 pass · 0 fail · 25 skipped** (log /tmp/w165-root-npm-test-after-fix.log).
- `npm run secret-scan`: passed 1099 tracked text files, 0 findings (pre-commit count; re-run after staging).
- Worktree state before each commit: only the scoped files (plus the transient test side-effect on an
  unrelated evidence file `reports/evidence/v64-app-bundle-updater-2026-12-22.json`, restored with
  `git checkout --` before committing).
- **Integration:** nothing to merge except the new test + evidence + this handoff (no shared-file edits,
  no conflicts expected). Lead owns merge/reporting.
- **Follow-up done:** D1 fixed (409 mapping, regression probe in the matrix, evidence/handoff updated).
  Remaining optional follow-ups: capture/plugin-connection restart-state coverage and a real-socket/browser
  CSRF pass.

### Root suite record

- Command: `npm test` from the worktree root (pre-fix log `/tmp/w165-root-npm-test.log`; post-fix rerun `/tmp/w165-root-npm-test-after-fix.log`, same totals).
- Result: **exit 0 · 26 workspace summaries · tests 1912 · pass 1887 · fail 0 · cancelled 0 · skipped 25 · todo 0**.
- A pre-existing full-suite side effect rewrote the timestamps of
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored (`git checkout --`) and is
  **not** part of this commit.
