# V10 R05 / P0-12 — synthetic runtime journey (independent validation)

> **Status:** BUILT · INDEPENDENT_FIXTURE_TESTED — opt-in synthetic-only HTTP journey. **FINDINGS OPEN: SW-357/F1 (high), F2 (medium), F3 (low). NOT a qualification pass.**
> **Branch:** `swarm/v10-r05-synthetic-runtime-journey` · **Base:** `3a7e7bd0c4bf519877eb960c6becfb89f75548b4`
> **Worktree:** `.worktrees/worker-357-runtime-journey` · **Task:** `SW-357/R05/P0-12`
> **Timeline:** tree `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Directive anchors read:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 R05
(controlled failures in disposable fixtures, negative controls mandatory, prior stress evidence
stale), `docs/implementation/workstreams/v10-r05-fault-lab.md`,
`docs/implementation/workstreams/v10-qa01-evidence-gate.md`,
`docs/implementation/workstreams/v10-qa01-lifecycle-evidence-adapter.md`,
`docs/implementation/workstreams/v10-r07-verification-dossier.md`,
`docs/implementation/workstreams/v10-r04-permission-rehearsal.md`,
`docs/implementation/workstreams/v7-boundary-sink-remote.md` (w346 bootstrap limitation),
`apps/local-runtime/src/app.js` (auth gate, routes, readiness, v7 boundary wiring),
`packages/shall-product/src/emergencyControl.js`, `boundarySinks.js`,
`packages/shall-product/src/evidenceGate.js`, `verificationDossier.js`, `faultLab.js`,
`permissionRehearsal.js`, `ownerReadinessReport.js` and the existing v64/v10 auth, emergency,
help, goals and queue tests. No real Kiorly, real owner profile, real Google account, credential,
patient or private project data was accessed.

**Evidence label:** BUILT · INDEPENDENT_FIXTURE_TESTED — a real local HTTP listener, auth
cookies/redirects, migrations and temp SQLite only. **SYNTHETIC ONLY.** No source file was
edited by this workstream; only the three NEW files below were added.

---

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-synthetic-runtime-journey.test.js` | **NEW** — opt-in (`SHALL_V10_RUNTIME_JOURNEY=1`, default skip) real-HTTP synthetic journey test; writes the evidence JSON when `SHALL_V10_RUNTIME_JOURNEY_EVIDENCE` is set. |
| `docs/implementation/workstreams/v10-r05-synthetic-runtime-journey.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-synthetic-runtime-journey-2026-12-23.json` | **NEW** — test-generated evidence plus post-run suite/secret-scan verification fields. |

**No existing file was modified.** No `app.js`, route, store/migration, UI client, scheduler,
provider, policy, existing test or package manifest was touched. `node_modules` was copied from the
repository root only to run the suites and is git-ignored (untracked). No merge, rebase, push or
edit outside this worktree.

**Opt-in gate / run command** (from the worktree root):

```bash
SHALL_V10_RUNTIME_JOURNEY=1 \
SHALL_V10_RUNTIME_JOURNEY_EVIDENCE=reports/evidence/v10-r05-synthetic-runtime-journey-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-r05-synthetic-runtime-journey.test.js
```

Without `SHALL_V10_RUNTIME_JOURNEY=1` the test is skipped honestly (1 skipped) and writes no
evidence. No browser/Playwright is used, so there is no browser dependency or browser-slow gate.

---

## 2. Harness — what is real vs synthetic

| Element | What this journey uses |
|---|---|
| Runtime | Real `createApp()` from `apps/local-runtime/src/app.js`, all SQLite migrations applied on a **temp SQLite file** and a **temp `dataDir`**, `autoStartScheduler:false`. |
| HTTP | Real `@hono/node-server` loopback listener on `127.0.0.1:<dynamic port>`; Node `fetch()` with manual `Set-Cookie` → `Cookie` handling, real 302 redirects and JSON bodies. Not `app.request()` for the journey phase. |
| Identity | Gated `startLoopbackTestIdentityProvider` on `127.0.0.1` only. Owner identity is linked to the bootstrap owner by the explicit migration service + test-only verifier, then signed in via real `/api/v1/auth/google/start` → loopback IdP authorize (test_user=0) → `/api/v1/auth/google/callback` → `shall_web_session` cookie. A second verified account (test_user=1) is an org owner of its own invented org/workspace, **not** the instance owner. Real Google was never contacted. |
| Repo | Temp synthetic git repo (`README.md`, `journey.txt`, `package.json`, one commit), imported through `POST /api/v1/projects {repoPath}`. No real project/repo read/write. |
| Owner data | Synthetic owner email/name (`w357-owner@example.invalid`, "W357 Synthetic Owner") set before boot; every workspace/project/goal/prompt/proposal name is prefixed W357 and invented. |
| Scheduler | **Not started.** No provider/model call, no paid call, no tool execution. `pause`/`resume` proof uses a rolled-back SQLite transaction for the claim check. |
| Facade | Phase A default OFF; Phase B reopens the same DB with `SHALL_V7_BOUNDARY_FACADE=1`; Phase C is a separate fresh temp DB with `SHALL_V7_BOUNDARY_FACADE=1` (w346 limitation recheck). |
| Cleanup | 3 servers stopped, 2 loopback IdPs closed, 3 databases closed, 2 temp roots removed (recorded in `cleanup`). |

Secrets/data hygiene checked at the end: every text column of every table was scanned (178 tables
on the OFF DB) for the owner/non-owner session tokens, both auth-binding values and the test client
secret — **0 hits**; the session row stores a 64-hex token hash only. The evidence object and the
file on disk were also scanned for those values — 0 hits. Every path under test is under `tmpdir()`.

---

## 3. The coherent synthetic owner journey (11 recorded steps)

| # | Step | Observed result (evidence: `journey[]`) |
|---|---|---|
| 1 | Owner sign-in / profile | Loopback IdP OAuth start→authorize→callback 302 with HttpOnly/SameSite=Strict session cookie; `/api/v1/auth/me` = signedIn true, `isInstanceOwner:true`, `principal.userId` = bootstrap owner, identity provider google/subject match; `/api/v1/auth/sessions` lists one tail-only session. |
| 2 | Facade OFF + workspace/project | `/api/v1/v7/boundary/status` → signed-out 401; owner `enabled:false, flagEnabled:false`. `POST /api/v1/workspaces` 201, `POST /api/v1/projects` from temp repo 201, repository recorded; reads confirm both. A second project was created in the bootstrap default workspace. |
| 3 | Goal + queued prompt / queue read | `POST /api/v1/goals` 201 draft; `POST /api/v1/prompts` 201 status `queued`; `GET /api/v1/prompts?projectId=` lists it and counts queued=1; `GET /api/v1/prompts/:id` shows `steps:["Queued"]`, blockedReasons=[]; `/api/v1/prompts/:id/events` was **empty before** `POST .../criteria` and returned one `scope_baseline` event after. Goal history has 1 revision + `created` event; integrity `ok:true`. |
| 4 | Pause workspace + barrier | `POST /api/v1/emergency/stops {control:"pause_workspace", scopeId}` → 201, `status:"confirmed"`, active, workspace freeze scope, `queued_preserved` effect. Prompt still queued + `blockedReasons` has `{code:"dispatch_frozen", control:"pause_workspace"}`. Direct SQLite `UPDATE prompt_runs SET status='running'` throws **`emergency dispatch frozen`**; `POST /api/v1/goals/:id/activate` → 400 `emergency goal dispatch frozen`. |
| 5 | Resume | `POST /api/v1/emergency/stops/:id/resume` → 200 `status:"resumed"`, active false, resumedAt set; prompt still queued, blockedReasons=[]; a rolled-back `queued→running` update then succeeds (changes=1, rollback); goal activate → 200 state active; stop audit now has `requested → dispatch_frozen → confirmed → resumed`. |
| 6 | Permission proposal + budget observation | `POST /api/v1/prompts` mode=execute + permissionMode=manual → 201 `waiting`, `approvalRequired:true`, `proposalId`; pending proposal list/read; owner `POST /api/v1/permission-proposals/:id/decide {decision:"approve_once"}` → 200 `approved`, promptStatus `queued`; prompt steps include "Manual approval required / Saved to backlog / Manual proposal approved once"; permissions audit has `manual_proposal_created` + `manual_proposal_approved`. `GET /api/v1/v7/budget` → 200 revision 0, snapshot complete true, totals all zero (no spend recorded). |
| 7 | Owner-only help | `/api/v1/help/status` 200 readOnly/noAction/writes:false/network:false (but `reviewed:false, coverageStatus:"red", releaseReady:false, pendingReview:18`); `/api/v1/help/search?q=restore%20backup&locale=en&limit=3` 200 total 14 / returned 3; top slug `backup-restore` article 200. |
| 8 | Health + readiness | `/api/v1/health` 200 `status:"ok"`, app/version; `/api/v1/readiness` 200 ready true, 67 migrations; `/api/v1/v7/readiness` 200 `supervisedReady:true`, **`unattendedAllowed:false`**, `unattendedReasonCode:"required_controls_disabled"`, all seven enforcement flags Disabled. |
| 9 | Non-owner + signed-out denial | Verified non-instance-owner account (own org/workspace, `isInstanceOwner:false`) signs in via loopback IdP; owner workspace/projects not listed; `state/summary` projects 0. **10** owner-resource mutations/reads → 404 authz/not-found or 403 (`help` 403 authz/forbidden, boundary status 403 authz/route-not-wired, pause workspace 404 emergency/forbidden). Table counts for prompt_runs/goals/projects/workspaces/emergency_stops/permission_proposals **unchanged**. Signed-out prompts/goals/help/state → 401 auth/not-signed-in. |
| 10 | No real data / secrets | 178 tables' text columns scanned for both session tokens, both binding values, test client secret → 0 hits; session token stored hash-only; synthetic owner email/name observed in `state/summary`; health dataDir under tmpdir. Evidence self-scan (object + file on disk) → 0 token/secret hits. |
| 11 | Facade ON (fresh + reopened) | **SW-357/F1 reproduced** — details in §4.1. Reopened same DB: `bootstrap.created:false`, `bootstrap.workspaceId` absent, boundary enabled true, policy/spending/egress true, previous workspace and projects (named + default workspace) readable, `POST /workspaces` **403 project_missing**. Fresh DB ON: boundary enabled true, default workspace exists, `POST /workspaces` **403 project_missing**, `POST /projects` in default workspace **201**, then `POST /workspaces` **201**, then `POST /projects` **201**. |

---

## 4. Findings — severity and remedy

### 4.1 SW-357/F1 — **High** — `SHALL_V7_BOUNDARY_FACADE=1`: `workspace_create` fails `project_missing` on a fresh DB **and after reopening the same DB**

**Status:** OPEN, reproduced on base `3a7e7bd` (w355 fix not in this base; the lead said not to wait).

**Reproduced exactly (lead's specific prior finding):**

1. **Fresh DB, default workspace/org, signed-in owner, zero projects** → `POST /api/v1/workspaces {organizationId,name}` → **403**:
   `{ code:"project_missing", executionBoundary:{ kind:"workspace_create", allowed:false, decision:"deny" } }`.
   Root cause: `boundarySinks.gate` looks up a project in `defaultWorkspaceId=bootstrap.workspaceId`; with
   zero projects `evaluationProjectId=null`; `executionPolicy` adds `project_missing` for this
   non-govern category. w346's `v7-boundary-sink-remote.md` already documented this bootstrap limitation.
2. **`POST /api/v1/projects` is intentionally not gated** → creating a project in the bootstrap
   default workspace returns **201**.
3. Retrying `POST /api/v1/workspaces` after that project exists returns **201**; project creation in
   the new workspace then **201**. **That is the working interim workaround.**
4. **Second facet found by this validation:** reopening the SAME temp DB with the facade ON
   (`bootstrap.created=false`) leaves `bootstrap.workspaceId` absent, so the sink gets
   `defaultWorkspaceId=undefined` and `POST /api/v1/workspaces` **still returns 403 project_missing**
   even though projects exist in both the bootstrap default workspace and a named workspace. The
   workaround from (2) does not help until the flag is turned OFF for a bootstrap boot / the fix lands.

**Expected:** facade ON must allow the bootstrap owner to create a workspace on a fresh instance and
after restart, or classify workspace bootstrap as `govern`, without depending on a project that
cannot exist yet or on in-memory bootstrap ids that vanish on reopen.

**Remedy:** w355/owning worker — give `workspace_create` a valid project/govern scope (pass a resolved
project/persisted default workspace, or mark workspace bootstrap as `govern`) and persist/resolve the
default workspace across restart; add fresh-DB and reopen facade-ON regression tests. Keep
`SHALL_V7_BOUNDARY_FACADE` **default OFF** until fixed. Interim workaround while ON on a fresh DB:
create a project in the bootstrap default workspace first (ungated), then create workspaces; after
reopen the workaround still fails — restart with the flag OFF or wait for the fix.

### 4.2 SW-357/F2 — **Medium** — pure qualification cores are not auto-run / not wired

A source scan of `apps/local-runtime/src/app.js`, `server.js` and `v3-client.js` finds **no import**
of `evidenceGate`, `verificationDossier`, `faultLab`, `permissionRehearsal` or
`ownerReadinessReport`. `lifecycleEvidenceAdapter.js` imports `evidenceGate`, but no runtime module
imports the adapter (only tests do). The journey produced HTTP receipts only: **no sealed plan, no
candidate-bound evidence, no independent review/attestation, no negative-control evaluation, no
dossier report**. Promise sizes read from the pure modules: evidenceGate 10 domains / 7 binding
fields / pass|blocked; verificationDossier 10 areas / NO-GO|LIMITED|GO; faultLab 9 scenarios / 31
critical criteria / 9 invariants; permissionRehearsal 68 scenarios; ownerReadinessReport
NO-GO|LIMITED|GO.

**Remedy:** a separately scoped wiring task must bind adapters/cores to lifecycle/runtime receipts and
independently validate on the exact candidate. Until then keep QA-01/R04/R05/R07 and release status
Deferred/LIMITED; **do not call this journey a qualification pass.** See §5 for the full table.

### 4.3 SW-357/F3 — **Low** — `GET /api/v1/prompts/:id/events` is progress-scope events only

For a freshly queued prompt, `GET /api/v1/prompts/:id` has `steps:[{label:"Queued",...}]` while
`GET /api/v1/prompts/:id/events` returns `{events:[]}`. After `POST /api/v1/prompts/:id/criteria`
that endpoint returns one `scope_baseline` progress event. It is not a unified queue/audit trail;
queue receipts come from `prompt.steps` (`steps_json`). No blocking behaviour.

**Remedy:** document the endpoint's scope (or add a unified prompt event trail) and have journey/
report readers use `prompt.steps` for queue steps. Not a release blocker.

---

## 5. Actual vs promised (pure modules) — no overclaiming

| Area | Pure/original promise | What this journey actually produced | Verdict |
|---|---|---|---|
| Owner/non-owner via loopback IdP over real HTTP | V6.4 auth runtime: OAuth-PKCE state/nonce, HttpOnly/SameSite session, role checks, owner-only help | Owner signed in (`isInstanceOwner:true`); second verified account (`isInstanceOwner:false`, own org); 10 owner reads/mutations denied 403/404; signed-out 401; help owner 200 / non-owner 403; counts unchanged | **MATCHES** (synthetic loopback only) |
| Workspace/project bootstrap, facade OFF | V7.1 P0-02 boundary facade default OFF; existing flows unchanged | boundary status enabled=false; POST workspace 201; POST project 201 with temp repo import | **MATCHES** |
| Facade ON fresh DB workspace bootstrap | Facade workspace_create sink + w346 doc | **403 project_missing** before any project; ungated POST project 201 then workspace 201; reopen still 403 | **GAP — SW-357/F1 (high)** |
| Pause workspace / barrier / resume | EmergencyControlService + SQLite dispatch triggers | queued preserved; `blockedReasons` dispatch_frozen; claim trigger throws; goal activate 400; resume 200; rolled-back claim allowed; audit events | **MATCHES** for this one pause path only |
| Manual permission proposal | V6 permissions: approve-once no automatic/paid fallback | waiting → pending proposal → owner approve_once → approved + prompt queued; audit events; no dispatch | **MATCHES** (synthetic, one proposal) |
| R05 faultLab (9 scenarios × 31 critical criteria) | package `faultLab.js` (pure) | Only pause_workspace barrier exercised. No process loss/network/disk/timeout/model exhaustion/duplicate/stalled tool/partial backup/concurrent control fault injected; no faultLab plan/negative control/report; not imported by runtime | **GAP — not auto-run; R05 NOT COMPLETE** |
| QA-01/P0-08 evidenceGate | package `evidenceGate.js` + `lifecycleEvidenceAdapter.js` (pure): sealed predeclaration, exact 7-field binding, independent review, mandatory negative controls, pass only at zero blockers | No plan/evidence/review/report evaluated; adapter exists but is not imported by runtime; app/server/client import neither | **GAP — not wired; no QA-01 pass claim** |
| R07 verificationDossier | package `verificationDossier.js` (pure): 10 areas, candidate hash binding, independent attestation, prior-finding recheck, NO-GO/LIMITED/GO | No dossier plan/evaluation/attestation/candidate hash binding; not imported; no independent review occurred (one worker only) | **GAP — R07 remains Deferred** |
| R04 permissionRehearsal | package `permissionRehearsal.js`: 68 scenarios, live evidence + scoped authorization + receipts + detected negative controls | One synthetic approve_once proposal; no rehearsal plan/authorization/report/negative-control matrix; not imported | **GAP — not a live rehearsal** |
| Owner readiness / unattended | `ownerReadinessReport.js` (pure) + `/api/v1/v7/readiness` | v7 readiness `supervisedReady:true` but `unattendedAllowed:false`, `required_controls_disabled`; no owner readiness report composed; not imported | **LIMITED — supervised synthetic only** |
| Help Center | V10 help runtime: owner-only read-only offline search; unreviewed coverage stays red | search 14 results/top article 200; reads owner only; status `reviewed:false, coverageStatus:"red", releaseReady:false, pendingReview:18` | **MATCHES for access/function; content NOT review-ready** |

---

## 6. Verification

| Check | Result |
|---|---|
| Opt-in focused: `SHALL_V10_RUNTIME_JOURNEY=1 SHALL_V10_RUNTIME_JOURNEY_EVIDENCE=reports/evidence/v10-r05-synthetic-runtime-journey-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-r05-synthetic-runtime-journey.test.js` | **1 pass / 0 fail** (exit 0) — all 11 journey steps + F1 facet (a)/(b) reproduced |
| Default gate off: `node --test apps/local-runtime/test/v10-r05-synthetic-runtime-journey.test.js` | **1 skipped / 0 fail** (no evidence written) |
| Full repository suite: `npm test` (gate OFF, new test skipped) | **exit 0 · 26 workspaces · 3568 tests · 3512 pass · 0 fail · 56 skipped · 0 cancelled** |
| Secret scan: `npm run secret-scan` | **exit 0 · 1601 text files · 0 findings** (current tree includes the three new files) |
| Scoped diff | only the three NEW files; no source edits |

**Focused run note:** the opt-in journey passed 1/1 in ~2–11s across runs (first clean run ~10.7s).
It writes the evidence JSON only when `SHALL_V10_RUNTIME_JOURNEY_EVIDENCE`
is set. `npm test` with the gate unset lists the new test as skipped (1), as required. One tracked
generated evidence file (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`) was modified by its
own suite test during the full run; it was restored to HEAD and is not part of this workstream.

Focused evidence is `reports/evidence/v10-r05-synthetic-runtime-journey-2026-12-23.json`; the full-suite
and secret-scan fields there are added after the run. The test itself is opt-in and writes its
evidence only when the gate + evidence env are set.

---

## 7. Limits / what this is NOT

- **Synthetic-only independent validation on base `3a7e7bd`.** One temp SQLite DB, temp dataDir,
  temp synthetic git repo, loopback test IdP; no real Google, provider/model call, paid call,
  external network or real owner data. Owner and non-owner are invented accounts.
- **No dispatch.** `autoStartScheduler:false`; the "claim allowed after resume" proof is a
  rolled-back SQLite UPDATE, not a real execution. `state/summary` still shows zero projects for the
  non-owner and the budget ledger stays zero-entry/complete.
- **No browser/Playwright/UI run.** This is API/HTTP-only; UI wiring is covered by other suites.
- **R05 is not complete.** Only pause_workspace + queue preserved + barrier + resume was exercised.
  The 9-scenario/31-criterion faultLab catalog and its mandatory negative controls were not run.
- **R04/R07/QA-01/R08 are not complete.** The pure modules are not wired/auto-run; no sealed plan,
  candidate binding, independent attestation/review, negative control or dossier report exists.
  This validation does not claim a GO/LIMITED verdict for any scope.
- **R05/F1 is recorded, not fixed.** w355's fix is not in this base; the flag remains default OFF.
  This workstream did not wait for or pull any other branch.
- **Audit semantics.** `/api/v1/prompts/:id/events` is progress-scope events, not a queue event
  trail (F3); queue steps come from `prompt.steps`. Auth/stop/permission/goal receipts were read.
- **Unattended is false.** v7 readiness `unattendedAllowed:false / required_controls_disabled`
  because all enforcement flags are default-off. `supervisedReady:true` is not an unattended or
  release qualification.
- **Help content is unreviewed.** Function/access matches, but `reviewed:false`,
  `coverageStatus:"red"`, `releaseReady:false`, 18 pending reviews.
- **Loopback only.** Dynamic ports on 127.0.0.1, no TLS/LAN/remote/phone/production path.
- The evidence JSON contains dynamic temp ids/ports and the recorded timestamps; it is synthetic,
  no secrets/tokens/client secret. Temp roots and servers/DBs were cleaned up (recorded `cleanup`).

---

## 8. Lead integration checklist

1. Review the three NEW files; confirm no source edits and the default-skip gate.
2. File **SW-357/F1 (High)** against the boundary/facade owner (w355): fresh-DB AND reopen
   `workspace_create` → 403 `project_missing`; remedy: project-less/govern workspace bootstrap or a
   resolved/persisted default project scope; add fresh-DB + reopen regression tests. Keep the flag
   default OFF; the ungated `POST /api/v1/projects` in the bootstrap default workspace is the
   interim workaround (not after reopen).
3. Keep QA-01/R04/R05/R07/R08 **Deferred/LIMITED** — pure cores are not wired (SW-357/F2); use
   §5's table for honest status wording.
4. Optionally assign SW-357/F3 (Low, endpoint scope/documentation) to the queue/observability owner.
5. Re-run the opt-in focused command on the exact integrated candidate if the base moves; rerun full
   suite + secret scan after fixing F1. Do not backdate or promote this journey into a qualification.
