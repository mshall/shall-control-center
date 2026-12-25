# Cluster B — Governance Foundations capability gap audit (Phase Zero P0)

> **Status:** READ-ONLY AUDIT COMPLETE — findings only; no product/test/existing doc was edited.
> **Tree:** `tree-5b69afa374319480` · **Cluster:** B (capabilities 7, 12, 31, 32, 33, 34, 35)
> **Repo:** ShallControlCenter · **Worktree:** `.worktrees/worker-768-gap-b` · **Branch:** `swarm/gap-b-governance-foundations` · **HEAD:** `c6b887321a2b028ccdc5d95cddb178f881e04081`
> **As of:** 2026-12-25 (Asia/Dubai) · **New files only:** this report + [B-governance-foundations.json](B-governance-foundations.json)
> **Evidence labels:** `VERIFIED_LOCAL` = read and/or executed in this worktree at the pinned HEAD · `FIXTURE_TESTED` = a test that went green here · `EVIDENCE_ARTIFACT` = a committed evidence file from an earlier SHA/host, not re-run here · `UNVERIFIED` · `BLOCKED`

**Headline:** All seven capability areas exist in code, but **none is at state 1 (operationally verified)**.
Three are **state 5 — implemented but architecturally inadequate** (7, 12, 33) and four are
**state 4 — partially implemented** (31, 32, 34, 35). The governance core is unusually well covered by
pure/fixture tests (347 tests passed in this audit), yet the *authoritative* execution boundary is
**off by default**, the *sandbox* has **no OS-level isolation**, policy changes have **no audit or
version history**, and observability still has **no structured logs, request correlation, metrics,
alerting or incident ledger**. Development GO ≠ commercial release GO; the audit does not change that.

---

## 0. Method and limits

- Verified `git rev-parse --show-toplevel` = the assigned worktree, branch = `swarm/gap-b-governance-foundations`, HEAD = `c6b887321a2b028ccdc5d95cddb178f881e04081`, working tree clean before the two new files.
- Read source across `packages/*/src`, `apps/local-runtime/src`, `apps/local-runtime/test`, `packages/shall-store/migrations`, `scripts/local`, and only used docs as pointers; a doc claim is not evidence here unless the code/test/artifact also supports it.
- **Tests actually executed at this HEAD (347 passed / 0 failed / 0 skipped, 17.2 s combined command, Node v24.15.0):** see Appendix A. The worktree has no `node_modules`; a temporary Node ESM resolve hook in `/tmp` mapped `@shall/*` to the same worktree's `packages/*/src` (no repository or dependency install was made). No Keychain, network, credential or live data was touched.
- **Runtime-verified locally:** a fresh in-memory `node:sqlite` database applied all 70 migration files → **176 tables, 410 indexes, 63 triggers, `PRAGMA quick_check=ok`, `PRAGMA foreign_key_check` empty**.
- **Not done here:** no HTTP server/browser was started, no Playwright run, no opt-in perf run, no full L4 at HEAD. Artifacts from other SHAs are labelled `EVIDENCE_ARTIFACT`.
- `CODEOWNERS` does not exist at this HEAD; "architectural owner" below is an *area*, not a named accountable person.

### State taxonomy (from the founder directive, verbatim)

| # | State |
|---:|---|
| 1 | implemented + integrated + tested + operationally verified |
| 2 | implemented + tested but not operationally verified |
| 3 | implemented but not fully integrated |
| 4 | partially implemented |
| 5 | implemented but architecturally inadequate |
| 6 | implemented with critical defects |
| 7 | implemented but unavailable in the installed application |
| 8 | planned but not implemented |
| 9 | missing entirely |
| 10 | blocked by genuine external dependency |
| 11 | intentionally deferred |
| 12 | deprecated / redundant |

### Cluster B state summary

| ID | Capability | State | Priority | Complexity | Effort (est., not scheduled) | One-line rationale |
|---:|---|---:|---:|---|---|---|
| 7 | Agent Governance & Policy Engine | **5** | P0 | L | 8–15 engineer-days | Strong pure/fixture core; enforcement is opt-in, authority is split across five overlapping stores, no policy-change audit/version history. |
| 12 | Secure Sandbox & Execution Isolation | **5** | P0 | XL | 15–30 engineer-days | Env allow-list + cwd + argv checks only; no OS sandbox; owner runs with the inherited host environment; allowlist is not a security boundary. |
| 31 | Data Architecture & Integrity | **4** | P1 | L | 8–15 engineer-days | Solid SQLite/WAL/FK/transactions/encrypted backup/restore; no scheduled backup, narrow retention, no migration checksum; F4 restore-hardening acceptance still open. |
| 32 | Observability & Operational Intelligence | **4** | P1 | M | 5–10 engineer-days | Health/diagnostics and collab event correlation exist; no structured logs, request trace IDs, metrics, alerting or unified incident history; new D-03 collector has no functional tests. |
| 33 | Security & Privacy Hardening | **5** | P0 | L | 10–20 engineer-days | Large test matrix passes, but auth gate, egress, unified policy and boundary are default-off; no production update-signing trust; W581 F2/F4 residual acceptance open; Keychain STOP. |
| 34 | Reliability & Distributed Execution Correctness | **4** | P1 | L | 8–15 engineer-days | Leases/heartbeats/recovery and S-03 retry are real; retry applies to schedules only; no monotonic fencing/external-effect idempotency; single-writer SQLite. |
| 35 | Performance & Resource Efficiency | **4** | P2 | M | 4–8 engineer-days | Three opt-in latency targets measured on 2026-12-22; resource-aware scheduler + hygiene timings exist; no load/endurance suite, no current-HEAD baseline, no regression gate. |

**Distribution:** state 1 ×0 · state 2 ×0 · state 5 ×3 · state 4 ×4 · no capability is wholly absent.

---

## 1. Top 5 actionable P0/P1 gaps

| Rank | Gap | P | Evidence (at HEAD) | Smallest acceptable action | Est. |
|---:|---|---|---|---|---|
| 1 | **G-B1 — The "one authoritative boundary" is opt-in and authority is fragmented** | **P0** | `apps/local-runtime/src/app.js:887,893` (`=== '1'`), `:5964-5966` (returns `null` when `isEnforced()` false); `executionPolicyRuntime.js:17-19,380`; D-03 baseline `approval_enforcement=NOT_EXERCISED`; five overlapping stores (below). | Turn the unified policy + facade **on by default** on fresh and migrated DBs (seed an explicit default owner policy state), route admission/claim/side-effect through the **one** pure `evaluateExecution` core, and add a single precedence table for the legacy layers. | L, 5–10 d |
| 2 | **G-B2 — Execution isolation is policy, not a sandbox; owner inherits the host environment** | **P0** | `executionEnvironment.js:8-20`; `app.js:6015` (`runInitiatorId === owner ? 'legacy' : 'isolated'`); `codingAgent.js:163-200` (`npm test` may run arbitrary repo scripts); repo-wide grep for `sandbox-exec|bwrap|seccomp|cgroup...` = 0 hits in execute/runtime/plugins. | Default `isolated` env for the owner too; install an OS-level sandbox (or explicitly declare "local owner code is trusted" and deny untrusted code); make allow-listed commands unable to escape; add adversarial tests. | XL, 15–30 d |
| 3 | **G-B3 — No append-only policy-change audit / version history** | **P1** | `executionPolicyRuntime.js:371-378` upserts the single `workforce_settings` row; `:458-530` exposes only current state; zero `audit` writes in `executionPolicyRuntime.js`; no history endpoint in `app.js:8601-8646`. | Append every policy/rule/grant/approval/account-switch/reset to `audit_events` (actor, seq, before/after sha256), keep immutable revisions, expose GET history; test that tamper is detected. | M, 3–6 d |
| 4 | **G-B4 — Observability has no structured log / request correlation / metrics / alerting / incident ledger; D-03 collector is untested** | **P1** | `app.js` has **0** `console.*` and **0** hits for requestId/traceparent/OpenTelemetry/Prometheus/metrics; `server.js:22-64` has the only 5 console lines; D-03 `operational-observation.mjs` has no functional test; baseline reports `queue_persistence=NOT_EXERCISED`, `approval_enforcement=NOT_EXERCISED`. | Add request-ID + JSON structured log for mutations (redacted), counters/latencies for queue/scheduler/approvals, threshold alerts (reuse D-03 `attentionSignals`), one incident-history table; unit-test D-03 collector summary logic. | M, 5–8 d |
| 5 | **G-B5 — Data lifecycle and recovery are not operationalized** | **P1** | `app.js:1044-1057` backup runner requires `allowHealthRepairs` + ≥12-char env passphrase; no backup schedule found; retention only knowledge + manual backup (`v7ContextBackup.js:1398-1443`); migration runner has no checksum; 70 files with missing `0068`; F4 acceptance open (`D01…:93-95`). | A scheduled encrypted backup + verify/restore drill; a general retention/deletion policy (audit_events, prompt_runs, agent_events) with dry-run/confirm; migration checksums; close or timeline the F4 residual decision. | L, 6–12 d |

**Other P1s not in the top five:** G-B6 security defaults & production signing (see §33), G-B7 reliability beyond schedules (see §34: retry only S-03), G-B8 measured performance baseline (see §35).

---

## 2. Capability 7 — Agent Governance & Policy Engine

| Field | Record |
|---|---|
| **Capability ID / name** | **7 — Agent Governance & Policy Engine** |
| **Business purpose** | Let the owner delegate autonomy safely: bound what an agent may spend, execute, modify or approve through deterministic, owner-visible policy, roles/scopes, expiring Full Admin grants and exact-operation approvals. |
| **Engineering purpose** | One deterministic, fail-closed policy decision at every execution boundary, with approvals bound to an immutable operation digest and persisted state whose tampering is detected. |
| **State** | **5 — implemented but architecturally inadequate** (nearest alternative 3: many pieces are wired; but default-off + five competing authorities is an architectural, not a wiring, defect) |
| **Module / repo** | ShallControlCenter · `packages/shall-policy` (spending PolicyEngine + ApprovalService) · `packages/shall-product` (`permissions.js`, `executionPolicy.js`, `principalAuthorization.js`, `scheduleApproval.js`) · `apps/local-runtime` (`executionPolicyRuntime.js`, `executionBoundaryFacade.js`, `v7PermissionAdminWiring.js`, `app.js`, `promptQueueOperations.js`, `goalPromptWorker.js`, `scheduleExecutor.js`) |
| **Architectural owner** | Local-runtime composition root (`apps/local-runtime/src/app.js`) + `@shall/shall-product` policy core; no CODEOWNERS at HEAD → suggested platform governance/runtime-security area |
| **Dependencies** | `node:sqlite`; migrations `0001` (approvals, audit_events), `0048_v6_permissions`, `0050_v6_manual_proposals`, `0067_v66_schedules`; `workforce_settings` policy row; `shall-classification`; auth session/principal (accountMigration) or legacy bootstrap owner; scheduler prompt manifests. |
| **Integration points** | `promptQueueOperations.js:235,313,341-374` (mode → proposal; execution-policy admission); `goalPromptWorker.js:151-177` (claim gate); `app.js:5964-5978` (pre-side-effect gate) and `:10589` (direct execute); `app.js:8601-8646` (owner policy routes); `executionBoundaryFacade.js:135,237,254,296,312`; `scheduleExecutor.js:492-556` (S-01 approval consumption); `schedules.js:947,1340,1428,1452,1484,1530` (owner-only mutations); `v7PermissionAdminWiring.js`. |
| **Test coverage measured** | **Ran here, passed:** `packages/shall-product/test/executionPolicy.test.js` 18/18; `permissions.test.js` 4/4; `principalAuthorization.test.js` 15/15; `packages/shall-policy/test/policy.test.js` + `approvals.test.js` 10/10; `v7-execution-boundary-facade` + `v7-p003-runtime-permission-matrix` + `v7-p003-permission-admin-safety` + `v6-permissions` 24/24; `v7-schedule-run-now-approval` + `v7-schedule-grid-approval` + `v10-w745-schedule-owner-authz` 31/31; `v7-schedule-retry-policy` 6/6 + `v7-schedule-retry-backoff` 15/15; `v7-boundary-sink-coverage` 10/10 (in the 17-test env/sink run). **Not run here:** opt-in Chromium/UI suites and any full L4 at HEAD. **Operational:** D-03 baseline `approval_enforcement` = `NOT_EXERCISED` (0 approvals, 0 permission_events, 0 goal_approvals). |
| **Runtime evidence** | Fresh in-memory DB has all approval/permission/policy tables through migration 0071 (`approval_service` tests 10/10 on real temp/in-memory stores). D-03 baseline says **0 approvals / 0 permission_events / 0 goal_approvals**, so approval enforcement is **not operationally verified**. No server started at HEAD. |
| **Security implications** | (a) A fresh default instance enforces **no unified execution policy** until an env flag or an owner write (`isEnforced()` reads `flagEnabled || present || corrupt`). (b) With auth unconfigured, the owner-route guard falls back to `bootstrap.owner.id` and relies on a loopback host/origin fence only (`app.js:1409,3662-3712,8509` etc.). (c) The state integrity value is **unkeyed SHA-256**, so it detects accidental corruption, not a DB writer who recomputes it. (d) `auto` permission resolves `allowed:true` with no boundary check (`permissions.js:66`). (e) `PolicyEngine.authorizeSpending` explicitly delegates approver-authority verification to the caller (`shall-policy/src/index.js:92`). |
| **Known defects** | Default-off boundary (above); fragmented authority; no change audit/history; unkeyed state hash; legacy local-trust path; no policy admin UI (0 `v7/policy` occurrences in `v3-client.js`); no documented precedence across `permissions` grants, `executionPolicy` grants, `approvals`, `permission_proposals`, `goal_approvals`, and `schedule_events` consumption markers; 71 `v7SinkGate(` call sites exist in `app.js` but no enumerated inventory proves every mutating route is covered; D-03 never exercised approval enforcement. |
| **Missing functionality** | Default-on enforcement and a single authoritative decision core; append-only policy revision history and rollback/diff; policy-as-code (file-bundle/signed policy) — only mutable DB state via HTTP; per-decision rationale history; a policy-admin UI; a formal owner/trust boundary statement for the auth-unconfigured legacy mode. |
| **Duplication risks** | Five overlapping permission/approval authorities: `permissions.js` grants + `permission_proposals`; `executionPolicy` full-admin grants + approvals (inside one JSON state row); generic `approvals` table; S-01 schedule approval consumed into `schedule_events`; `goal_approvals`. Plus a separate spending `PolicyEngine` in `shall-policy`. Two distinct "full_admin" grants with different stores/semantics. `scheduleRetry` and `offlineOutbox` each implement backoff separately. |
| **Bottlenecks** | Every enforced boundary reads the whole state JSON, verifies its SHA-256, then re-evaluates at admission, claim and pre-side-effect (`goalPromptWorker.js:151-177`, `app.js:5964-5978`); single-writer SQLite `workforce_settings` row serializes all policy mutations; policy admin is API-only. |
| **Remediation** | (1) Default-on + seed an owner policy state; (2) define one precedence table and collapse legacy layers into adapters feeding `evaluateExecution`; (3) append-only policy audit + revisions; (4) expose policy status in health/diagnostics and add an admin panel; (5) add an HTTP E2E matrix with the facade on for all eight boundaries; (6) publish a route→gate coverage manifest. |
| **Priority** | **P0** |
| **Complexity** | **L** |
| **Effort estimate range** | **8–15 engineer-days** (estimate, not scheduled; includes tests/UI, excludes external audit) |
| **Owner area** | Governance / runtime security (app.js composition + shall-product policy core) |
| **Acceptance criteria** | · Fresh migrated DB with no env flags: `/api/v1/v7/policy/status` reports `enforcement: active`; an unapproved external/deploy/spend action is denied or `requires_approval` at admission, claim and pre-side-effect. · Every policy mutation appends an audit event with actor, seq and before/after sha256; GET history returns prior states; tamper → 503/fail closed. · A single documented precedence table; an equivalence test shows the same request yields the same decision through permissions, execution policy and boundary. · Full-Admin revocation aborts in-flight runs (existing test kept). · No policy mutating call succeeds from a signed-out/foreign session when auth is configured. |
| **Required validation** | Re-run the 18/4/15/10/24/31/6/15/10 suites above + new HTTP E2E tests at the real routes; run `v7-boundary-sink-coverage` and the v64 security matrix; full L4 + pin/R01 refresh after merge. |
| **External blockers** | None technical for audit/versioning. Founder/Lead decision needed on making policy default-on and on the accepted trust boundary for auth-unconfigured local mode. No confirmed code owner (no CODEOWNERS). |
| **Target milestone / wave** | Recommended: **M1 — Governance & isolation hardening**, Wave **W1 — default-on authority** (proposed, not an existing scheduled milestone) |

### 7.1 What is actually implemented (verified in source)

- **Three owner modes** — `V6_PERMISSION_MODES = ['auto','manual','full_admin']` and meta at `packages/shall-product/src/permissions.js:9-13`; Full Admin requires an explicit, scoped, expiring owner grant (`createGrant` :38, `resolvePromptPermission` :62); Manual + execute/autonomous creates a one-shot `permission_proposals` row and starts `waiting` (`promptQueueOperations.js:235,313,411`); the claim consumes it once (`claimManualProposal`, `permissions.js:129`; `app.js:6055-6059`); grant revocation aborts in-flight runs (`app.js:1037,13336`); grant re-check before execution at `app.js:6294`.
- **Pure unified execution policy** — `packages/shall-product/src/executionPolicy.js:58,66,944`: deny > require_approval > allow, unknown facts deny, immutable operation digest, approval bound to digest/account/revision/scope/expiry, eight named boundaries (`ui, api, cli, plugin, agent, night_shift, retry, mobile`). 18/18 tests pass here.
- **Persisted runtime** — `apps/local-runtime/src/executionPolicyRuntime.js` stores rules/grants/approvals/account generation in one `workforce_settings['v7.executionPolicy.state.v1']` row with a sha256 envelope; tamper/corrupt → 503/fail closed (`readRaw` :348-369, `isEnforced` :380). Policy routes at `app.js:8601-8646`.
- **Facade** — `executionBoundaryFacade.js:135` composes policy + spending + egress and exposes `admitPrompt` :237, `claimPrompt` :254, `authorizePromptDispatch` :296, `authorizePromptSideEffect` :312, `authorizeDirectExecute` :403; wired into admission (`promptQueueOperations.js:352-374`), claim (`goalPromptWorker.js:151-177`) and pre-side-effect (`app.js:5964-5978`).
- **Approval enforcement (S-01)** — `scheduleApproval.js:1-34,130-232` binds a grid run to owner/tenant/workspace/project/action safety/revision/prompt+title hashes; the consume-only marker is a deterministic PK inserted in the **same** transaction as claim/prompt (`scheduleExecutor.js:492-556`); expiry/stale rechecks and fixed cancel reasons (:500-520); no bypass on retry when `requires_approval=1` (:687-698); F1–F6 fixes documented at `docs/implementation/D01_W581_F2_F4_ENGINEERING_CLOSURE_2026-12-25.md:76-87` and the approval suite passed 31/31 here.
- **RBAC/ABAC** — `principalAuthorization.js:82-102` (eight membership roles, nine actions), list scoping/access filters, share grants; auth gate's signed-in non-owner default is owner-only deny at `app.js:3616`.

### 7.2 Where the gap is

1. **Default-off is the decisive gap.** `app.js:887` (`SHALL_V7_EXECUTION_POLICY === '1'`) and `:893` (`SHALL_V7_BOUNDARY_FACADE === '1'`); the runtime only enforces when `isEnforced()` is true and `v7PolicyFinalGate` returns `null` otherwise (`app.js:5964-5966`). A fresh instance (`executionPolicyRuntime.js:17-19`: "OFF by default … any owner write … also activates it") has **no unified policy**.
2. **Five overlapping authorities** (detail in the record) make it ambiguous which layer wins; no precedence or single-writer rule is written down.
3. **No change trail / versioning**: `saveDoc` overwrites the single JSON row and only bumps `seq`; every owner mutation (`addRule` :499, `createGrant` :530, `createApproval` :602, `revoke` :646, `switchOwnerAccount` :679, `reset` :701) returns seq but writes no `audit_events` row. An attacker/operator cannot reconstruct who changed which policy when. The only audit calls exist in `shall-policy` (spending approvals) and `permissions` (`permission_events`).
4. **Policy-as-code is only an HTTP mutation of DB state** — no file or signed bundle; no review/approval workflow for policy edits; no UI.

---

## 3. Capability 12 — Secure Sandbox & Execution Isolation

| Field | Record |
|---|---|
| **Capability ID / name** | **12 — Secure Sandbox & Execution Isolation** |
| **Business purpose** | Run agent, provider-CLI, plugin and browser work without exposing host credentials/files/network or other tenants/projects; contain a misbehaving agent. |
| **Engineering purpose** | Enforce filesystem/cwd, environment, process, network and resource boundaries around every code-executing path, with escape attempts refused and evidenced. |
| **State** | **5 — implemented but architecturally inadequate** (the existing boundary is policy + argv validation + env allow-list, not OS isolation) |
| **Module / repo** | ShallControlCenter · `packages/shall-execute` (`executionEnvironment.js`, `codingAgent.js`, `index.js`, `worktrees.js`, `context.js`) · `packages/shall-plugins/src/local-adapters.js` · `apps/local-runtime/src/app.js` · `egressRuntime.js`, `executionBoundaryFacade.js`, `captureService.js` |
| **Architectural owner** | Execution runtime (`apps/local-runtime/src/app.js` + `packages/shall-execute`) / platform security |
| **Dependencies** | `node:child_process`, git CLI, provider CLIs (`codex`, `claude`, …), OS user account, temp dirs, `shall-classification`, egress runtime |
| **Integration points** | Prompt worker `LocalCodingAgent.run` (`app.js:6415-6419`), `ExecutionService.dispatch` provider CLI (`packages/shall-execute/src/index.js:261-270,364-400`), direct execution route (`app.js:10610`), plugin local adapters (`local-adapters.js:33-48,124-135`), `captureService` preview consent, `egressRuntime` fetch/exec wrapping (`app.js:955-1018`). |
| **Test coverage measured** | **Ran here, passed:** `v64-exec-env.test.js` 4/4 (owner legacy env is asserted as intended), `v64-exec-isolation.test.js` 3/3, `packages/shall-execute/test/safety-units.test.js` 11/11, `v7-boundary-sink-coverage` 10/10, `sandboxWalkthrough.test.js` 23/23 (**onboarding state machine only — not isolation**). **No tests exist for an OS sandbox because none is implemented.** No live process/containment test was run. |
| **Runtime evidence** | No runtime evidence of OS isolation; no sandbox/container/seccomp/seatbelt code (see search below). D-03 baseline has no field for sandbox isolation. All focused tests are fixture/unit. |
| **Security implications** | **High.** `cwd`/path checks are in-process; a repository's `npm test` can execute arbitrary code under the runtime user. Owner path passes `legacy` = exact copy of `process.env` (secrets live in env). Provider CLIs and git run as the same OS user with home and network access. Plugin local-tool env uses a name **denylist** regex, not an allow-list. Egress enforcement is off by default (`egressRuntime.js:21-25`; `app.js:877,958`). |
| **Known defects** | (1) `app.js:6015` / `:10610`: only non-owner executions get `isolated`; the owner and auth-unconfigured legacy runtime use `legacy` (full inherited env; `v64-exec-env.test.js:388,478` documents it). (2) `codingAgent.js:163-200` allowlist permits `npm test`, `pnpm/yarn test`, `node --test`, `pytest`, `go test`, `cargo test` — these execute arbitrary repository code and cannot be treated as containment. (3) `local-adapters.js:33-48` `localToolEnv` copies the whole env except a regex denylist. (4) No OS isolation primitives anywhere in the execute/runtime/plugin sources (`grep -rn 'sandbox-exec|bubblewrap|firejail|seatbelt|cgroup|nsjail|seccomp'` = **0** hits). (5) `plugin index.js:9` declares an `'mcp'` plugin type but no MCP execution/connection runtime exists in `apps/local-runtime/src` (no MCP references in `app.js`). |
| **Missing functionality** | OS-level filesystem/network/process isolation (macOS Seatbelt profile, Linux namespaces/seccomp/bubblewrap or container); explicit trusted-vs-untrusted code policy; per-execution resource limits (CPU, memory, PIDs); MCP server sandbox/broker; plugin capability enforcement at the exec boundary; sandbox for preview browsers; a written threat model. |
| **Duplication risks** | `sandboxWalkthrough.js` (1,149 lines, pure data-only onboarding; **unwired**: 0 imports in `apps/local-runtime/src`) shares the word "sandbox" but has nothing to do with isolation. Two env policies (`executionEnvironment` allow-list vs `localToolEnv` denylist) and two spawn paths (LocalCodingAgent vs ExecutionService provider runner) must stay in sync. Egress policy is a third separate boundary. |
| **Bottlenecks** | Isolation is cooperative/at-creation-time only; no runtime enforcement after the process starts; provider CLI cost/availability; per-execution temp dirs must be cleaned. |
| **Remediation** | (1) Make `isolated` env the default for **all** principals; (2) add an OS sandbox (Seatbelt / bubblewrap / container) around coding agent + provider CLI + plugins, with read-only allow-listed roots and no network unless policy allows; (3) replace the plugin env denylist with an allow-list; (4) treat test runners as arbitrary code: run them inside the sandbox, not in-process; (5) add adversarial escape tests and a written threat model; (6) review/remove or clearly rename `sandboxWalkthrough`. |
| **Priority** | **P0** |
| **Complexity** | **XL** |
| **Effort estimate range** | **15–30 engineer-days** (estimate; OS sandbox cross-platform work dominates) |
| **Owner area** | Execution runtime / platform security |
| **Acceptance criteria** | · A child process always receives an allow-listed env (a sentinel secret from `process.env` never appears), including for the owner path. · An adversarial fixture that writes outside the authorized root or opens a forbidden network socket via an allowed command is blocked by an OS boundary (tested). · Plugin subprocesses receive the same allow-list. · Missing sandbox capability fails closed for untrusted execution, not silently runs with policy only. · A written threat model states what "local trusted owner code" means. |
| **Required validation** | `v64-exec-env`, `v64-exec-isolation`, `safety-units`, boundary sink coverage; new escape/containment tests on macOS + Linux container; full L4 (Linux, offline) and macOS native lane; no Keychain-dependent tests needed for this scope. |
| **External blockers** | Cross-platform sandbox work needs a macOS runner and Windows/mobile remain unavailable; packaging/signing not required for env change; founder decision if "local owner code trusted" is to be accepted instead. |
| **Target milestone / wave** | Recommended: **M1 — Governance & isolation hardening**, Wave **W1 — default-on authority** (proposed) |

### 12.1 Actual code facts (not doc claims)

- `executionEnvironment.js:8-20`: `isolated` mode allow-lists locale vars (`SAFE_INHERIT_KEYS :35`), trusted PATH prefixes (`:48`), points HOME/TMPDIR to per-execution dirs; `:14-16` says `legacy` is the explicit owner-only compatibility mode returning an exact copy of the base env; `:140` implements legacy; `:123` is the pure builder.
- `codingAgent.js:56-88` validates paths (absolute denied, realpath symlink-escape denied); `:163-200` allow-list; `:201-247` spawns with `shell:false`, detached process group, timeout and abort.
- `app.js:6015` derives `executionEnvironmentMode = runInitiatorId === bootstrap.owner.id ? 'legacy' : 'isolated'` and `:6415-6419` passes it to the agent; `:10610` mirrors the same for direct execute.
- `packages/shall-execute/src/index.js:261-270` passes `environmentMode`; `:364-400` provider spawn uses the provided env, defaulting to isolated **only if a context exists**; with no context it falls back to `process.env` (`:381-384`).
- `packages/shall-plugins/src/local-adapters.js:33-48,110-135`: `localToolEnv` copies everything except a name regex denylist; `execFile(bin,args,{cwd,env,timeout,maxBuffer})` is used for local tools.
- `egressRuntime.js:21-25`: enforcement is OFF by default and "turns ON when SHALL_V7_EGRESS_ENFORCEMENT=1 or an owner-persisted v7.egress.state.v1 state".
- Browser capture/consent is a state machine (`captureService.js:1-30`); the browser is a real Chromium renderer — no separate sandbox policy module was found.

---

## 4. Capability 31 — Data Architecture & Integrity

| Field | Record |
|---|---|
| **Capability ID / name** | **31 — Data Architecture & Integrity** |
| **Business purpose** | One durable, recoverable, auditable local system of record; no lost, duplicated or silently corrupted work or approvals. |
| **Engineering purpose** | Versioned schema; atomic transactions; idempotent writes; outbox/queue; encrypted backup + verified restore; retention/deletion that is explicit and safe. |
| **State** | **4 — partially implemented** (strong store/backup/restore core; lifecycle + migration provenance incomplete; F4 acceptance open) |
| **Module / repo** | ShallControlCenter · `packages/shall-store` (70 SQL migration files, 176 tables at origin/main-aligned HEAD), `packages/shall-backup` (`index.js` 535 L, `encryptedBackup.js` 1,644 L), `apps/local-runtime/src` (`v7ContextBackup.js` 1,458 L, `isolatedRestoreService.js` 4,936 L), `packages/shall-product/src/restoreDrill.js` (2,625 L), `offlineOutbox.js` (1,397 L) |
| **Architectural owner** | Store + backup/restore subsystem (`packages/shall-store`, `packages/shall-backup`, `apps/local-runtime/src/isolatedRestoreService.js`) |
| **Dependencies** | Node ≥22.5 built-in `node:sqlite`; `node:crypto` AES-256-GCM + scrypt; filesystem; owner passphrase (env/in-memory only); `schema_migrations`; `workforce_settings`; SQLite WAL |
| **Integration points** | `openStore`/`migrate` used by app composition; prompt creation transaction (`promptQueueOperations.js:380-470`); scheduler claim; outbox; `/api/v1/v7/backups/*`; restore routes/wiring `v7RestoreWiring.js`; `/api/v1/health`/diagnose; restore evidence adapter |
| **Test coverage measured** | **Ran here, passed:** `packages/shall-store/test/store.test.js` 6/6; `packages/shall-backup/test/backup.test.js` 7/7; `encryptedBackup.test.js` 24/24 + `auxiliary-profile-stores.test.js` 7/7 (31 combined); `app-state-roundtrip.test.js` 11/11; `shall-policy` 10/10. **Fresh in-memory migration** 70 files → 176 tables, 410 indexes, 63 triggers, `quick_check ok`, FK check empty. **Observed stale test:** `data-migration.test.js` 13/16 — 3 failures compare the old migration list without 0070/0071 (test expectation drift; product migration succeeds). Not counted as pass. |
| **Runtime evidence** | The fresh-DB migration above is runtime evidence for schema integrity only. D-03 baseline: `data_integrity` = `OBSERVED` via `PRAGMA integrity_check=ok`, `foreignKeyViolationRows=0` **structural SQLite only**; `recovery_drill_outcomes` = `NOT_EXERCISED` (0 recovery_tests rows); `queue_persistence` = `NOT_EXERCISED`. No live restore run at HEAD. |
| **Security implications** | Restore is the highest-risk write path: W581 F4 39-table hardening in code, but **124 classified remainder tables** exist and the owner acceptance decision is OPEN (`D01…:93-95`). Backups can be report-only lied to by a passphrase holder (symmetric HKDF/HMAC, no host attestation) — D01-9-R1 OPEN. Copies of metadata such as `preview_sessions.status='active'` must be neutralised (covered by the hardening list). SQLite file is not encrypted at rest (backups are); OS-file access = full DB read. Unbounded audit/event tables grow forever. |
| **Known defects** | (1) no automatic/scheduled encrypted backup: only a repair runner when `allowHealthRepairs === true` and a ≥12-char `SHALL_BACKUP_PASSPHRASE` is set (`app.js:1044-1057`); no setInterval/schedule found. (2) retention is only knowledge + manually applied backup retention (`v7ContextBackup.js:1398-1443`), no retention for `audit_events`, `prompt_runs.steps_json`, `agent_events`, attachments, history. (3) `migrate.js` records version + applied_at only — **no content checksum**; a changed applied migration is not detected. (4) migration numbering gap: 70 files, latest `0071`, **`0068` missing**; one test had already drifted on count arithmetic (now pinned by `PRE_0069_SCHEMA_VERSION` at `v10-r02-restore-drill-real-receipts.test.js:96-101`). (5) `data-migration.test.js` 3 stale expectation failures observed here. (6) single-writer SQLite only; no point-in-time/ PITR or off-device copy. |
| **Missing functionality** | Scheduled backup + verify + restore rehearsal automation; generalized retention/deletion jobs with dry-run and confirm; hard-delete cascade for account erasure (account security revokes/deletes the account, no verified global purge); migration checksum manifest; backup key rotation/ recovery policy; documented RPO/RTO; DB-level tenant isolation. |
| **Duplication risks** | Three backup/restore stacks: `shall-backup` (encrypted backup), `v7ContextBackup` (v7 context JSON, retention), `isolatedRestoreService` + `restoreDrill` (restore validation). Retry/backoff exists in `offlineOutbox` and separately in `scheduleRetry`. Two idempotency namespaces (`prompt_runs.metadata_json.commandId` unique index; outbox `commandId`). |
| **Bottlenecks** | SQLite single writer; whole `steps_json` rewritten per step (see §32); backup `du`/copy of worktrees can take 45 s+ (hygiene evidence); no vacuum/retention; JSON extract indexes on metadata only; large audit tables lack pagination/retention. |
| **Remediation** | (1) Schedule encrypted backup + verify + restore drill (fail to alert on failure); (2) add dry-run retention engine covering events/prompts/attachments; (3) add a migration checksum column and a `0068` tombstone/note, fix the 3 stale `data-migration` expectations; (4) close the F4 owner decision and enumerate the 124 tables; (5) document RPO/RTO and key recovery. |
| **Priority** | **P1** |
| **Complexity** | **L** |
| **Effort estimate range** | **8–15 engineer-days** |
| **Owner area** | Store / backup-restore subsystem |
| **Acceptance criteria** | · A scheduled backup runs, verifies (sha256 + decrypt) and alerts on failure; a restore drill passes on a fresh DB. · Retention policy can prune audit/event/prompt data with dry-run counts, explicit confirm, and an audit record. · A changed applied migration is detected by checksum before running. · Migration list gap is explicitly documented/pinned; `data-migration` tests are green. · F4 owner decision recorded (accept with limits, or the 124 tables addressed). |
| **Required validation** | Re-run store 6/6, backup 38/38, encrypted 31/31, app-state 11/11, data-migration 16/16 (after fix), W581 focused 37/37 (suite from D-01), new restore drill on a fresh temp DB; full L4 at the final SHA. |
| **External blockers** | Founder/owner decision on W581 F4 residual and backup passphrase handling. No external network needed. Keychain-free tests only (STOP respected). |
| **Target milestone / wave** | Recommended: **M2 — Integrity & observability hardening**, Wave **W2 — data lifecycle** (proposed) |

### 31.1 Verified strengths (keep; do not rebuild)

- `migrate.js:13-42` runs each file inside `BEGIN`/`COMMIT` with `ROLLBACK` on failure and `schema_migrations`; `openStore` :15-20 sets `journal_mode=WAL` and `foreign_keys=ON`.
- `0016_command_idempotency.sql:4-7` gives a race-safe partial unique index on `(project_id, json_extract(metadata_json,'$.commandId'))`; prompt insert + context + conversation + goal/approval wiring happens in one `joinableTransaction` and rolls back whole on failure (`promptQueueOperations.js:380-470`).
- `offlineOutbox.js:1-45` has durable per-command rows, bounded state machine, ordered per scope, bounded exponential backoff, ambiguous-outcome reconciliation before re-execution.
- `encryptedBackup.js` header: AES-256-GCM authenticated encryption, scrypt KDF, fresh salt/iv, hashes/sizes re-verified on restore; `backup.test.js:21,36,47,54,61,69,88` (7 tests pass here) cover roundtrip, wrong passphrase/tamper, short passphrase refusal, no plaintext snapshot on failure, retention, attachments, recovery manifest.
- `v7ContextBackup.js:1398-1443` retention plan/apply requires explicit `confirm:true`, writes owner history.
- D-01 closure (2026-12-25) records W581 F2 keyed HMAC + F4 39-table hardening, 37/37 focused tests, 124 classified remainder tables; **owner acceptance open**.

---

## 5. Capability 32 — Observability & Operational Intelligence

| Field | Record |
|---|---|
| **Capability ID / name** | **32 — Observability & Operational Intelligence** |
| **Business purpose** | Know whether the local system is healthy, why an agent/prompt failed, what changed, and whether reliability is improving — from real signals, not guesses. |
| **Engineering purpose** | Structured logs, metrics, tracing/correlation IDs, health, alerting, incident history; collector for development observation. |
| **State** | **4 — partially implemented** |
| **Module / repo** | ShallControlCenter · `apps/local-runtime/src/app.js` (health `:3818`, `/api/v1/runtime/diagnostics` `:15579`, `/api/v1/health/diagnose` `:15579-15610`), `packages/shall-product/src/runtimeDiagnostics.js` (2,078 L), `health.js` (546 L), `packages/shall-collab/src/index.js` (agent_events correlation), `scripts/local/operational-observation.mjs` (1,524 L, D-03) |
| **Architectural owner** | Diagnostics/observability area (`runtimeDiagnostics`/`health` + local-runtime composition); no CODEOWNERS |
| **Dependencies** | `audit_events`, `agent_events`, `prompt_runs.steps_json`, SQLite; loopback `/api/v1/health`; OS `ps`/`du`/`git` for D-03; no telemetry backend |
| **Integration points** | `/api/v1/health` (:3818), `/api/v1/readiness`, `/api/v1/runtime/diagnostics` (:15579), `/api/v1/health/diagnose` + repair audit routes, `collab.publish` → `agent_events` (schema `0009_workforce.sql:96-115`, app calls at `:6228,6277,6331,6348,6374,6479,6494`), `pushStep` → `prompt_runs.steps_json` (`app.js:5799-5810`), D-03 collector (`operational-observation.mjs:1498` append). |
| **Test coverage measured** | **Ran here, passed:** `packages/shall-product/test/runtimeDiagnostics.test.js` 34/34; `health.test.js` 15/15 (in the 44-test health+outbox run); `offlineOutbox` remainder. **Ran here, not counted as pass:** `v63-diagnostics-api` + `v5-health-api` 6/7 (one live CLI spawn failed: no `node_modules` to start the runtime; environment, not a product assertion). **D-03 `operational-observation.mjs` has zero functional tests** (only 4 mention lines in `vanthor-tests-compat-policy.test.js:176-185`). |
| **Runtime evidence** | D-03 baseline (`reports/evidence/d03-operational-observation-baseline-2026-12-25.json`, base `1e87ea34`, 3 samples / 22.58 s): `health=ok`, 3/3 HTTP 200; latency 3.08 / 1.04 / 1.16 ms; RSS host 84.6 MB + runtime 94.3 MB; disk 95.64% used (41.99 GB free) → attention signal `disk_used_percent_high` (threshold 90); worktrees 741. **Operational `approval_enforcement=NOT_EXERCISED`, `queue_persistence=NOT_EXERCISED`, `agent_execution_reliability=NOT_EXERCISED`, `goal_persistence=NOT_EXERCISED`, `recovery_drill_outcomes=NOT_EXERCISED`; `security_incidents=UNAVAILABLE`; no dedicated incident feed.** Formal 14-day qualification = 0 days/not started. |
| **Security implications** | Any new logging must not write prompt text, tool output or secrets (the current diagnostics explicitly whitelist and cap; `runtimeDiagnostics.js:113,127`). Today `pushStep` persists free-text details (tool output, paths) in `prompt_runs.steps_json`, unbounded; that is both a privacy and retention concern. No incident classifier → absence of observed incidents is not assurance. |
| **Known defects** | No request/trace/correlation ID in HTTP; **zero** `console.*` in `app.js`; only 5 console lines in `server.js:22-64` (startup/shutdown); no JSON log schema; no metrics endpoint/histograms; no OpenTelemetry/Prometheus/traceparent; no alert evaluator (only D-03 `attentionSignals`); no unified incident ledger (only `qualification incidents` :7941-7953 and `reality` capability incidents :13755-13763); collector not in npm scripts; D-03 has no tests; `steps_json` read-modify-write per step O(n) (`pushStep`, :5799-5808); many diagnostic surfaces. |
| **Missing functionality** | Structured logs + request IDs; metrics/counters/latencies for queue, scheduler, approvals, policy denies; tracing; alert thresholds + routing; incident history/audit; collector tests; live integration of the collector with health/diagnostics; retention for logs/events. |
| **Duplication risks** | Diagnostics is spread across `runtimeDiagnostics.js` (2,078 L), `health.js` (546 L), `governanceDiagnostics.js` (818 L), `contextGovernanceDiagnostics.js` (642 L), `recoveryDiagnostics.js` (871 L), `reliabilityDiagnostics.js`, `ownerReadinessDiagnostics.js`, `v7ReadinessWiring.js` — multiple overlapping status vocabularies. `steps_json` and `agent_events` both carry progress; no single timeline. |
| **Bottlenecks** | Each `pushStep` reads and rewrites the full JSON array; `prompt_runs.steps_json` unbounded; collab `agent_events` volume caps but no retention; D-03 samples SQLite with an 8 s timeout every 60 s (loop) but is external Python-free Node script. |
| **Remediation** | (1) Request ID middleware + JSON log on every state mutation (content-free); (2) expose `/api/v1/metrics` (counts/latencies from scheduler/queue/approvals); (3) alert evaluator reusing D-03 `attentionSignals` and thresholds (disk/mem/queue age); (4) `incident` ledger + API; (5) tests for D-03 summary and correlation propagation; (6) unify the diagnostics status vocabulary and bound steps_json. |
| **Priority** | **P1** |
| **Complexity** | **M** |
| **Effort estimate range** | **5–10 engineer-days** |
| **Owner area** | Observability / diagnostics |
| **Acceptance criteria** | · A mutating request emits one structured JSON log line with requestId, route, status, durationMs; no prompt text/secrets (test asserts). · `/api/v1/metrics` (or health extension) returns live queue/scheduler/approval counts; a test proves they change after a claim. · A threshold breach (e.g. disk > 90%) produces an alert record and an incident row; incident history is queryable. · D-03 collector has unit tests for field statuses and summary monotonicity; it is invoked by an npm script and its output is referenced from diagnostics. · `steps_json` growth is bounded or split. |
| **Required validation** | Re-run runtimeDiagnostics 34/34, health 15/15; new HTTP/log tests via temp `createApp`; a short D-03 dry run against temp DB; full L4. |
| **External blockers** | None for logs/metrics/alert local. No external telemetry service should be added without a founder decision (privacy). |
| **Target milestone / wave** | Recommended: **M2 — Integrity & observability hardening**, Wave **W2 — data lifecycle** (proposed) |

---

## 6. Capability 33 — Security & Privacy Hardening

| Field | Record |
|---|---|
| **Capability ID / name** | **33 — Security & Privacy Hardening** |
| **Business purpose** | Protect owner/tenant data and authority: prevent cross-tenant access, secret leakage, unauthorized mutation, supply-chain/update compromise, and unsafe restore. |
| **Engineering purpose** | Authn/authz gates, origin/CSRF/host fences, egress classification/enforcement, secret scanning, update signature/provenance, encrypted backup and hardening tests. |
| **State** | **5 — implemented but architecturally inadequate** (broad control set + large matrix, but core defaults and production signing are missing; acceptance decisions open) |
| **Module / repo** | ShallControlCenter · `apps/local-runtime/src/app.js` (auth/authz gates), `packages/shall-product/src/principalAuthorization.js`, `egressRuntime.js`, `updateSigningGate.js`, `updateSigning.js`, `encryptedBackup.js`, `isolatedRestoreService.js`, `v64-security-matrix.test.js` |
| **Architectural owner** | Platform security (local-runtime auth composition + shall-product security modules) |
| **Dependencies** | OAuth/OIDC config (Google client id/secret/redirect), sessions in DB, `accountMigration`; `SHALL_API_TOKEN`, host/origin allow-lists; update trust injection `updateSigningTrust`; OS code-signing keys (absent); egress policy state; restore passphrase |
| **Integration points** | Auth/session routes and central middleware `app.js:3719-3765`, `authGateAuthorizeRequest` `:2217-3616`; owner-only default deny `:3616`; self-asserted identity rejection `:3692`; host/origin fence `:3662-3695`; egress `app.js:955-1018` + `egressRuntime.js`; update routes `app.js:12972` + `updateSigningGate.js`; backup/restore §31; `scripts/secret-scan.mjs`, `scripts/local/security-scan.mjs`. |
| **Test coverage measured** | **Ran here, passed:** `v64-security-matrix.test.js` 11/11 (the suite includes an internal evidence-ledger consistency test; doc reports 270/270 probes at 2026-12-22 — not re-simulated here); `egressPolicy.test.js` 19/19; `v64-exec-env` 4/4; `v64-exec-isolation` 3/3; `v7-p003-*` + boundary facade 24/24; boundary sink 10/10. **Not run:** update-signing suites (4 files, declared ~?), `v64-security-matrix` with `SHALL_SECURITY_MATRIX_EVIDENCE` (no evidence written), opt-in Chromium. |
| **Runtime evidence** | D-03 `security_incidents = UNAVAILABLE` — no dedicated incident feed; absence of records is not assurance. No updated production signing artifact exists. Keychain STOP: latest checkpoint records the STOP preserved; 5 Keychain tests excluded (L4 skipped lane doc:170 rows: 54 non-darwin incl. 5 keychain). No live auth/penetration test at HEAD. |
| **Security implications** | (a) **Auth gate is enabled only when OAuth is configured or in the gated test mode**: `authRouteGateEnabled = authConfigured || authTestMode` (`app.js:1409`); otherwise legacy local trust = any process that can pass the loopback host/origin checks is treated as owner for many routes. `server.js:15-23` refuses non-loopback unless `SHALL_ALLOW_REMOTE=1` AND `SHALL_API_TOKEN` set. (b) **Egress enforcement off by default** (`egressRuntime.js:21-25`; `app.js:877,958`). (c) **Update signing trust has no production injection**: `app.js:815` default `updateSigningTrust = null`; `updateSigningGate.js:13-16` says there is no bundled key/default trust → owner update routes answer 503 (`unavailable`); `grep` finds no non-test `updateSigningTrust` injection in `server.js`/packaging. (d) Tokenless legacy mode has no per-request auth; local malware/drive-by (origin fence helps browser CSRF, not local process). |
| **Known defects** | Default-off gate and egress; no production signing/notarization or trust anchor; unkeyed SHA-256 evidence seals (W581-F2 acceptance boundary except keyed path); restore F4 remainders (124 tables) and no re-approval reconciliation UI/API (D01-9-R3); symmetric backup passphrase MAC cannot attest the host (D01-9-R1); Keychain STOP means full macOS suite not rerun; 5 Keychain tests excluded; Windows/mobile unavailable; D-03 cannot detect incidents. No W6xx-specific new code defect found in this read-only pass. |
| **Missing functionality** | Production signing identities + notarization + published artifacts; owner decision on legacy local-trust boundary; default-on egress; a real security event/incident store/classifier; privacy retention/erasure; secret-rotation policy; documented threat model; independent penetration test; W581 F2/F4 acceptance closure. |
| **Duplication risks** | Two egress/classification layers (`shall-classification` guard vs `egressRuntime` policy); two update-signing implementations (`updateSigningGate` route gate vs `scripts/shall-updates.mjs` engine gate) intentionally mirrored; auth gates duplicated in the central middleware plus per-route `authIsInstanceOwner` checks; `v64-security-matrix` vs many smaller security suites overlap. |
| **Bottlenecks** | OAuth depends on external Google configuration; no local session bootstrap when auth not configured; in-process origin/host checks only; full security matrix is expensive (270 probes) and not part of default L4 (opt-in?). |
| **Remediation** | (1) Decide and enforce readiness mode: default local = explicit single-user trust, or require auth; (2) enable egress enforcement by default after migrating default policy; (3) inject production signing trust + ship signed/notarized artifact; (4) record W581 F2/F4 owner acceptance and close/rebalance 124-table remainder; (5) lift Keychain STOP on owner approval, run full suite; (6) add incident ledger/alert; (7) run security matrix at HEAD with evidence. |
| **Priority** | **P0** |
| **Complexity** | **L** |
| **Effort estimate range** | **10–20 engineer-days** (excludes certificate acquisition and third-party pentest) |
| **Owner area** | Platform security |
| **Acceptance criteria** | · A documented default threat model; when auth is unconfigured the UI/status explicitly says local-owner trust; auth-configured tests prove 401/403 on all data routes. · Egress default-deny with remote allow-list active on fresh state (test). · `updateSigningTrust` is injected by the packaged entrypoint with real trusted keys; unsigned/missing-sig candidate is refused; signed candidate verifies. · W581 F2/F4 decision recorded; 5 Keychain tests run or explicit waiver recorded; security matrix green at HEAD with evidence. · No secret scan findings. |
| **Required validation** | v64 security matrix 11/11 (+evidence at HEAD), egressPolicy 19/19, boundary/permission suites, update-signing suites (4 files), Keychain tests where allowed, full L4 + macOS lane, secret-scan. |
| **External blockers** | Founder/owner decision on W581 F2/F4 acceptance & local-trust boundary; Apple Developer signing/notarization credentials/identity; macOS Keychain unlock; Windows/mobile hardware; human security review/pentest. |
| **Target milestone / wave** | Recommended: **M1 — Governance & isolation hardening**, Wave **W1 — default-on authority** (proposed) |

### 33.1 F1–F6 / owner-mutation residuals (state at HEAD)

- **F1–F6 review fixes are in HEAD** (rechecked in `D01…:76-87`): F1 expiry recheck at claim/delivery cancels (`scheduleExecutor.js:492-520`); F2 non-requester cannot burn `schedule.run_now` (`missionControlUseCases.js:458`); F3 EN+AR copy; F4 retry suppression when `requires_approval===1` (`scheduleExecutor.js:687-698`); F5 content-free approval context audit row; F6 schedule mutations owner-only (`schedules.js:947,1340,1428,1452,1484,1530`). Our `v7-schedule-run-now-approval + v7-schedule-grid-approval + v10-w745-schedule-owner-authz` run is 31/31 PASS at HEAD.
- **"owner-mutations" residual as a literal phrase is not present in this worktree's docs.** The substance found: F6 is fixed; the still-open part is the **default local owner trust** (auth gate skipped when OAuth unconfigured, loopback host/origin fence only) — see §33 record. Treat that as the residual to disposition.
- **Keychain STOP:** latest checkpoint (CP-358) preserves it; full local macOS suite not rerun after the prompt; L4 is the Linux container lane. `docs/implementation/L4_SKIPPED_TEST_CLASSIFICATION_2026-12-25.md:1-20` records 170 skipped (54 non-darwin incl. 5 keychain; 94 opt-in Chromium).
- **W581-F2 / F4 acceptance OPEN** (`D01…:93-95`): symmetric passphrase MAC, legacy-unkeyed blocked, 124 F4 remainder tables, goal_approvals epoch/re-approval with no reconciliation UI.

---

## 7. Capability 34 — Reliability & Distributed Execution Correctness

| Field | Record |
|---|---|
| **Capability ID / name** | **34 — Reliability & Distributed Execution Correctness** |
| **Business purpose** | Work survives crashes/restarts/concurrency; retries stay bounded; no duplicated side effects; the owner can recover stuck work. |
| **Engineering purpose** | Locks/leases, heartbeats, fencing, idempotency keys, retry/backoff/classification, dead-letter/manual recovery, outbox ordering. |
| **State** | **4 — partially implemented** (strong scheduler/lease/recovery + S-03 schedules; general execution retry/fencing incomplete; single writer) |
| **Module / repo** | ShallControlCenter · `packages/shall-execute/src/scheduler.js` (1,389 L; leases), `packages/shall-product/src/scheduleRetry.js` (348 L), `schedules.js` (3,044 L), `apps/local-runtime/src/scheduleExecutor.js` (848 L), `promptQueueOperations.js`, `goalPromptWorker.js`, `offlineOutbox.js` (1,397 L) |
| **Architectural owner** | Execution/scheduler reliability (`packages/shall-execute` + prompt queue runtime) |
| **Dependencies** | SQLite transactions (`BEGIN IMMEDIATE`), `prompt_runs` lease columns, `schedule_events` append-only retry state, `schedule_runs`, outbox tables, system clock, scheduler single process |
| **Integration points** | `DurablePromptScheduler.start()` `:199-205` → `recoverExpired()` `:457-504`; claim `#claimNext` `:1111`; heartbeat `:1262`; monitor `:1277`; finalize `:1294`; `scheduleExecutor` failure classification and retry; `outbox` dispatch; `promptQueueOperations` admit/release/pause; `goalPromptWorker` claim; `stopControl` barriers. |
| **Test coverage measured** | **Ran here, passed:** `packages/shall-execute/test/scheduler-v3.test.js` + `recovery-concurrency.test.js` 10/10; `v7-schedule-retry-policy.test.js` 6/6 + `v7-schedule-retry-backoff.test.js` 15/15; `v7-schedule-run-now-approval/grid/owner-authz` 31/31; `offlineOutbox` (+health) 44/44; `v7-boundary-*` 24/17 etc. related. **Not run:** stress/load/opt-in crash suites; full L4. |
| **Runtime evidence** | D-03 baseline: `queue_persistence = NOT_EXERCISED` (0 prompt_runs, 0 schedule_runs), `agent_recovery = NOT_EXERCISED`, `recovery_drill_outcomes = NOT_EXERCISED` (0 recovery_tests). No killed-process/restart experiment at HEAD. |
| **Security implications** | A stale lease is reclaimed without a monotonic fencing token: the only ownership check is `lease_owner = this.ownerId` (`scheduler.js:1266,1296`). If a lost-lease worker already caused an external side effect, no boundary can undo it. Cooperative abort is the only stop. Retry must never auto-run auth/approval/permanent failures (it is enforced in `scheduleRetry.js:44`, `scheduleExecutor` F4). |
| **Known defects** | (1) S-03 retry applies **only** to `schedule_runs`; failed prompt runs and outbox have their own logic and the prompt queue has no automatic retry/backoff (`retryPrompt` is a manual API, `promptQueueOperations.js:646`). (2) No monotonic fencing token; DB finalization is guarded by owner string (good) but external side effects are not idempotent/fenced. (3) SQLite single-writer / single process assumption; "distributed" is same-DB only. (4) Outbox ordering is head-of-line per scope; blocked entry stops later entries (`offlineOutbox.js:1-45`). (5) No chaos/kill/restart tests in default suite at HEAD; only doc/claims. (6) `scheduleRetry` classifies "unknown" as retryable (bounded) — a judgment call. |
| **Missing functionality** | Unified retry/backoff for prompt queue and outbox; fencing token carried to side effects/idempotency key per operation; DLQ UI/API beyond schedules; circuit breaker outside schedules; worker liveness watchdog integration (admission only); multi-process claim protocol for other DB backends; latency/age metrics for queue (see §32). |
| **Duplication risks** | Two retry implementations (`scheduleRetry` vs `offlineOutbox` backoff); two claim mechanisms (`DurablePromptScheduler.#claimNext` and `promptQueueOperations` send-now/send-really); retry states in `schedule_events` while prompt attempts live in `prompt_runs.attempts`; multiple stop/abort paths. |
| **Bottlenecks** | Single SQLite writer; claim scan includes JSON `json_each(dependencies_json)` + correlated subqueries per tick (5 s default poll, `DEFAULT_RESOURCE_SAMPLE_INTERVAL_MS=5_000` `scheduler.js:30`); heartbeat writes every ≤5 s; at high queue size claim SQL is heavy; resource sampling invokes OS commands. |
| **Remediation** | (1) Apply S-03 retry policy (pure `scheduleRetry`) to prompt queue + outbox via one shared table; (2) add fencing token + idempotency keys on side effects; (3) crash/restart and duplicate-side-effect tests; (4) dead-letter/recovery UI; (5) reference the prompt queue's ownership invariants in a written concurrency model. |
| **Priority** | **P1** |
| **Complexity** | **L** |
| **Effort estimate range** | **8–15 engineer-days** |
| **Owner area** | Execution/scheduler reliability |
| **Acceptance criteria** | · A failed prompt run is retried with bounded exponential backoff, budget, breaker, Retry-After, dead-letter + manual recovery; auth/approval/validation never auto-retried. · A reclaimed-lease worker's late state writes cannot overwrite the new owner and its external effects are deduped by an operation idempotency key. · Kill-and-restart test: exactly one finalization and no duplicate prompt for the same commandId. · Queue age / retry count metrics are exposed. |
| **Required validation** | scheduler-v3 + recovery-concurrency 10/10; retry policy 6 + backoff 15; new crash/fence tests; full L4 at final SHA. |
| **External blockers** | None technical. Real multi-machine distributed execution is out of scope for the local-first architecture (document as deferred). |
| **Target milestone / wave** | Recommended: **M2 — Integrity & observability hardening**, Wave **W2 — reliability** (proposed) |

---

## 8. Capability 35 — Performance & Resource Efficiency

| Field | Record |
|---|---|
| **Capability ID / name** | **35 — Performance & Resource Efficiency** |
| **Business purpose** | Keep the local app responsive and resource-bounded, avoid disk/RAM exhaustion and regression as features land; give release decisions real numbers. |
| **Engineering purpose** | Reproducible measured baselines, benchmark/perf scripts, budgets, resource sampling/adaptive concurrency, worktree/L4 durations. |
| **State** | **4 — partially implemented** |
| **Module / repo** | ShallControlCenter · `packages/shall-execute/src/resources.js` (709 L; sampling + `recommendConcurrency`), `apps/local-runtime/test/v7-perf-targets.test.js` (opt-in), `scripts/a11y-perf-audit.mjs`, `packages/shall-benchmarks` (model-code benchmarks, 517 L), `scripts/local/pipeline.mjs` (budgeted L0–L4), `scripts/local/worktree-hygiene.mjs`, `scripts/local/operational-observation.mjs` (D-03) |
| **Architectural owner** | Performance/resource efficiency area (scheduler resource controller + local pipeline) |
| **Dependencies** | OS sampling (`os.freemem`, `vm_stat`, `ps`), `performance.now`, Playwright/Chromium for the opt-in perf test, Go toolchain for model benchmark checks, `du`/`git` for worktree hygiene |
| **Integration points** | Scheduler `:284,519-543` re-evaluates resource gate per claim; `resources.js:452-709` `recommendConcurrency`; perf test `v7-perf-targets.test.js:194`; D-03 collector every 60 s; `pipeline.mjs:44-48` budgets (`L4_DEFAULT_BUDGET_SECONDS=900`, `CI_TEST_BUDGET_SECONDS`); worktree hygiene script |
| **Test coverage measured** | **Ran here:** pure core tests used by performance, incl. `executionPolicy` 18/18, scheduler 10/10; **resources tests not run here** (`packages/shall-execute/test/resource-profile.test.js`, `resources.test.js` — declared, not executed; no numbers claimed). **Opt-in `v7-perf-targets` is skipped by default** (`:60,101,194`) and was not run here. `a11y-perf-audit` requires Playwright/axe paths, not run. |
| **Runtime evidence** | `reports/evidence/v7-perf-targets-2026-12-22.json` (HEAD `4ed7b055`, Apple M5 Pro, arm64, temp runtime + headless Chromium, opt-in): warm interaction p95 **35 ms** (n=20, target ≤200), cold composer p95 **125.865 ms** (n=12, target ≤5000), persisted stop barrier p95 **2.374 ms** (n=12, target ≤1000); all three targets met. Limits in that artifact: single machine/run, no CI/A-B, scheduler NOT started (no model/provider), warm/cold definitions narrow, no large history, no CPU/battery/latency under load. **L4 evidence:** CP-358 at `6287effa` 6184 tests / 6014 pass / 0 fail / 170 skip / **707,677 ms**; prior `1e87ea34` 6120 / 5950 / 0 / 170 / 454,253.99 ms. **Worktree hygiene:** 741→242 worktrees, 500 removed, 76.22 GiB reclaimed, wall **429.746 s** (du-worktrees mean 46.6 s, git status 1481 calls median 44 ms/p95 93 ms; after: worktreeList median 133 ms). **D-03:** runtime RSS 94.3 MB, disk 95.64% (attention high), 741 worktrees — the load/pressure evidence is thin. |
| **Security implications** | Disk exhaustion (95.64% observed) can break SQLite writes (there is a disk-full retry path); performance measurements run against temp fixtures only; benchmarks spawn child processes (`shall-benchmarks` uses `npm/go/python` and `process.env`, a supply-chain/perf risk); no secrets in perf artifacts. |
| **Known defects** | No k6/autocannon/load harness (grep only finds unrelated lockfile/report text); no continuous latency metric; no large-queue/long-history test; no CPU/battery or peak Chromium memory numbers; perf evidence predates HEAD and is opt-in; `shall-benchmarks` is about model coding score (latency/token/s), **not** product throughput; no per-route API p95; no regression gate in L4; `a11y-perf-audit` depends on external Playwright/axe paths. |
| **Missing functionality** | A committed, reproducible perf suite (load/endurance/soak + p50/p95/p99 at API/queue/DB level), baseline per SHA stored with CI gating/thresholds, large dataset generator (10k+ prompts), resource metrics export, memory-leak checks, disk-growth budget, browser memory/CPU. |
| **Duplication risks** | Three separate measurement sources (`v7-perf-targets`, `a11y-perf-audit`, `shall-benchmarks`) with different conditions and no shared baseline schema; D-03 repeats CPU/RSS/disk sampling with different semantics than scheduler `resources.js`. |
| **Bottlenecks** | No load harness → unknown bottlenecks under concurrency; SQLite claim SQL with JSON; single writer; D-03 only checks; `du-worktrees` is expensive (46.6 s per call); disk 95.64% high. |
| **Remediation** | (1) Commit a baseline run at HEAD and record hardware/conditions; (2) add a load harness (k6 or autocannon) for queue/API; (3) add regression thresholds to pipeline; (4) extend D-03 to measure worktree bytes and load; (5) profile scheduler claim/heartbeat; (6) keep model benchmarks separate and labelled. |
| **Priority** | **P2** |
| **Complexity** | **M** |
| **Effort estimate range** | **4–8 engineer-days** |
| **Owner area** | Performance / resource efficiency |
| **Acceptance criteria** | · A rerunnable benchmark at the current SHA for the three E3 targets (cached/mock model, not opt-in only). · At least one load test: N queued prompts / concurrency 2 with p95 claim→start, error rate, RSS, CPU; thresholds in the pipeline. · Regression gate fails L4 on a documented % regression (owner-set). · D-03 tracks worktree bytes and throughput under load. · Model-benchmark results clearly separated from system performance. |
| **Required validation** | Run perf targets + new load harness on temp DB, capture hardware/commit/date; run resources tests; run L4 with the new budget/thresholds; rerun D-03 baseline. |
| **External blockers** | No dedicated load-test machine; opt-in Chromium must be available; Windows/mobile not available. No external purchase needed for k6/autocannon (local OSS), but dependency approval required. |
| **Target milestone / wave** | Recommended: **M3 — Measured performance baseline**, Wave **W3** (proposed) |

---

## 9. Reusable existing code (do not rebuild)

| Reuse | Where | Why |
|---|---|---|
| Pure unified decision core | `packages/shall-product/src/executionPolicy.js` (18/18) | Already covers deny > require_approval > allow, 8 boundaries, digest-bound approvals, fail-closed unknown facts; the natural single authority. |
| Tamper-evident state envelope | `apps/local-runtime/src/executionPolicyRuntime.js:348-397` | Adjacent row + sha256 + schema/version + seq; can become keyed/signed & append-audited. |
| Boundary facade | `apps/local-runtime/src/executionBoundaryFacade.js` | Composes policy + spending + egress; reuse for all sinks. |
| Permission modes & grants | `packages/shall-product/src/permissions.js` | Auto/manual/full_admin, TTL grants, one-shot manual proposals (4/4 tests). |
| RBAC/ABAC service | `packages/shall-product/src/principalAuthorization.js` (15/15) | Roles matrix, accessibleIds, list pagination filtering; reuse as membership predicate feeding `evaluateExecution`. |
| Schedule approval binding | `packages/shall-product/src/scheduleApproval.js`, `scheduleExecutor.js:492-556` | Digest-bound, single-use, expiry recheck pattern to generalise. |
| S-03 retry/backoff pure functions | `packages/shall-product/src/scheduleRetry.js` (21 tests incl. backoff) | Use for prompt queue/outbox; no new retry module. |
| Scheduler leases | `packages/shall-execute/src/scheduler.js:1111-1330` | `BEGIN IMMEDIATE` claim, `lease_owner` condition, heartbeat, recoverExpired, per-project fairness. |
| Durable outbox | `packages/shall-product/src/offlineOutbox.js` | Outbox ordering/idempotency/reconciliation patterns + commandId. |
| Store / migration / backup | `packages/shall-store/src/migrate.js`, `packages/shall-backup` | Transactional migration, WAL+FK, encrypted backup, restore verify (ran 6 + 38 + 11 here). |
| Restore hardening | `apps/local-runtime/src/isolatedRestoreService.js` | F4 39-table hardening lists; epoch gating; reuse patterns for retention. |
| Diagnostics | `packages/shall-product/src/runtimeDiagnostics.js` (34/34) + `health.js` | Whitelisted serialization/size cap; use as log-field allowlist. |
| D-03 collector | `scripts/local/operational-observation.mjs` | 19-field sampler, `NOT_EXERCISED` honesty vocabulary, attentionSignals; add tests/wiring. |
| Security matrix harness | `apps/local-runtime/test/v64-security-matrix.test.js` (11/11) | Temp `createApp`, loopback IdP, owner/second/third probes, table snapshots; extend for default-on tests. |
| Resource controller | `packages/shall-execute/src/resources.js` | `sampleResources` + `recommendConcurrency` with pressure/disk/swap/thermal gates. |
| Local pipeline budgets | `scripts/local/pipeline.mjs` | L0–L4 plan/execute + budget env; add perf thresholds. |
| Owner-only auth gate | `app.js:2217-3616` | Already per-resource authorize + default-deny; extend coverage list. |

---

## 10. Quick wins (S, low-risk; each still needs a test)

1. **Default the owner path to `isolated` env** — change `app.js:6015` (and `:10610`) to always `'isolated'`; run `v64-exec-env` (still asserts legacy only for explicit mode). Update docs/threat model. *S.*
2. **Audit every policy mutation** — wrap `addRule/createGrant/createApproval/revoke/switchOwnerAccount/reset` in `executionPolicyRuntime.js` to `INSERT INTO audit_events` (id, action, payload hash, seq). No schema change. *S.*
3. **Request ID + one JSON log line for mutations** — Hono middleware set `x-request-id`, log `{ts, requestId, method, path, status, durationMs}` only (no body). Add test. *S–M.*
4. **Unit-test D-03 collector** — `updateSummary`/`deriveFields`/`appendSample` (they are exported) with a synthetic sample; assert `NOT_EXERCISED` is not counted as success; assert summary counts. Add npm script `local:observe`. *S.*
5. **Add `data-migration.test.js` expectations for 0070/0071** (3 stale failing tests observed). Keep the migration list pinned to current files. *S.*
6. **Show unified policy status in `/api/v1/health` / diagnostics** — add `policyEnforcement: inactive|active`, already available from `v7Policy.status()`. *S.*
7. **Publish route→gate coverage** — script enumerates `app.<method>(` routes and shows which have a boundary sink gate; add a test that the number does not regress. *S.*
8. **Document / pin migration gap 0068 and add checksum column** — `schema_migrations.content_sha256`; migrate applies uses it. *S–M.*
9. **Fix plugin env to allow-list** — switch `localToolEnv` to `SAFE_INHERIT_KEYS` pattern like `executionEnvironment.js`. *S.*
10. **Add labels in reports** — rename `sandboxWalkthrough` in docs to "safe onboarding walkthrough" to avoid sandbox confusion (no code rename needed). *S.*

---

## 11. Concrete immediate tasks for the Lead (next wave, in order)

| # | Task | Scope (files) | Acceptance / validation |
|---:|---|---|---|
| B-T1 | **Make the unified boundary default-on** | `app.js:887,893`, `executionPolicyRuntime.js` seeding, tests | fresh DB + no env → `status.enforcement=active`; admission/claim/side-effect tests pass (existing + new); legacy behaviour explicitly pinned where needed |
| B-T2 | **Add policy-change audit + revision history** | `executionPolicyRuntime.js`, `audit_events`, new route GET `/api/v1/v7/policy/history`, tests | every mutation writes an audit row with seq + before/after hashes; history retrieval; tests |
| B-T3 | **Default owner env to isolated; add OS sandbox spike** | `app.js:6015,10610`; sandbox design/ADR; `codingAgent`/`ExecutionService` | env sentinel absent test; untrusted `npm test` cannot write outside root in sandbox; owner legacy only explicit |
| B-T4 | **Observability minimal slice** | `app.js` middleware, `/metrics`, `operational-observation.mjs` tests, npm script | requestId in logs; queue/approval counters; D-03 unit tests; 1 alert test |
| B-T5 | **Data lifecycle slice** | `migrate.js` checksum, scheduled backup, retention plan/apply, fix 3 stale tests | backup/verify/restore drill scheduled; retention dry-run; tests pass |
| B-T6 | **Record security dispositions** | `FOUNDER_DECISIONS` / decision register (Lead-owned) | W581 F2/F4 accept/reject; local-trust boundary decision; Keychain STOP/unlock; signing owner |
| B-T7 | **Reliability extension** | `scheduleRetry` reused by prompt queue/outbox; fencing token | retry on prompt failure + no auto-retry auth/approval; kill/restart test |
| B-T8 | **Perf baseline at HEAD** | new harness + commit evidence; pipeline thresholds | load p95 + RSS/CPU; evidence has SHA/hardware/date |

---

## Appendix A — Measured test runs at HEAD c6b88732 (this audit)

Exact aggregate command (with temporary resolver hook mapping `@shall/*` to local packages; 347 tests, all exit 0, 17.2 s):

| Suite(s) | Result |
|---|---:|
| `v7-schedule-retry-policy.test.js` | 6 pass |
| `v7-schedule-retry-backoff.test.js` | 15 pass |
| `v7-schedule-run-now-approval.test.js` + `v7-schedule-grid-approval.test.js` + `v10-w745-schedule-owner-authz.test.js` | 31 pass |
| `v7-execution-boundary-facade.test.js` + `v7-p003-runtime-permission-matrix.test.js` + `v7-p003-permission-admin-safety.test.js` + `v6-permissions.test.js` | 24 pass |
| `v7-boundary-sink-coverage.test.js` + `v64-exec-env.test.js` + `v64-exec-isolation.test.js` | 17 pass |
| `v64-security-matrix.test.js` | 11 pass |
| `packages/shall-product/test/executionPolicy.test.js` | 18 pass |
| `packages/shall-product/test/permissions.test.js` | 4 pass |
| `packages/shall-product/test/principalAuthorization.test.js` | 15 pass |
| `packages/shall-product/test/runtimeDiagnostics.test.js` | 34 pass |
| `packages/shall-product/test/egressPolicy.test.js` | 19 pass |
| `packages/shall-product/test/sandboxWalkthrough.test.js` | 23 pass (onboarding core; not sandbox) |
| `packages/shall-product/test/health.test.js` + `offlineOutbox.test.js` | 44 pass |
| `packages/shall-store/test/store.test.js` | 6 pass |
| `packages/shall-backup/test/backup.test.js` | 7 pass |
| `packages/shall-backup/test/encryptedBackup.test.js` + `auxiliary-profile-stores.test.js` | 31 pass |
| `packages/shall-backup/test/app-state-roundtrip.test.js` | 11 pass |
| `packages/shall-policy/test/policy.test.js` + `approvals.test.js` | 10 pass |
| `packages/shall-execute/test/safety-units.test.js` | 11 pass |
| `packages/shall-execute/test/scheduler-v3.test.js` + `recovery-concurrency.test.js` | 10 pass |
| **Total** | **347 pass · 0 fail · 0 skipped** |

**Also executed but NOT counted as pass:**

- Fresh in-memory `node:sqlite` migration: 70 files applied → 176 tables, 410 indexes, 63 triggers, `PRAGMA quick_check = ok`, `foreign_key_check = []`.
- `packages/shall-backup/test/data-migration.test.js`: **13 pass / 3 fail** — failures are stale expected-migration-list assertions (expected list lacks 0070/0071). Product migration succeeds; do not read as product failure.
- `apps/local-runtime/test/v63-diagnostics-api.test.js` + `v5-health-api.test.js`: **6 pass / 1 fail** — the one test spawns the real CLI runtime and fails in this node_modules-less worktree; environmental, not a product assertion.
- Not run (by design): opt-in Chromium/E2E/perf tests, full L4 at HEAD, Keychain-dependent tests (STOP), production signing, live OAuth, live model.

**Evidence artifacts cited but not produced at this HEAD (EVIDENCE_ARTIFACT):** `reports/evidence/v7-perf-targets-2026-12-22.json` (HEAD `4ed7b055`), `reports/evidence/d03-operational-observation-baseline-2026-12-25.json` (base `1e87ea34`), `reports/evidence/worktree-hygiene-2026-12-25.json`, `docs/implementation/CURRENT_CHECKPOINT.md:5` (CP-358 L4 at `6287effa` 6184/6014/0/170, 707,677 ms), `docs/implementation/L4_SKIPPED_TEST_CLASSIFICATION_2026-12-25.md:1-20` (170 skipped classified, L4 1e87ea34 6120/5950/0/170, 454,253.99 ms), `docs/implementation/workstreams/v64-security-matrix.md` (270 probes, 33 groups at 2026-12-22).

## Appendix B — Key search results (negative evidence)

| Claim | Search at HEAD | Result |
|---|---|---:|
| No OS sandbox primitive in the execution path | `grep -rn 'sandbox-exec\|bubblewrap\|firejail\|seatbelt\|cgroup\|nsjail\|seccomp' packages/shall-execute/src apps/local-runtime/src packages/shall-plugins/src` | 0 |
| No structured request logs / tracing / metrics in app | `grep -rn 'requestId\|request-id\|traceparent\|opentelemetry\|prometheus\|x-correlation' apps/local-runtime/src/app.js` | 0 |
| No `/metrics` route | `grep -rn '"/metrics"' apps/local-runtime/src/app.js` | 0 |
| No console logging in app composition | `grep -c 'console\.' apps/local-runtime/src/app.js` | 0 (server.js: 5) |
| No policy UI | `grep -c 'v7/policy' apps/local-runtime/src/v3-client.js` | 0 |
| No MCP runtime | `grep -rn 'mcp' apps/local-runtime/src/app.js` | 0 (type only: `shall-plugins/src/index.js:9`) |
| Policy runtime has no audit calls | `grep -n audit apps/local-runtime/src/executionPolicyRuntime.js` | 0 |
| MCP/plugin/browser/agent isolation code | search above | only env/argv/cwd checks exist |

## Appendix C — Evidence anchoring (selected file:line)

- `packages/shall-product/src/permissions.js:9-13,38,62,99,129`
- `packages/shall-product/src/executionPolicy.js:58,66,192,649,712,944`
- `packages/shall-product/src/principalAuthorization.js:82-102`
- `packages/shall-policy/src/index.js:46,66,92,140,146,158,183`
- `apps/local-runtime/src/executionPolicyRuntime.js:17-19,265,371-380,458-530,602-710`
- `apps/local-runtime/src/executionBoundaryFacade.js:135,237,254,296,312,403,521`
- `apps/local-runtime/src/app.js:831,877,887,893,1044-1057,1409,3616,3662-3712,3818,5799-5810,5964-5978,6015,6055,6294,6415-6419,8601-8646,10589,10610,12972,13336,15579-15610`
- `apps/local-runtime/src/promptQueueOperations.js:113-118,235,313,341-374,380-470,646`
- `apps/local-runtime/src/goalPromptWorker.js:151-177`
- `packages/shall-product/src/scheduleApproval.js:1-34,130-232`
- `apps/local-runtime/src/scheduleExecutor.js:492-556,687-698`
- `packages/shall-product/src/schedules.js:947,1340,1428,1452,1484,1530`
- `packages/shall-product/src/scheduleRetry.js:28-45,100-132,241-340`
- `packages/shall-execute/src/scheduler.js:4-18,149,199-205,457-504,1111-1215,1262-1300`
- `packages/shall-execute/src/executionEnvironment.js:8-20,35,48,123-170`
- `packages/shall-execute/src/codingAgent.js:56-88,163-215`
- `packages/shall-execute/src/index.js:261-270,364-400`
- `packages/shall-plugins/src/local-adapters.js:33-48,110-135`
- `packages/shall-plugins/src/index.js:9`
- `apps/local-runtime/src/egressRuntime.js:21-25`
- `apps/local-runtime/src/updateSigningGate.js:13-16`; `app.js:815,12972`
- `packages/shall-store/src/migrate.js:13-42`; `packages/shall-store/migrations/` (70 files; 0068 absent; 0016 lines 4-7; 0009 lines 96-115; 0001 lines 201-235; 0050; 0063 lines 140-151)
- `apps/local-runtime/src/v7ContextBackup.js:1398-1443`
- `packages/shall-product/src/offlineOutbox.js:1-45`
- `packages/shall-product/src/runtimeDiagnostics.js:113,127`; `health.js`; `app.js:3818-3825,15579-15610`
- `scripts/local/operational-observation.mjs:1-47,1498`; `scripts/local/pipeline.mjs:44-48`; `scripts/local/worktree-hygiene.mjs`
- `apps/local-runtime/test/v7-perf-targets.test.js:4-10,60,101,194`
- `apps/local-runtime/test/v64-exec-env.test.js:296,388,478,562`
- `docs/implementation/D01_W581_F2_F4_ENGINEERING_CLOSURE_2026-12-25.md:76-95`
- `docs/implementation/CURRENT_CHECKPOINT.md:5`; `docs/implementation/L4_SKIPPED_TEST_CLASSIFICATION_2026-12-25.md:1-20`

## Appendix D — Reproduction of the 347-test run (no repo edits)

The worktree has no `node_modules`. The audit used a temporary ESM resolve hook (outside the repo, at `/tmp/shall-gap-b-resolve.mjs`) that maps `@shall/*` and its subpath exports to the same worktree's packages. It is **not** part of the repo; drop it in `/tmp` and delete it after use:

```js
// /tmp/shall-gap-b-resolve.mjs
import module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const repo = process.env.SHALL_GAP_B_REPO;
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@shall/')) {
      const rest = specifier.slice('@shall/'.length);
      const slash = rest.indexOf('/');
      const name = slash === -1 ? rest : rest.slice(0, slash);
      const sub = slash === -1 ? '.' : './' + rest.slice(slash + 1);
      const base = name === 'local-runtime' ? path.join(repo, 'apps', 'local-runtime') : path.join(repo, 'packages', name);
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8'));
        let target = pkg.exports ? (typeof pkg.exports === 'string' ? pkg.exports : pkg.exports[sub]) : null;
        if (target) {
          if (typeof target === 'object') target = target.import ?? target.default;
          return { url: pathToFileURL(path.join(base, target)).href, shortCircuit: true };
        }
      } catch {}
      return { url: pathToFileURL(path.join(base, 'src', 'index.js')).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
```

```bash
cd .worktrees/worker-768-gap-b
SHALL_GAP_B_REPO="$PWD" node --import /tmp/shall-gap-b-resolve.mjs --test \
  apps/local-runtime/test/v7-schedule-retry-policy.test.js \
  apps/local-runtime/test/v7-schedule-retry-backoff.test.js \
  apps/local-runtime/test/v7-schedule-run-now-approval.test.js \
  apps/local-runtime/test/v7-schedule-grid-approval.test.js \
  apps/local-runtime/test/v10-w745-schedule-owner-authz.test.js \
  apps/local-runtime/test/v7-execution-boundary-facade.test.js \
  apps/local-runtime/test/v7-boundary-sink-coverage.test.js \
  apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js \
  apps/local-runtime/test/v7-p003-permission-admin-safety.test.js \
  apps/local-runtime/test/v6-permissions.test.js \
  apps/local-runtime/test/v64-exec-env.test.js \
  apps/local-runtime/test/v64-exec-isolation.test.js \
  apps/local-runtime/test/v64-security-matrix.test.js \
  packages/shall-product/test/executionPolicy.test.js \
  packages/shall-product/test/permissions.test.js \
  packages/shall-product/test/principalAuthorization.test.js \
  packages/shall-product/test/runtimeDiagnostics.test.js \
  packages/shall-product/test/egressPolicy.test.js \
  packages/shall-product/test/sandboxWalkthrough.test.js \
  packages/shall-product/test/health.test.js \
  packages/shall-product/test/offlineOutbox.test.js \
  packages/shall-store/test/store.test.js \
  packages/shall-backup/test/backup.test.js \
  packages/shall-backup/test/encryptedBackup.test.js \
  packages/shall-backup/test/auxiliary-profile-stores.test.js \
  packages/shall-backup/test/app-state-roundtrip.test.js \
  packages/shall-policy/test/policy.test.js \
  packages/shall-policy/test/approvals.test.js \
  packages/shall-execute/test/safety-units.test.js \
  packages/shall-execute/test/scheduler-v3.test.js \
  packages/shall-execute/test/recovery-concurrency.test.js
# result at HEAD c6b88732: tests 347 · pass 347 · fail 0 · skipped 0 · duration_ms 17224.5
```

Fresh-DB schema check (no repo edits; uses `node:sqlite`):

```bash
node --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
for (const f of readdirSync('packages/shall-store/migrations').filter(f=>f.endsWith('.sql')).sort()) {
  db.exec('BEGIN'); db.exec(readFileSync('packages/shall-store/migrations/'+f,'utf8')); db.exec('COMMIT');
}
console.log(db.prepare(\"SELECT count(*) c FROM sqlite_master WHERE type='table'\").get().c, db.prepare('PRAGMA quick_check').all());
"
# fresh c6b88732: 176 tables; quick_check ok; 410 indexes; 63 triggers; foreign_key_check []
```

