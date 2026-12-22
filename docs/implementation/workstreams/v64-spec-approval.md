# V6.4 A05 spec APPROVE follow-up — principal-aware approval (w155)

**Worker:** w155-spec-approval · **Branch:** `swarm/v64-spec-approval` · **Worktree:** `.worktrees/worker-155-spec-approval`
**Base:** `0933435` · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-spec-approval`
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real app + real temp SQLite migrations through 0065 + loopback test IdP, two accounts). **Not merged, not pushed; no live Google sign-in or browser E2E claimed.**

## 1. Final behavior

This closes the follow-up named in `docs/implementation/workstreams/v64-isolation-remain.md` §2 item 6 (that document's "APPROVE stays owner-only" note is now stale; it is out of this worker's ownership and was not edited).

| Request | Principal | Authorization check | Recorded `approvedBy` / actor |
|---|---|---|---|
| `POST /api/v1/specs/:id/transition` with body `to: "APPROVE"` | non-owner session | w58 **project `approve`** on the spec row's own `project_id` | verified session `principal.userId` |
| same, `to: "APPROVE"` | instance owner session | unchanged legacy path (project `write` gate + literal `owner` sentinel) | `owner` |
| same, any other `to` | non-owner session | unchanged project `write` | verified session `principal.userId` |
| any request, no auth configured (no `authContext`) | none | unchanged legacy path | legacy body `actor`, default `owner` |

- `AUTHZ_ROLE_ACTIONS` is the source of truth; no role, action, resource type or migration was added. For a project in the caller's own org: `org_owner`, `org_admin`, `engineering_director`, `project_admin`, `reviewer`, `deployment_approver` have `approve`; `engineer` and `observer` do not. `approve` does not imply `write` (a `reviewer` can approve but cannot run later write transitions).
- Explicit share: only a grant whose `actions` list contains `approve` passes. A `read` or `read + write` share is denied and the spec is unchanged; in this fixture those denials classify as `404 authz/not-found` (the outsider has no approve grant). Same-org role without `approve` → `403 authz/forbidden`; missing/foreign project → `404 authz/not-found` via the row's own `project_id` (a body `projectId` cannot retarget the check).
- Attribution: `approved_by` and the new `spec_versions.changed_by` snapshot row store the verified session **`principal.userId`** (the same id already used by `createdBy` and other spec actors). The principal context also carries `principal.accountId`; the account id is not persisted because `approved_by` remains the existing free-text column. `approvedAt` is set as before.
- HTTP never accepts an `approval` field from the request body: the handler deletes any body value and builds the context server-side. A body `actor` continues to be ignored for every session request (existing `specActorForRequest`); for an unconfigured runtime the old body-`actor` behavior and `owner` sentinel are unchanged.

## 2. Service API contract (`packages/shall-product/src/specs.js`)

```js
svc.transition(id, { to, actor = 'owner', note = null, evidence = null, approval = null })
```

`approval` is an optional principal-aware context supplied by the trusted HTTP layer after it has authorized the caller:

```js
{
  allowed: true,
  action: 'approve',
  projectId,   // must equal the specification row's own project_id
  userId,      // must equal `actor`
  accountId,   // optional non-empty string (the handler sends principal.accountId)
}
```

- Without `approval`, only the literal `actor === 'owner'` sentinel can APPROVE (legacy tests unchanged). Any other actor throws `specification approval requires the owner or an authorized project approver` (still matches the old `/requires the owner/` assertion) and writes nothing.
- With `approval`, every field above is checked. Missing/false `allowed`, wrong `action`, wrong `projectId`, missing/empty `userId`, `userId !== actor`, or a non-string/empty `accountId` all throw the same approval error and write nothing.
- On success, `approved_by` and the snapshot `changed_by` are the authorized actor (`userId` for a non-owner; `owner` for the legacy sentinel). Existing approval content gates (`unresolved_decision`, at least one `owner_requested`) and transition checks are unchanged.
- `createMission`, `update`, and all other spec routes are unchanged.

## 3. Files touched (scope only)

- `packages/shall-product/src/specs.js` — `#approvedBy(row, actor, approval)` helper + optional `approval` parameter on `transition`.
- `apps/local-runtime/src/app.js` — spec gate maps non-owner `to: "APPROVE"` to project `approve` (instance owner keeps legacy path), adds `specApprovalForRequest`, and the transition handler strips body `approval` / supplies the server context.
- `packages/shall-product/test/specs.test.js` — one new unit test; all three pre-existing tests preserved.
- `apps/local-runtime/test/v64-spec-approval.test.js` — new, 3 tests (two-account loopback IdP + temp SQLite 0065).
- `apps/local-runtime/test/v64-isolation-remain.test.js` — **Lead-authorized minimal update** of the one old non-owner APPROVE expectation in the smart-specs test (403 → 200 with `approvedBy` = B user id; title/comment adjusted). No other assertion in that file changed.
- `docs/implementation/workstreams/v64-spec-approval.md` — this handoff.

No schema, migration, lockfile, `v3-client`, style, packaging, or other doc edit. `npm ci --ignore-scripts` was run in this worktree to materialize `node_modules`; `package-lock.json` did not change.

## 4. Tests

`apps/local-runtime/test/v64-spec-approval.test.js` — real auth-gated `createApp` on a temp SQLite file migrated through 0065, real loopback test IdP, **two accounts** (A instance owner; B `org_owner` of its own org in the same tenant). B's normalized membership role is switched in-place for the role matrix:

1. **Role matrix + attribution** — B creates 4 specs and moves them to REVIEW (`actor` body value ignored; version `changedBy` = B user). B as `org_owner` approves with forged body `actor: "owner"` + forged body `approval` → still 200, `approvedBy` = B user, DB `approved_by` = B user, last version `changedBy` = B user. Switch B to `org_admin` → APPROVE 200. Switch to `engineer` → write transition/create still work, APPROVE 403 `authz/forbidden` and DB stays REVIEW with null `approved_by`/`approved_at`. Switch to `reviewer` → APPROVE 200, subsequent write transition (PLAN) 403.
2. **Foreign project / shares / owner** — B's APPROVE on A's spec is 404 `authz/not-found` (also when the body names B's own `projectId`). `read` share → GET 200, APPROVE denied + unchanged. `read+write` share → PATCH 200, APPROVE denied + unchanged. `approve`-only share → APPROVE 200 as B user (DB and snapshot recorded). Instance owner spec: REVIEW then APPROVE with body `actor: "agent"` + forged approval → 200, `approvedBy` / snapshot `changedBy` = `owner`.
3. **Legacy unconfigured runtime** — temp SQLite schema_migrations count 65 and `0065_v64_ownership_columns` present; no auth env. Legacy body `actor: "agent"` → 400; body `actor: "u_…"` + forged approval context is discarded → 400 and still REVIEW; legacy `actor: "owner"` → 200 `approvedBy: "owner"` with snapshot `changedBy: "owner"`.

Service unit test (in `specs.test.js`): rejects `null`, `true`, `[]`, `{}`, `allowed:false`, wrong `action`, wrong `projectId`, mismatched `userId`, empty `userId`, empty `accountId`; accepts the valid context and records `approvedBy` / version `changedBy` as the user id. Legacy tests (`actor: 'agent'` → /requires the owner/, default `actor:'owner'` → 200) still pass.

## 5. Verification evidence (this worktree, base `0933435`)

- `node --check packages/shall-product/src/specs.js` / `apps/local-runtime/src/app.js` / `apps/local-runtime/test/v64-spec-approval.test.js` → pass.
- `node --test --test-concurrency=1 packages/shall-product/test/specs.test.js` → **4 tests, 4 pass, 0 fail**.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-spec-approval.test.js` → **3 tests, 3 pass, 0 fail** (~0.7 s).
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-isolation-remain.test.js apps/local-runtime/test/v5-spec-api.test.js` → **9 tests, 9 pass, 0 fail**.
- `npm test` (root, all workspaces, log `/tmp/w155-root-test.log`) → **1882 tests, 1857 pass, 0 fail, 25 skipped**, exit 0 (~60.5 s). Local-runtime block: **929 tests, 906 pass, 0 fail, 23 skipped**. Skips are the pre-existing opt-in live browser/GUI/packaged tests.
- Note for the integrator: the existing `v64-app-bundle-updater` test rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that test-run side effect was reverted with `git restore` and is **not** in the commit.

## 6. Limits / integration notes

- Loopback IdP only; no live Google sign-in, live browser E2E, or real Google token verification was exercised. No client code changed: the existing spec transition button posts the same endpoint, now accepted for an approver role.
- `approved_by` stays a free-text column holding `principal.userId`; it is not a foreign key. `accountId` is part of the authenticated service context but not stored — resolve it via `shall_accounts.user_id` if account-level audit is needed.
- Individual tests cover `org_owner`, `org_admin`, `reviewer`, `engineer`; `engineering_director`, `project_admin`, `deployment_approver` pass by the same `AUTHZ_ROLE_ACTIONS` `approve` action check (not individually exercised).
- No new audit event/table; the existing append-only `spec_versions` snapshot is the change record. No CSRF/rate-limit changes; the existing host/origin + SameSite cookie fence still applies.
- The old `v64-isolation-remain.md` §2 item 6 text ("APPROVE stays owner-only") is superseded by this handoff and was intentionally left untouched (out of scope). The old test's single APPROVE expectation was updated with Lead approval; all other owner-only route assertions are unchanged.
- No merge, rebase, push, or change outside the worktree; the Lead is integrator.
