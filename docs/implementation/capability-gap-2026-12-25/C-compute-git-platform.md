# Phase Zero P0 Capability Gap Analysis — Cluster C

**Compute · Git orchestration · Model routing · Cost intelligence · Self-hosted AI runtime · Deployment · Local CI**

- **Repo:** ShallControlCenter · **Worktree:** `.worktrees/worker-769-gap-c`
- **Branch:** `swarm/gap-c-compute-git-platform` · **HEAD:** `c6b887321a2b028ccdc5d95cddb178f881e04081`
- **Tree:** `tree-5b69afa374319480` · **Cluster:** C · **As of:** 2026-12-25 (Asia/Dubai)
- **Mode:** READ-ONLY audit. Added only this Markdown file and its JSON sibling in this directory. No product/tests/existing docs edited; no install/network/push/fetch/GitHub/credentials/Keychain/live data; no tests executed (no node_modules).
- **JSON:** `C-compute-git-platform.json` (same data; machine-readable).

> **One-line result:** seven capabilities scored with states 1–12. Six are state 4 (partial); **deployment is state 7 (implemented but unavailable in the installed app)**. Strong, tested cores exist, but several are unreachable from the installed app or disconnected from dispatch. There are no state 1 claims in this cluster.

## 1. Classification states (exact founder scale)

| State | Meaning |
|---:|---|
| 1 | implemented+integrated+tested+operationally verified |
| 2 | implemented+tested but not operationally verified |
| 3 | implemented but not fully integrated |
| 4 | partially implemented |
| 5 | implemented but architecturally inadequate |
| 6 | implemented with critical defects |
| 7 | implemented but unavailable in installed application |
| 8 | planned but not implemented |
| 9 | missing entirely |
| 10 | blocked by genuine external dependency |
| 11 | intentionally deferred |
| 12 | deprecated/redundant |

A capability gets one primary state. `subStates` in the JSON and the sub-capability table in each section show mixed maturity inside it — a capability can have an API-tested core while its execution or dispatch path is missing (state 9) or intentionally deferred (state 11).

## 2. Executive summary

| # | Capability | State | Priority | Complexity | Effort estimate | Owner area |
|---:|---|---:|---|---:|---|---|
| 9 | Distributed Compute Orchestrator | **4** — partially implemented | P1 | XL | 25–45 person-days | Distributed compute / runtime platform |
| 10 | Intelligent Git Orchestration | **4** — partially implemented | P1 | L | 10–20 person-days | Git / worktree / integration platform |
| 13 | Intelligent Model Router | **4** — partially implemented | P1 | L | 10–18 person-days | Model routing / provider integration |
| 14 | AI Cost Intelligence | **4** — partially implemented | P1 | L | 8–15 person-days | Spending authority / cost governance |
| 23 | Self-Hosted AI Runtime | **4** — partially implemented | P1 | L | 6–12 person-days | Local inference runtime |
| 25 | Intelligent Deployment Engine | **7** — implemented but unavailable in installed application | P0 | XL | 15–30 person-days + Apple signing lead time | Release / deployment / updater |
| 38 | Local CI & Engineering Productivity | **4** — partially implemented | P2 | M | 5–10 person-days | Engineering productivity / local CI |

**Scale map:** 4 = partially implemented; 7 = implemented but unavailable in the installed application. Full per-capability evidence and remediation follow in §5.

## 3. Top 5 actionable P0/P1 gaps

### G1 — Installed app has no usable update path and no deployment history

**Priority P0 · Complexity XL · Effort 15–30 person-days + Apple signing lead time · Capabilities:** 25

**Why now:** The shipped content updater refuses a real .app (unsupported_app_bundle/unsupported_symlink), app-bundle-updater is an unwired ad-hoc prototype (no Developer ID/notarization), update routes need SHALL_UPDATE_ROOT + injected trust (no default), and installed Dev 6287effa / Stable ece4f6b6 are 20/19 commits behind HEAD. There is no deployment ledger. This is a release-safety gap.

**Immediate action:** Decide signed-bundle posture; wire a signed/notarized bundle updater with crash journal behind owner routes, and add a deployment-history ledger + record every guarded deploy/update. Re-deploy Dev/Stable from a fresh L4 at HEAD in parallel.

**Key files:** `apps/local-runtime/src/app.js:13019-13105` · `scripts/shall-updates.mjs:334,483` · `scripts/app-bundle-updater.mjs:1-23` · `apps/local-runtime/src/updateSigningGate.js:1-40` · `scripts/deploy-macos-dev.sh:1-70` · `docs/implementation/workstreams/v64-app-bundle-update.md`

**Acceptance criteria:**
- [ ] Temp-copy real .app: signed candidate preview→consent→apply→codesign --verify exit 0→launch/health OK→byte-exact rollback.
- [ ] Deployment history records commit/artifact sha/L4 digest/outcome for Dev+Stable.
- [ ] Dev/Stable installed at audited HEAD with matching observed tree.

### G2 — Unified spending gate is DEFAULT OFF and has no UI; no forecast

**Priority P1 · Complexity L · Effort 8–15 person-days · Capabilities:** 14

**Why now:** SHALL_V7_UNIFIED_SPENDING and legacy SHALL_V7_BUDGET_ENFORCEMENT both default false and no packaging path sets them, so prompt dispatch has no budget gate by default. Enabling the flag causes the legacy Budget page to hit refused /v7/budget routes; no /v7/spending UI exists. Forecast is absent and outcomeEconomics usage is a second unreconciled ledger.

**Immediate action:** Owner-approved default-on decision; wire Settings Budget to /api/v1/v7/spending/* with flag-safe redirect; add forecast built only from recorded usage kinds; reconcile/deprecate duplicate usage ledgers.

**Key files:** `apps/local-runtime/src/app.js:824-832,6863,8256-8340` · `apps/local-runtime/src/v3-client.js:18183-18250,18564` · `packages/shall-product/src/spendingAuthority.js:111,1564-1976` · `apps/local-runtime/src/spendingRuntime.js` · `packages/shall-product/src/outcomeEconomics.js:125-141`

**Acceptance criteria:**
- [ ] Flag ON: Budget UI shows status/budgets/reservations/receipts/unknown/billing permissions without any 409.
- [ ] Unbounded paid prompt blocked when enforcement ON; bounded request exactly one reservation.
- [ ] Forecast from recorded measured/estimated only, unknown excluded; one receipt id reconciles ledgers.

### G3 — V7 model routing inventory/policy/explain are planning-only; failover module is never imported

**Priority P1 · Complexity L · Effort 10–18 person-days · Capabilities:** 13

**Why now:** Prompt dispatch uses roleRouting/roleSelection + routing_prefs, not the V7 providerRouting inventory/policy/decide/explain. They can disagree. failoverRouting.js (34 tests) states it is intentionally not imported anywhere, so no automatic failover exists. Health/credential status is owner-supplied; static capability tables are not probed. Routing can stamp an arbitrary online remote device as deviceId.

**Immediate action:** Create ONE routing source of truth for dispatch+explain (behind a flag), persist the actual decision on prompt_runs; wire failoverRouting on provider failure with bounded attempts; add live health/credential probe join and set deviceId null unless executed.

**Key files:** `apps/local-runtime/src/app.js:6267,9916-9935` · `packages/shall-router/src/roleRouting.js:1-12,122-142` · `packages/shall-router/src/failoverRouting.js:1-13` · `packages/shall-product/src/providerRouting.js:1020-1341` · `apps/local-runtime/src/v7RoutingTeamRuntime.js:16-22`

**Acceptance criteria:**
- [ ] Same decision used by dispatch and explain; prompt_runs stores provider/model/source/rationale.
- [ ] Provider failure → bounded failover tested; local-only classes never route remote.
- [ ] Stale/unknown health/credential blocks selection; no deviceId without real executor.

### G4 — Compute orchestrator has registry + leases but no execution plane, scheduling, failover or verified worker trust

**Priority P1 · Complexity XL · Effort 25–45 person-days · Capabilities:** 9

**Why now:** ComputeNetworkService records leases and worker-reported claims/receipts only (worker_reported_only, coordinatorExecutes:false); no worker daemon exists, no scheduler/routeForRole calls it; no failover/reconnection; availabilitySchedule never read; power/thermal local flags are not connected. verifyNodeToken returns true for null hash; worker tokens have no default expiry and live in localStorage. Device heartbeat never verifies the Ed25519 signature, and the device agent payload doesn't match verifyDeviceRequest.

**Immediate action:** First close fail-open token/device-trust defects and add tests; then add a real local worker loop + scheduler placement + lease-expiry requeue/fencing; stop presenting deviceId as usable capacity until then.

**Key files:** `packages/shall-product/src/computeNetwork.js:56-283 (79)` · `apps/local-runtime/src/app.js:16021-16062,5595-5650` · `apps/local-runtime/src/v3-client.js:14671-14672` · `packages/shall-device/src/index.js` · `packages/shall-remote/src/index.js:55-77` · `scripts/shall-device-agent.mjs:57-61` · `packages/shall-router/src/roleRouting.js:122-130`

**Acceptance criteria:**
- [ ] Null-hash node rejected; token TTL enforced; no token in localStorage.
- [ ] Worker process claims+executes a bounded task in isolated worktree and submits hashed receipt.
- [ ] Scheduler places an eligible task on a compute node; expiry/revoke requeues once; no duplicate.
- [ ] Signed device heartbeat accept/reject/replay tests green.

### G5 — Git orchestration covers only v7 lifecycle candidates; no rollback of integrated work, no local merge train, manual untested hygiene

**Priority P1 · Complexity L · Effort 10–20 person-days · Capabilities:** 10

**Why now:** The real local git lifecycle integration is solid but only accepts a lifecycle run's uncommitted workspace candidate; enqueue/reject/requeue is owner API only (no UI). Integrated candidates cannot be rolled back (base_rollback_refused/cannot_reject_integrated), pr-train is GitHub-dependent and dormant, and hygiene/inventory scripts are untested/manual (741→242 worktrees, ~76 GiB reclaimed, regrew to 260 within hours; L4 ~11.8 min).

**Immediate action:** Add tests + scheduled worktree hygiene + disk threshold; add an audited revert-candidate path through the queue; generalise local branch/commit intake and add queue UI; make git/test child calls async with a cross-process lock.

**Key files:** `apps/local-runtime/src/lifecycleIntegration.js:1-31,43,63-69` · `packages/shall-product/src/integrationQueue.js:1119,1380` · `apps/local-runtime/src/app.js:10114-10128,5385-5495` · `scripts/local/worktree-hygiene.mjs:2-24` · `scripts/local/worktree-inventory.mjs:1-22` · `scripts/ci/pr-train.mjs:1-22` · `.github/workflows/ci.yml:1-17`

**Acceptance criteria:**
- [ ] Audited revert candidate integrates through the same queue; never rewrites history.
- [ ] Hygiene/inventory have temp-repo tests and a schedule; count/disk observable.
- [ ] Arbitrary local branch/commit candidate queues and shows state in UI; PR remains manual-only.
- [ ] Async git ops + cross-process lock prove no double claim.

## 4. Method, evidence labels and limits

- **Code:** Read packages/*/src, apps/local-runtime/src/app.js + v3-client.js, scripts/local, scripts/ci, migrations and tests at HEAD c6b88732 in the assigned worktree; verified git toplevel/branch/HEAD before writing.
- **Test counts:** test() declarations were counted statically with grep in the declared test files. This is not an instrumented coverage percentage. No tests were executed in this audit because the worktree has no node_modules and installing dependencies would violate the local-only/no-network scope.
- **Runtime evidence:** Only evidence already recorded at HEAD in reports/evidence and docs/implementation (plus one read-only git worktree list count) is cited. Evidence generated at earlier commits is marked by commit; it is not relabelled as HEAD verification.
- **Limits:** No live provider/model call, no installed-app UI operation, no GitHub API call, no Docker run, no full L4 rerun, no secrets/Keychain/live data.

**Evidence labels used:** `STATIC_CODE` (read at HEAD), `STATIC_TEST_COUNT` (declared test() count only), `RECORDED_EVIDENCE` (report/evidence file or checkpoint, with its own commit), `AUDIT_MEASUREMENT` (read-only command run during this audit: git worktree list count). No `VERIFIED_TEST` claim is made at HEAD because no test was executed here.

## 5. Capability details

### 9 — Distributed Compute Orchestrator

**State 4 — partially implemented** · **Priority P1** · **Complexity XL** · **Effort 25–45 person-days** · **Owner area:** Distributed compute / runtime platform

**Business / engineering purpose**

Give a single host coordinator an authorized registry of worker compute nodes/trusted devices, declared capabilities/telemetry, placement/scheduling, expiring work leases, actual remote execution, failover/reconnection and power/availability-aware admission.

**State rationale**

A real ComputeNetworkService exists and is wired to owner HTTP routes and a Compute Network UI: node registry with capabilities, bearer-token auth, heartbeats, classification/capacity gates, leases and worker-reported claim/receipt records. However no coordinator code schedules or dispatches work, no worker daemon claims leases, the claim contract itself is worker_reported_only (coordinatorExecutes:false), and there is no failover, reconnection driver, telemetry-rich scheduling or power/availability enforcement. A separate DeviceService has pairing/heartbeat/fencing for remote-control devices, but its Ed25519 request auth is not mounted on the local runtime device routes and the two registries are unrelated.

**Sub-capability states**

| Sub-capability | State | Note |
|---|---:|---|
| Compute node registry, capability metadata, leases, claim/receipt contract | 3 | API+UI wired and tested; no execution consumer; state 4 overall reflects the whole orchestrator. |
| Remote-control device pairing/enrollment/heartbeat/revocation (DeviceService) | 4 | Service + HTTP tests; device signature verification is not mounted in local-runtime; real device agent sends only a signature header and signs a different payload than verifyDeviceRequest expects. |
| Scheduling/placement, actual remote execution, failover, reconnection | 9 | Missing. acquireLease is caller-chosen; no scheduler calls it; no worker exists. |
| Power/thermal-aware admission | 4 | Host resource profile + hostResourceFacts exist locally behind SHALL_RESOURCE_PROFILE_AWARE=1 (default OFF) and are not passed to compute node selection. |

**Module / repo and source files**

- `packages/shall-product/src/computeNetwork.js`
- `packages/shall-product/src/index.js`
- `packages/shall-store/migrations/0035_compute_network.sql`
- `packages/shall-store/migrations/0046_compute_worker_tokens.sql`
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/src/v3-client.js`
- `packages/shall-device/src/index.js`
- `packages/shall-remote/src/index.js`
- `scripts/shall-device-agent.mjs`
- `apps/local-runtime/src/resourceSchedulerAdapter.js`
- `apps/local-runtime/src/hostResourceFacts.js`

| Source file | Lines | Evidence |
|---|---|---|
| `packages/shall-product/src/computeNetwork.js` | 56-283 | ComputeNetworkService: registerNode:66, verifyNodeToken:77, heartbeatNode:98, setNodeStatus:108, acquireLease:126, renewLease:142, releaseLease:151, claimLease:185, submitLeaseReceipt:208, recoverExpiredLeases:265, summary:275 |
| `packages/shall-product/src/computeNetwork.js` | 1-3,199 | Header: separate from remote-control devices; claim payload execution.mode='worker_reported_only', coordinatorExecutes:false |
| `packages/shall-product/src/index.js` | 29 | export * from './computeNetwork.js' |
| `packages/shall-store/migrations/0035_compute_network.sql` | 5-45 | compute_nodes, compute_leases, indexes |
| `packages/shall-store/migrations/0046_compute_worker_tokens.sql` | 2-3 | nullable worker_token_hash / worker_token_issued_at; no backfill |
| `apps/local-runtime/src/app.js` | 16021-16062 | 17 /api/v1/compute routes incl. owner routes and worker-token routes; denyWorker header check at 16021 |
| `apps/local-runtime/src/app.js` | 7584-7625 | computeNetwork.listLeases(active) is read for readiness/resource accounting; no scheduler dispatch here |
| `apps/local-runtime/src/v3-client.js` | 14671-14729,31936-31945 | Compute Network view, register/lease modal, manual heartbeat/rotate/renew/release; token stored in localStorage at 14671-14672; modal copy says worker-reported only at ~14686 |
| `packages/shall-device/src/index.js` | 14-187 | DeviceService: pairing token:21, enroll:36, policy:67, heartbeat:92, reconcileOffline:106, lease+fencing:119-168, revoke:165 |
| `apps/local-runtime/src/app.js` | 5595-5650 | /api/v1/devices list/pairing/enroll/heartbeat/revoke routes; heartbeat calls devices.heartbeat directly without signature verification |
| `scripts/shall-device-agent.mjs` | 1-87 | Agent enroll + 60s heartbeat loop; signs raw JSON payload (~59) and sends only x-device-signature (line 61) |
| `packages/shall-remote/src/index.js` | 55-77 | deviceAuth middleware + verifyDeviceRequest over method/path/timestamp/sha256(body); not imported by local-runtime (grep) |
| `apps/local-runtime/src/resourceSchedulerAdapter.js` | 1-26 | power/battery/thermal facts adapter; opt-in only, never called by compute network |
| `apps/local-runtime/src/hostResourceFacts.js` | 34-49,105+ | bounded read-only macOS pmset/thermal probe used only behind resource profile flag |
| `docs/implementation/workstreams/compute-network.md` | 1-30 | status BUILT + SCOPED-TESTED (service layer only); explicit remaining: no coordinator-side scheduling/dispatch/command channel, no execution/verification/attestation |

**Owner:** No named individual DRI at HEAD. Owner area: Distributed Compute / runtime platform (recent compute commits bfd5e93c, be960a34, 2c2deb14).

**Dependencies**

- SQLite schema 0035 compute_nodes/compute_leases + 0011/0001 device tables + audit_events
- Central auth gate: compute routes are instance-owner-only via the default-deny fallthrough (app.js:3616), devices use per-user authz write
- bootstrap.owner / owner_user_id
- audit_events (claim/receipt rows cnclaim_<leaseId>, cnreceipt_<leaseId>)
- Ollama/model metadata declared by node owner (not verified)
- resourceProfiles evaluator + hostResourceFacts (local, opt-in, not connected)
- Node.js runtime and @shall/shall-product export

**Integration points**

- 17 /api/v1/compute/* routes at app.js:16021-16062 (nodes, tokens, heartbeat, status, leases, recover-expired, claim, receipt, receipts, summary)
- /api/v1/devices/* routes at app.js:5595-5650 for remote-control device pairing/enrollment/heartbeat/revocation
- v3-client Compute Network view + modals (14671-14729, 31936-31945)
- readiness/resource snapshot includes active compute leases (app.js:7584-7625)
- no scheduler / prompt worker / routeForRole capacity reference to computeNetwork (grep)
- DeviceService and ComputeNetworkService both expose lease/heartbeat vocabulary; no shared id or foreign key

**Test coverage measured (static test() count, not executed in this audit)**

- Static count of test() declarations in directly relevant files at HEAD. Not executed in this audit (no node_modules); not an instrumented coverage percentage.
- Direct compute tests counted: **10** test() declarations (5 service + 1 API + 2 receipts API + 2 token-expiry). The device/remote rows below are adjacent trust tests (33) and are not included in this 10.

| Test file | test() count |
|---|---:|
| `packages/shall-product/test/computeNetwork.test.js` | 5 |
| `apps/local-runtime/test/v5-compute-network-api.test.js` | 1 |
| `apps/local-runtime/test/v5-compute-receipts-api.test.js` | 2 |
| `apps/local-runtime/test/v5-compute-token-expiry.test.js` | 2 |
| `apps/local-runtime/test/devices.test.js` | 1 (adjacent) |
| `packages/shall-device/test/device.test.js` | 6 (adjacent) |
| `packages/shall-remote/test/remoteControl.test.js` | 26 (adjacent) |

Named tests (exact titles where useful):

`packages/shall-product/test/computeNetwork.test.js`
- "compute nodes advertise capabilities, enforce heartbeat/classification/capacity, and keep workers separate from remote devices"
- "compute lease expiry, stale heartbeats, pause/revoke and recovery never duplicate ownership"
- "lease claim requires configured worker auth, bound worker, active unexpired lease and fresh heartbeat; repeat claims are idempotent"
- "worker execution receipts validate input, transition the lease, persist evidence and remain immutable/idempotent"
- "failed/cancelled receipts release capacity, late receipts cannot complete expired leases, and legacy or cross-node tokens cannot bypass auth"

`apps/local-runtime/test/v5-compute-network-api.test.js`
- "V5 Compute Network HTTP: node registration, heartbeat, lease lifecycle, expiry recovery and status gates"

`apps/local-runtime/test/v5-compute-receipts-api.test.js`
- "V5 compute claim/receipt HTTP: worker-header auth, claim before receipt, replay identity, no body token, owner read"
- "V5 compute receipts UI: read-only claim & receipt modal is wired and states worker-reported limits"

`apps/local-runtime/test/v5-compute-token-expiry.test.js`
- "V5 compute worker token max-age: old token is refused and rotation restores access with a new token"
- "V5 compute worker token expiry remains opt-in when max age is null"

`apps/local-runtime/test/devices.test.js`
- "device lifecycle over HTTP: pairing → enroll → list → heartbeat → revoke (spec §21–23)"

Not covered / missing tests:
- No scheduler→compute placement/dispatch tests (because no such code exists).
- No worker daemon lifecycle / claim polling / lease execution tests.
- No failover/requeue/reconnect tests for compute nodes.
- No availabilitySchedule enforcement tests (stored field is not read).
- No tests that verify a local-runtime device heartbeat rejects an invalid/missing Ed25519 signature (new tests needed).
- No test that a null worker_token_hash node is rejected on heartbeat/lease acquire (current behaviour is fail-open).

**Runtime evidence**

- reports/evidence/v5-compute-receipt-live-smoke-2026-12-21.json: ok true, leaseId cl_5820fc9a-796, hasReceiptSummary true, hasWorkerReportedLimit true, hasOutcome true, consoleErrors []; limits: live Chromium smoke against temp runtime data dir; worker claim/receipt submitted through API with worker token; modal read-only and no token shown.
- reports/evidence/v5-compute-receipt-list-live-smoke-2026-12-21.json: ok true.
- reports/evidence/v5-compute-worker-token-2026-12-21.json exists (token rotation browser smoke); reports/evidence/v5-compute-visual-2026-12-21.json: hasNode/hasLease/hasReleased/hasNote true, overflow 0, consoleErrors [].
- No operational real worker execution evidence exists: computeNetwork.js:199 says execution.mode='worker_reported_only', coordinatorExecutes:false; docs/implementation/workstreams/compute-network.md explicitly says no coordinator-side scheduling/dispatch/command channel and no execution/verification/attestation.
- Repository-wide grep for compute/leases|compute/nodes|x-compute-worker-token outside app.js/v3-client.js/tests found no worker/daemon producer. The only caller of claim/receipt APIs is the read-only UI modal.
- Design is exercised in fixture/in-memory SQLite tests only; latest recorded L4 (CP-358, 6287effa) includes them, but that run predates HEAD by 20 commits.

**Security implications**

- Fail-open legacy token check: verifyNodeToken returns true when worker_token_hash is null (computeNetwork.js:79). 0046 adds nullable columns with no backfill; heartbeat/acquireLease/renewLease/releaseLease rely on verifyNodeToken. Claim/receipt have an extra #requireNewWorkerAuth but other mutation routes do not. A pre-0046 node row could act without a token.
- Worker tokens have no max age by default: app.js:734 sets computeWorkerTokenMaxAgeMs=null unless SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS is set; computeNetwork.js:77-84 only checks age when non-null. Tokens are also never rotated automatically.
- Worker tokens are kept in browser localStorage under shall.v3.computeTokens (v3-client.js:14671-14672): any same-origin script/XSS or a person with that browser profile can read the plaintext bearer token. Tokens are returned once in API responses and displayed in a modal.
- Device Ed25519 signatures are collected at enrollment (public key stored; script generates a device-local keypair) but the local-runtime /api/v1/devices/:id/heartbeat route calls devices.heartbeat without verifying x-device-signature (app.js:5631-5637). deviceAuth()/verifyDeviceRequest() in packages/shall-remote/src/index.js:55-77 is only used by the remote-relay app, not local-runtime. The device agent also sends only x-device-signature and signs the raw payload, not the method/path/timestamp/body-hash contract verifyDeviceRequest expects (scripts/shall-device-agent.mjs:57-61 vs packages/shall-remote/src/index.js:33-50) — so replay-proof device auth is not operational for the local runtime.
- Heartbeat telemetry and capability fields (installedModels, localRuntimes, supportedTools, supportedClassifications, networkHealth, availableStorageGb) are self-declared by the registering owner/worker; no attestation or probing. A node can claim any classification/tool without evidence.
- Receipts/evidence/artifactRefs are self-reported strings; no attestation, signature or content verification (explicit worker_reported_only). Audit_events rows bind worker/node/project and are immutable, which limits repudiation only at the app level.
- Compute routes are instance-owner-only (default-deny fallthrough app.js:3616); there is no per-account/project delegation for compute nodes. Device routes use per-user authz write. If the runtime is ever bound beyond loopback, worker bearer tokens are the only node auth and there is no TLS requirement in this code.

**Known defects**

- No execution plane: the coordinator records leases; a worker must independently call claim/receipt; no worker daemon exists in the repo, no command channel, no queue consumer. Actual compute cannot be credited from this code (computeNetwork.js:1-3,199; compute-network.md §1).
- No scheduling or placement: acquireLease takes a caller-supplied nodeId and only checks that node's status/heartbeat/classification/capacity (computeNetwork.js:126-140); nothing ranks nodes or selects a best fit; no work item/prompt-run link beyond opaque taskRef text.
- No failover or reconnection: expired leases are only lazily marked expired (computeNetwork.js:123,265-266); there is no requeue, worker retry, backoff, fencing-token handover, or ownership transfer. recoverExpiredLeases is a manual owner route (app.js:16030). Device reconcileOffline expires device task_leases only (shall-device index.js:106-115).
- availabilitySchedule is accepted/stored (computeNetwork.js:66-72) but never read by acquireLease or any scheduler. Power/battery/thermal facts exist only in the local resource-profile adapter behind SHALL_RESOURCE_PROFILE_AWARE=1 (default off, app.js:6535-6590) and are never connected to compute placement.
- Heartbeat is minimal and push-only: networkHealth, availableStorageGb and installedModels only (computeNetwork.js:98-106); no CPU/memory/GPU load, thermal, latency or queue depth; there is no scheduled heartbeat probe/driver on the server (nodes/tests must POST).
- Null-hash fail-open token check (computeNetwork.js:79); non-expiring worker tokens by default (app.js:734); plaintext localStorage token retention (v3-client.js:14671-14672).
- Local-runtime device routes do not verify the Ed25519 signature the device agent sends; agent's signed payload also does not match the shall-remote verification contract; devices.test.js only exercises session-owner route flow, not agent authentication.
- Two unrelated registries and lease models (DeviceService devices/task_leases vs ComputeNetworkService compute_nodes/compute_leases) both expose capabilities/leases/heartbeat with no linking id; roleRouting can pick an arbitrary online remote-control device as capacity.deviceId (packages/shall-router/src/roleRouting.js:122-130) even though no executor on that device is invoked.
- status/revoke etc. are owner-only default-deny routes; node registration binds to bootstrap.owner.id only (app.js:16022-16024), so there is no per-project/tenant compute-sharing model.

**Missing functionality**

- Real worker daemon: poll/claim leases, execute allowlisted work in an isolated workspace, submit receipts with hashes/evidence; install/connect flow.
- Scheduler/placement integration: select node by capabilities, data classification, capacity, model availability, power/thermal/load, locality; link lease to prompt_runs/work items.
- Failover + reconnection: lease expiry requeue with attempt counters, fencing, reclaim, backoff, stale-node quarantine.
- Power-aware admission and availabilitySchedule enforcement; real telemetry (CPU/mem/GPU/thermal/load) and capability verification.
- Trust/pairing for compute nodes: device-style pairing codes, Ed25519 request signatures, revocation propagation, token TTL default/rotation.
- Cross-process scheduling/queue; compute worker auth audit events; max storage/lease policy.

**Duplication risks**

- DeviceService (devices, pairing_tokens, device_policies, device_telemetry, device leases/fencing) vs ComputeNetworkService (compute_nodes, compute_leases) duplicate heartbeat/lease/revoke/capability concepts with separate tables and semantics.
- Three lease/ownership notions coexist: scheduler prompt_runs claims, DeviceService task_leases + fencing_counters, ComputeNetworkService compute_leases — readiness reads compute leases but scheduler does not.
- localRuntimes/installedModels/supportedTools declared on compute nodes duplicate canonical models/model_scores/provider inventories (may drift).
- resourceProfiles/hostResourceFacts (local host) and device_telemetry/compute heartbeat telemetry are separate unaggregated telemetry paths.

**Bottlenecks**

- Everything is manual: owner must acquire/renew/release leases; no worker polling → no throughput; 5-minute hard-coded heartbeat staleness (HEARTBEAT_STALE_MS, computeNetwork.js:12) and 900s default TTL.
- SQLite single connection; list limits 200 nodes/500 leases/100 receipts; summary scans all receipt audit rows synchronously (computeNetwork.js:275-282).
- Per-node capacity capped at maxConcurrentLeases 1..32 (registerNode) with no cross-node scheduling → no parallelism.
- No automated recovery means failed workers hold capacity until lease expiry (up to 24h ttl max 86400s).

**Remediation**

1. **P0 · S (1-2 pd)** — Fix auth fail-closed immediately: verifyNodeToken returns false when worker_token_hash is null; add a migration-safe rotation path and require rotation before heartbeat/lease; set a finite token max age (or document/configure an explicit opt-out).
2. **P1 · S-M (2-4 pd)** — Unify device trust: mount/adapt verifyDeviceRequest/deviceAuth on local-runtime device routes; align scripts/shall-device-agent.mjs to send x-device-id, x-device-timestamp and sign method\npath\ntimestamp\nsha256(body); test valid/invalid/replay/revoked.
3. **P1 · L (10-20 pd)** — Build the missing compute worker loop (poll leases → claim → execute in worktree with allowlisted argv → receipt with content hashes); add a fixture worker test; do not call it remote execution until run on a second host.
4. **P1 · L (8-15 pd)** — Wire scheduler placement to compute leases: pick node by capability/classification/capacity/health; link prompt/work item; add failover requeue with attempt/fencing; emit audit.
5. **P1 · M (4-7 pd)** — Enforce availabilitySchedule and power/thermal aware admission; integrate hostResourceFacts/resourceProfiles or node telemetry with explicit freshness; add telemetry fields.
6. **P1 · S-M (2-4 pd)** — UI honesty + token hygiene: move worker tokens out of localStorage (or memory-only/one-time display), add explicit registry separation banner, keep worker_reported_only label; add expiry/TTL controls.

**Scores / target**

| Field | Value |
|---|---|
| Priority | P1 |
| Complexity | XL |
| Effort estimate | 25–45 person-days |
| Owner area | Distributed compute / runtime platform |
| Target milestone / wave | Phase Zero Wave 2 — compute orchestration (V7.x follow-up; no committed wave at HEAD) |

**Acceptance criteria**

- [ ] A node with null/missing worker_token_hash cannot heartbeat/acquire/renew/release a lease; a test proves rejection and rotation restores access; token max-age is enforced when configured.
- [ ] A worker process exists that claims a real lease and executes a bounded allowlisted command in an isolated worktree, records receipt with objective hashes; lease never lets coordinator execute.
- [ ] Scheduler can place a work item on an eligible compute node (capability/classification/capacity/fresh heartbeat) and records the node/lease on the prompt run; ineligible nodes are excluded.
- [ ] Lease expiry or node revoke requeues the task once with attempt counter/fencing; stale worker cannot complete or duplicate; failover is tested.
- [ ] availabilitySchedule and power/thermal facts affect admission; stale/missing facts fail safe.
- [ ] Device heartbeat requests with missing/invalid/replayed Ed25519 signatures are rejected; a valid signed heartbeat from the supplied agent is accepted; the two registries have an explicit mapping or documented non-overlap.
- [ ] No worker token is persisted in localStorage in the browser UI after the change.

**Required validation**

- node --test packages/shall-product/test/computeNetwork.test.js apps/local-runtime/test/v5-compute-network-api.test.js apps/local-runtime/test/v5-compute-receipts-api.test.js apps/local-runtime/test/v5-compute-token-expiry.test.js apps/local-runtime/test/devices.test.js packages/shall-device/test/device.test.js
- Add + run new tests: null-hash node rejected; worker loop claim/execute/receipt; placement/eligibility; lease-expiry requeue; signed device heartbeat accept/reject/replay; availabilitySchedule enforcement.
- npm run local:l0 (or L1 targeted) after edits; no full L4 rerun in this audit.
- Manual two-host validation (second machine) for remote execution; not available in this audit — record unverified until then.

**External blockers**

- No hard external dependency for the auth/coordinator hardening slice.
- Real multi-host/remote execution proof needs a second machine/device and owner approval for cross-machine network/credentials; not available in this read-only audit.
- Remote relay/tailnet transport is a separate package; no live device protocol validation was performed.

---

### 10 — Intelligent Git Orchestration

**State 4 — partially implemented** · **Priority P1** · **Complexity L** · **Effort 10–20 person-days** · **Owner area:** Git / worktree / integration platform

**Business / engineering purpose**

Manage isolated worktree lifecycle safely (create/list/release/cleanup), own branches/resources and writer leases, queue/integrate candidates with base-drift rebase, combined checks, merge/conflict diagnostics, rollback and cleanup; optionally PR/GitHub workflow. GitHub is manual-only in local-first mode.

**State rationale**

Real, tested local git orchestration exists: worktree lifecycle service+API, a pure deterministic integration queue (writer lease, shared-resource exclusivity, base drift, combined-check validation, conflict diagnostics), and a server-side lifecycle adapter that runs real git and allowlisted tests, then atomically updates the target branch ref. But it only integrates v7 lifecycle-run candidates, has no rollback of an integrated candidate, no PR/push path (manual-only by design), the worktree hygiene/inventory scripts are manual and untested, and merge trains/PR train tooling is GitHub-dependent and dormant.

**Sub-capability states**

| Sub-capability | State | Note |
|---|---:|---|
| Worktree create/list/release API + safety | 2 | tested with fixture repositories; real local git API, not operationally verified at scale in installed app. |
| Integration queue core + local git adapter for lifecycle candidates | 2 | real git binary + temp repos + node --test child processes in tests; fixture only, owner-only route; no UI. |
| Worktree cleanup/inventory at scale | 2 | operated once on 741 worktrees (2026-12-25) with evidence; script has no dedicated behaviour tests and is not wired/scheduled. |
| PR automation / GitHub hosted workflow / merge trains | 11 | intentionally manual-only (local-first owner steer); pr-train script is dormant/GitHub-dependent. |
| Rollback/revert of integrated candidates | 9 | explicitly refused by queue (base_rollback_refused / cannot_reject_integrated); manual git revert is the only path. |

**Module / repo and source files**

- `packages/shall-execute/src/worktrees.js`
- `packages/shall-product/src/integrationQueue.js`
- `apps/local-runtime/src/lifecycleIntegration.js`
- `apps/local-runtime/src/lifecycleRuntime.js`
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/src/v3-client.js`
- `scripts/local/worktree-inventory.mjs`
- `scripts/local/worktree-hygiene.mjs`
- `scripts/worktree.mjs`
- `scripts/ci/pr-train.mjs`
- `scripts/ci/admission-lease.mjs`
- `scripts/ci/capacity-gate.mjs`

| Source file | Lines | Evidence |
|---|---|---|
| `packages/shall-execute/src/worktrees.js` | 1-17,338-624 | Safe lifecycle: getWorktree:338, listWorktrees:348, createIsolatedWorktree:382, releaseWorktree:517; header: never merges/rebase/push/vendor tree; argv-only execFile + timeout |
| `apps/local-runtime/src/app.js` | 5385-5495 | GET/POST /api/v1/projects/:projectId/worktrees, POST /api/v1/worktrees/:worktreeId/release; project/repository/agent ownership checks; dirty 409 unless force |
| `packages/shall-product/src/integrationQueue.js` | 1-41,1192-1498+,2023 | Pure deterministic queue: writer lease/token, shared-resource holders, enqueue/claim/integrate/requeue/reject, base drift, exact SHA echo checks; no git/fs/network/clock (honesty contract) |
| `apps/local-runtime/src/lifecycleIntegration.js` | 1-31,43,196-260 | Only place lifecycle candidate meets real git; local-only real git, disposable worktrees, allowlisted test commands, atomic/ff ref update; never push/PR; dirty target refused; single process note lines 29-31 |
| `apps/local-runtime/src/app.js` | 10114-10128 | Owner-only /api/v1/v7/lifecycle/runs/:runId/integration routes: status, enqueue, integrate, approve, lease, release-resources, requeue, reject |
| `apps/local-runtime/src/app.js` | 10124-10126 | integration actions call v7Integration.enqueue/integrate/lease/... via v7IntPost |
| `packages/shall-product/src/integrationQueue.js` | 1119,1380 | base_rollback_refused and cannot_reject_integrated errors |
| `scripts/local/worktree-inventory.mjs` | 1-22 | Read-only dry-run planner: allowlisted read-only git commands, GIT_OPTIONAL_LOCKS=0, hash ids; opt-in JSON evidence/cache only |
| `scripts/local/worktree-hygiene.mjs` | 2-24 | D-06 fail-closed plan/apply; default plan read-only; --apply --yes; only git worktree remove (no force), never deletes branches; protected names, active hours, process checks, re-verification |
| `scripts/ci/pr-train.mjs` | 1-22 | Local PR-train coordinator; rules use GitHub PR checks/main ci push; depends on capacity-gate and remote data; dormant manual-only |
| `.github/workflows/ci.yml` | 1-17 | workflow_dispatch only (manual final qualification), comments: routine Actions/auto-push/capacity polling/train leases suspended |
| `docs/implementation/workstreams/v7-p001-integration.md` | 1-40 | BUILT WIRED FIXTURE_TESTED partial; local git delivery only, explicit limits |
| `docs/implementation/workstreams/compute-network.md` | 1-30 | adjacent compute lease contract; not a git queue |

**Owner:** No named individual DRI at HEAD. Owner area: Git/worktree/integration platform (recent commit 81f4de0c v7.1-p005 integration queue; worktree hygiene D-06).

**Dependencies**

- git binary + local repository fixtures; Node child_process
- repositories, worktrees, projects, agent_definitions DB tables (0011_safe_execution.sql:57 etc.)
- v7 lifecycle run state (lifecycleRuntime.js) + integration binding fields
- workforce_settings KV row v7.lifecycle.integration.state (no migration)
- validateAllowedArgv from packages/shall-execute/src/codingAgent.js + observeArtifact/parseCommandText from lifecycleEvidence.js
- owner-only auth gate; project scoping helpers; lifecycleEvidence hashes
- GitHub PR checks/capacity gate for scripts/ci/pr-train.mjs (network; dormant)

**Integration points**

- Worktree HTTP routes app.js:5385-5495 (project-scoped)
- Lifecycle integration routes app.js:10114-10128; queue state persisted in workforce_settings; lifecycle run delivered only after target ref readback
- Real git adapter via apps/local-runtime/src/lifecycleIntegration.js; local-only; no push/PR/fetch
- scripts/local/worktree-inventory.mjs + worktree-hygiene.mjs are standalone CLI (no app route/scheduler wiring; evidence files)
- scripts/ci/pr-train.mjs depends on capacity-gate.mjs and GitHub checks; no runtime wiring
- .github/workflows only workflow_dispatch (manual-only)

**Test coverage measured (static test() count, not executed in this audit)**

- Static test() count; not executed in this audit.
- Direct tests counted: **41** test() declarations.

| Test file | test() count |
|---|---:|
| `packages/shall-execute/test/worktrees.test.js` | 10 |
| `apps/local-runtime/test/worktree-api.test.js` | 7 |
| `packages/shall-product/test/integrationQueue.test.js` | 14 |
| `apps/local-runtime/test/v7-p001-integration.test.js` | 4 |
| `apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js` | 3 |
| `apps/local-runtime/test/v7-p005-integration-fixes.test.js` | 3 |

Related: `apps/local-runtime/test/v7-p001-lifecycle.test.js` (3)

Named tests (exact titles where useful):

`packages/shall-product/test/integrationQueue.test.js`
- "canonical repository, branch, changed path and shared-resource identities collapse equivalent spellings"
- "enqueue canonicalises content, is idempotent for duplicates and keeps target queues isolated"
- "writer lease is exclusive, monotonic, heartbeat-extended and reclaims after expiry; stale writers fail closed"
- "both previous writers are rejected after ownership moves on (tokens 1 -> 2 -> 3)"
- "releasing a writer lease requeues its claimed candidate, frees resources and spends the token"
- "target base drift requeues in-flight work; integration rebases and reruns combined checks on the new exact base"
- "combined checks that do not echo the exact candidate, base or integrated commit never integrate and are requeued"
- "two individually green candidates whose combination fails are blocked with diagnostics and owner/repair choices"
- "shared migration prefix, generated file, binary, port and deployment target claims are exclusive"
- "merge and rebase conflicts produce diagnostics and owner choices without moving the target"
- "requeue/repair and reject work, while integrated candidates and known base history cannot be rolled back"
- "a passing result that omits a required combined check is blocked fail-closed"
- "deterministic snapshots, event seq, immutability and purity hold"
- "operations on one target queue never mutate or advance an unrelated queue; no-ops return the same state"

Not covered / missing tests:
- No dedicated node:test for scripts/local/worktree-hygiene.mjs or worktree-inventory.mjs (grep finds them only in the brand/evidence allowlist test vanthor-tests-compat-policy.test.js:179-180).
- No tests for hygiene scheduled operation, concurrent apply, or path outside .worktrees/worker-*.
- No rollback/revert-of-integrated test (behaviour is refusal by design).
- No PR/GitHub integration tests; pr-train tests use fixtures with mocked GitHub responses only.
- No UI test for integration queue (no v3-client client call for integration/* found by grep).

**Runtime evidence**

- reports/evidence/v10-worktree-inventory-2026-12-24.json (generated 2026-12-24T08:28:36Z): 669 registered worktrees (1 main + 668 linked); buckets clean-merged 477, ignored-only-merged 163, clean-unmerged-review 20, ignored-only-unmerged 1, dirty-unmerged 2, untracked-merged 1, untracked-unmerged 2, detached 2; disk measured for 668 linked worktrees totalKiB 98,978,543 (about 94.4 GiB), median 147,929 KiB, p95 223,002 KiB; wallMs 136,423; errors 0.
- reports/evidence/worktree-hygiene-2026-12-25.json (apply, generated 2026-12-25T14:15:26Z): before 741 registered, after 242; removed 500; skippedAtVerification 0; removeFailures 0; reclaimedKiB 79,925,084 (76.22 GiB); disk before 126,180,052 KiB, after 46,254,968 KiB; forceUsed false; branchDeletions 0; networkCalls 0; pruneExecuted false; 25 batches.
- Worktree count at audit time: git worktree list --porcelain count = 260 registered (read-only; 18 more than the post-hygiene 242, so cleanup is not continuous).
- L4 suite at 6287effa (CP-358) includes 41+ direct tests; tests use fixture repos/loopback IdP, not live GitHub. The v7-p001 integration doc states FIXTURE_TESTED with real temp git repos and real node --test child processes.
- GitHub/local-first: all four .github/workflows are workflow_dispatch only (checked ci.yml, ci-hygiene.yml, security.yml, release.yml); no hosted run is used for development. pr-train was not executed (network/GitHub-gated).

**Security implications**

- Worktree lifecycle is argv-only execFile with a timeout (worktrees.js:1-17) and protects main/master (PROTECTED_BRANCHES) and repository paths; release is a soft state change and branch deletion requires explicit deleteBranch.
- Integration adapter is local-only and refuses dirty target checkouts; advances checked-out branch with git merge --ff-only or non-checked-out ref with compare-and-swap git update-ref <ref> <new> <old> (lifecycleIntegration.js:1-31). No push/fetch/PR/credentials.
- Integration commits set -c core.hooksPath=/dev/null -c commit.gpgsign=false (lifecycleIntegration.js:69): local git hooks and commit signing are bypassed; provenance relies on application audit not a signed commit.
- spawnSync git/test calls block the Node event loop for up to GIT_TIMEOUT_MS/CHECK_TIMEOUT_MS 120,000 ms each (lifecycleIntegration.js:63-65); owner-triggered integration can stall HTTP requests for minutes.
- Queue persistence is single-process/single-SQLite-connection with no cross-process lockfile (lifecycleIntegration.js:29-31): two runtime processes could race writer leases/ref updates. SQLite is the only serialization.
- Worktree hygiene strictly non-forced git worktree remove with --apply --yes and re-verification; no branch deletion/network/prune. It protects only listed worker-<n>-* under .worktrees and refuses unknown candidates (script header).
- Worktree creation path/branch validation exists, but there is no disk quota/cap; worktree disk can exhaust the host (94.4 GiB measured on 668 linked trees).

**Known defects**

- Integration is not general Git orchestration: only a v7 lifecycle run (ready_for_integration) can enqueue via /api/v1/v7/lifecycle/runs/:runId/integration/enqueue; arbitrary branches/PRs/commits cannot be enqueued (lifecycleIntegration.js:1-31).
- No rollback/revert of an integrated candidate: integrationQueue.js:1119 base_rollback_refused and :1380 cannot_reject_integrated; only manual git revert or manual refs could undo. An integrated run cannot be rejected.
- No PR/push/fetch/GitHub merge: explicitly local-only and workflows are manual-only (founder steer). The PR train script relies on GitHub PR checks/main ci push (pr-train.mjs:1-22) so it cannot enforce a train in the current local-first mode.
- Worktree hygiene/inventory are standalone scripts with no runtime route, scheduler, or dedicated tests; cleanup is manual and already regrew 242→260 within hours. Disk pressure remains a real operational risk.
- Integration queue has no UI: grep of v3-client for integration/enqueue|status|integrate|requeue returns no matches; only API routes.
- Blocking spawnSync + no cross-process lock (see security) make concurrent/long integrates fragile; combined check tests can take 120s each.
- releaseWorktree only soft-marks state and optional branch deletion; no garbage collection of stale/prunable registrations (hygiene explicitly does not prune them).

**Missing functionality**

- Generic integration candidates (commit/branch/PR) and preview of diff/conflicts before enqueue.
- Rollback/revert of integrated candidates through the queue with audit.
- Local merge train / batch admission that works offline (current pr-train needs GitHub).
- Scheduled worktree cleanup + worktree count/disk quota, plus tests for hygiene/inventory.
- Integration queue UI (enqueue status/requeue/reject/block reasons); richer conflict resolution workflow.
- Cross-process lock / asynchronous git operations; branch ownership registry enforced beyond writer lease/autoTeam planning.

**Duplication risks**

- Multiple worktree managers: packages/shall-execute/src/worktrees.js, scripts/worktree.mjs, lifecycleIntegration disposable worktrees, scripts/local/worktree-inventory.mjs + worktree-hygiene.mjs.
- Three queue/ownership concepts: integrationQueue (writer lease + shared resource keys), lifecycleIntegration persistence adapter, scripts/ci/pr-train.mjs admission state, plus promptQueue/scheduler. Ownership also lives in autoTeam planning (claims, handoffs) — risk of drift.
- Branch ownership is enforced by integration queue writer lease, by autoTeam ownership (planning only) and by worktrees.agent_id; no single authority.

**Bottlenecks**

- spawnSync git/check calls block the event loop (up to 120s per call); checks run sequentially.
- Manual worktree hygiene from 741 to 242 took ~7 minutes (14:14:02→14:21:11Z) and 500 removals; without scheduling the count regrows.
- Disk: 668 linked worktrees ~94.4 GiB (median ~144 MiB, p95 ~218 MiB) before cleanup; ~46.25 GiB after; no quota enforcement in createIsolatedWorktree.
- Real integration only for lifecycle runs and single process; no queue parallel workers.

**Remediation**

1. **P1 · S-M (2-4 pd)** — Add node:test coverage for worktree-hygiene/inventory using tiny temp git repos (plan only, apply with --yes on temp dirs, refusal of dirty/unmerged/protected, no branch deletion) and wire a local schedule/observation so cleanup is continuous.
2. **P1 · M (3-5 pd)** — Add an owner-approved revert path: create a new integration candidate that reverts a delivered SHA through the same queue, or expose a clearly audited git revert operation; never rewrite base history. Acceptance test with temp repo.
3. **P1 · M (4-7 pd)** — Generalise candidate intake (commit/branch -> queue) and add an integration queue UI showing queue/candidate/diagnostics. Keep local-only; do not add push/fetch.
4. **P1 · M (3-5 pd)** — Convert lifecycleIntegration synchronous git/test calls to async bounded child processes; add a cross-process lock/queue ownership check; add timeout telemetry.
5. **P2 · M (3-5 pd)** — Make a true offline merge-train or explicitly retire pr-train from the local-first claim; add local admission state + tests that do not call GitHub.
6. **P1 · S (1-2 pd)** — Add disk quota/warning on worktree creation and readiness; expose worktree count/disk; align with operational observation.

**Scores / target**

| Field | Value |
|---|---|
| Priority | P1 |
| Complexity | L |
| Effort estimate | 10–20 person-days |
| Owner area | Git / worktree / integration platform |
| Target milestone / wave | Phase Zero Wave 2 — Git integration hardening (V7.x follow-up) |

**Acceptance criteria**

- [ ] A lifecycle run candidate can be enqueued, leased, integrated via real git and target ref advanced atomically; the target is never left on conflict or failed combined check (existing tests hold).
- [ ] An integrated candidate has an explicit audited rollback/revert path that does not rewrite history or allow reject of integrated; test proves a revert candidate passes checks.
- [ ] Arbitrary local branch/commit candidates can be queued without touching remote; PR/push remains explicitly manual-only.
- [ ] Worktree hygiene/inventory have automated tests and are scheduled/thresholded; count and disk are observable; no branch deletion/force.
- [ ] Integration queue UI/API shows queued, conflicted, blocked, requeued, rejected and delivered states, and explains owner choices.
- [ ] Two simultaneous integration requests cannot both claim the same candidate; cross-process lock proven.

**Required validation**

- node --test packages/shall-execute/test/worktrees.test.js apps/local-runtime/test/worktree-api.test.js packages/shall-product/test/integrationQueue.test.js apps/local-runtime/test/v7-p001-integration.test.js apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js apps/local-runtime/test/v7-p005-integration-fixes.test.js
- Add + run new tests for worktree-hygiene/inventory temp repos, revert-of-integrated, arbitrary branch candidate, concurrency lock.
- Run scripts/local/worktree-hygiene.mjs --plan (read-only) and compare evidence; never run --apply on real worktrees without owner approval.
- L0/L1 targeted; no full L4 rerun in this audit.

**External blockers**

- GitHub PR/check/merge integration is intentionally not authorized in local-first mode until the owner explicitly requests final qualification (manual-only workflow trigger).
- No genuine external blocker for local queue rollback/tests/quota.
- A real PR host integration (if later wanted) needs owner decision + GitHub auth/network; not exercised here.

---

### 13 — Intelligent Model Router

**State 4 — partially implemented** · **Priority P1** · **Complexity L** · **Effort 10–18 person-days** · **Owner area:** Model routing / provider integration

**Business / engineering purpose**

Choose provider/model for each task/role from live inventory, capability registry, classification/local-only policy, health/credential state, benchmark and cost; explain the decision; handle provider failure with bounded failover; wire the decision into dispatch.

**State rationale**

Role routing is real and wired into prompt dispatch (routeForRole/selectRoleForTask at app.js:6267), with weighted eligibility gates and unit+runtime tests. A second V7 routing/team system has owner inventory/policy/runtime/decide/explain routes and UI with tests, but is explicitly planning/read-only and is NOT the dispatch path. Failover routing exists as a pure module but is explicitly not imported anywhere (failoverRouting.js says the lead must wire it). Provider health and credential status are owner-supplied observations, not live probes; no provider dispatch wiring exists for the v7 decision.

**Sub-capability states**

| Sub-capability | State | Note |
|---|---:|---|
| Legacy role routing wired into dispatch (roleRouting/roleSelection) + explain API | 2 | tested with fixture DB; prompt dispatch call is real code. No credential/health live probe. |
| V7 provider inventory/policy/decide/explain + UI | 3 | owner API/UI wired and tested; planning-only, not consumed by dispatch or explain of actual decision. |
| Failover policy module | 3 | pure core tested; explicitly not imported by app/scheduler/worker — no automatic failover. |
| Live provider health/credential verification/discovery | 4 | connection lifecycle has vault/credential status; routing inventory is owner-declared; no live probe. |

**Module / repo and source files**

- `packages/shall-router/src/index.js`
- `packages/shall-router/src/roleRouting.js`
- `packages/shall-router/src/roleSelection.js`
- `packages/shall-router/src/failover.js`
- `packages/shall-router/src/failoverRouting.js`
- `packages/shall-product/src/providerRouting.js`
- `apps/local-runtime/src/providerRoutingExplain.js`
- `apps/local-runtime/src/v7RoutingTeamRuntime.js`
- `apps/local-runtime/src/app.js`
- `packages/shall-providers/src/index.js`
- `packages/shall-plugins/src/connection-lifecycle.js`

| Source file | Lines | Evidence |
|---|---|---|
| `packages/shall-router/src/roleRouting.js` | 1-12,57-142 | decideForRole: mandatory gates then weighted scoring; historicalSuccess; local-only classes; deviceId from first online device at 122-130; writes routing_decisions at 140-142 |
| `packages/shall-router/src/failoverRouting.js` | 1-13 | header: planning layer only; intentionally NOT imported by app.js, index.js, roleRouting, scheduler or CLI; 'Until then no automatic failover is claimed' |
| `packages/shall-router/src/failover.js` | 1-960 | pure failure classification/failover evaluation/recovery probe helpers (20 tests) |
| `packages/shall-router/src/roleSelection.js` | 1-93 | selectRoleForTask used by prompt worker |
| `packages/shall-router/src/index.js` | 1-6,102-120 | legacy router contract; gatherCandidates; unknown benchmark stays unknown |
| `packages/shall-product/src/providerRouting.js` | 1-45,376-428,1020-1341 | V7 pure inventory/routing decision core: buildProviderInventory, decideProviderRoute:1020, recordRoutingOutcome:442, planProviderHandoff:1341; health/capability/credential blockers |
| `apps/local-runtime/src/providerRoutingExplain.js` | 1-352 | strict bounded query parser + pure projection of decideProviderRoute into ranked[]/excluded[] |
| `apps/local-runtime/src/v7RoutingTeamRuntime.js` | 1-24,256-300,760+ | durable routing/team state in workforce_settings; header lines 16-22: decisions/plans never dispatch work, call provider, install or spend; owner-supplied observations; unkeyed SHA-256 tamper-evidence |
| `apps/local-runtime/src/app.js` | 9916-9935 | /api/v1/v7/routing/* owner routes: status/state/inventory/runtime/outcomes/policy/decide/explain/updates plan/checkpoint validate/handoff plan |
| `apps/local-runtime/src/app.js` | 6267 | actual prompt worker dispatch calls routeForRole(db, wiId, selected.role, {}) |
| `apps/local-runtime/src/app.js` | 10289 | POST /api/v1/flow/:id/route-role calls routeForRole |
| `packages/shall-providers/src/index.js` | 1-35,31-95 | static PROVIDER_ADAPTERS capability table (unattendedExec etc.) — declaration, not a runtime probe |
| `packages/shall-plugins/src/connection-lifecycle.js` | 1-20,58,1240-1260 | credential-gated connection lifecycle; CREDENTIAL_MISSING at 58; verification/states live here, not in the router |
| `docs/implementation/workstreams/v7-routing-explain.md` | 1-20 | explicit not-done: provider/CLI discovery, live credential/entitlement probing, actual provider dispatch wiring, installer/update layer, measured billing receipts |
| `docs/implementation/workstreams/v7-routing-team-wiring.md` | 1-24 | BUILT WIRED FIXTURE_TESTED; no actual provider dispatch; no live probe |

**Owner:** No named individual DRI at HEAD. Owner area: Model routing / provider integration (commit ea0b8b1b V6.6 provider routing core).

**Dependencies**

- SQLite tables providers, models, model_scores, agent_roles, routing_prefs, work_items, routing_decisions, model_champions
- providers adapters + model catalog; plugin connection lifecycle + secure vault for credentials
- workforce_settings rows v7.routing.state.v1 and v7.team.state.v1 (revision/digest optimistic concurrency, single process)
- prompt worker + selectRoleForTask/routeForRole dispatch path (app.js:6267)
- owner-only auth gate (v7 routes) + loopback IdP tests

**Integration points**

- Prompt worker dispatch: selectRoleForTask then routeForRole (app.js:6267); explicit requested_model_id override; routing_decisions row written by roleRouting.js:140-142
- POST /api/v1/flow/:id/route-role (app.js:10289) owner/role route preview
- V7 state routes /api/v1/v7/routing/* (app.js:9916-9935) and Settings V7 routing/team UI (v3-client routes list ~27496; rendering ~27807)
- GET /api/v1/v7/routing/explain projects providerRouting state only — not the roleRouting dispatch decision
- Plugin connections/credential lifecycle is separate: no join between credential status and routing inventory entry
- provider routing state read-only; no dispatch hook; failoverRouting no import

**Test coverage measured (static test() count, not executed in this audit)**

- Static test() count in directly relevant files at HEAD; not executed in this audit.
- Direct tests counted: **126** test() declarations.

| Test file | test() count |
|---|---:|
| `packages/shall-router/test/failover.test.js` | 20 |
| `packages/shall-router/test/failoverRouting.test.js` | 14 |
| `packages/shall-router/test/roleRouting.test.js` | 7 |
| `packages/shall-router/test/roleSelection.test.js` | 4 |
| `packages/shall-router/test/router.test.js` | 9 |
| `packages/shall-router/test/routerChampions.test.js` | 4 |
| `packages/shall-product/test/providerRouting.test.js` | 25 |
| `apps/local-runtime/test/v7-routing-explain.test.js` | 6 |
| `apps/local-runtime/test/v7-routing-team-wiring.test.js` | 5 |
| `apps/local-runtime/test/v7-routing-updates-plan.test.js` | 5 |
| `apps/local-runtime/test/v7-routing-ui.test.js` | 11 |
| `apps/local-runtime/test/v7-routing-ui-live-e2e.test.js` | 1 |
| `apps/local-runtime/test/v6-model-routing.test.js` | 4 |
| `apps/local-runtime/test/v7-p107-routing-experiment.test.js` | 10 |
| `apps/local-runtime/test/v5-router-champion-api.test.js` | 1 |

Not covered / missing tests:
- No test that a V7 /routing/decide or /routing/explain result drives the actual prompt dispatch or matches roleRouting's actual decision.
- No runtime dispatch failover test: failoverRouting is not imported anywhere.
- No live provider health/credential probe tests (only owner-supplied state fixtures).
- No provider CLI discovery/entitlement tests.

**Runtime evidence**

- reports/evidence/v7-routing-ui-live-e2e.json: ok true, defaultSkipped true env gated, real loopback IdP signed-in runtime; checks.signIn.signedIn true, inventoryCount 3, etc. (fixture state, not live provider call).
- reports/evidence/v71-p107-routing-experiment-2026-12-23.json exists (synthetic experiment evidence).
- Prompt dispatch wiring is real code at app.js:6267 with routeForRole decision→capacity_json persisted; explicit owner model override honoring (app.js:6268-6275) blocks if model ineligible, no substitution.
- V7 routing state is owner-supplied observation only: v7RoutingTeamRuntime header lines 16-22 says decisions never dispatch work, call a provider, install or spend; no probe.
- v7-routing-explain.md (lines 1-20) records not done: provider/CLI discovery, live credential/entitlement probing, actual provider dispatch wiring, installer/update layer, measured billing receipts.
- failoverRouting.js lines 10-13: intentionally not imported by app.js, index.js, roleRouting.js, scheduler or CLI; no automatic failover claimed.
- The latest recorded L4 at 6287effa (6184 tests/6014 pass/0 fail/170 skip, 707677ms) includes these suites; that run is 20 commits behind HEAD c6b88732.

**Security implications**

- Routing has mandatory gates first (classification/local-only, unattended eligibility, min benchmark) in roleRouting.js:1-12; LOCAL_ONLY_CLASSES at roleRouting.js:10 prevents confidential/highly_confidential/restricted data going to non-local capacity. This is a strong safety property and must be preserved by any unified router.
- V7 routing state uses an unkeyed SHA-256 digest as tamper-evidence, not a MAC (v7RoutingTeamRuntime.js:17-19, 42+). Anyone who can write the SQLite row can rewrite state+digest. Optimistic revision prevents lost updates but not malicious rewrite.
- V7 routing/explain/decide/team routes are owner-only via the central auth gate; signed-out 401 and signed-in non-owner 403 (v7-routing-explain doc). No secret is stored in inventory (credential fields rejected/stripped).
- Handoff summaries strip credential-looking fields (providerRouting.js:822), invalid credential failure produces reauthenticate option (providerRouting.js:947-948) — good hygiene.
- Static PROVIDER_ADAPTERS capability claims ('verified, not marketing', shall-providers index.js:6) are hard-coded, not probed; a provider capability can be overstated. Router health/credential status is owner-supplied observation, so stale/false inventory could route work to an unavailable provider (then fail, not exfiltrate).
- roleRouting assigns a deviceId from the first online remote-control device (roleRouting.js:122-130) without checking compute execution; this can misreport placement and suggests capacity that is not actually usable on that device.

**Known defects**

- Two incompatible routing truths: dispatch uses roleRouting/roleSelection + routing_prefs/models; V7 inventory/policy/decide/explain uses providerRouting + v7.routing.state.v1. /api/v1/v7/routing/explain explains the V7 state only, not what the prompt runner actually chose (no shared decision).
- Automatic failover is absent: failoverRouting.js (459 lines, 34 tests) is not imported by app/scheduler/worker; no failover attempt is executed after a provider failure. The module header says the lead must wire it.
- Provider health and credential verification are not live: inventory entries carry owner-supplied status; credential lifecycle exists in a separate module (credential_missing), no join to routing inventory or disqualification on credential_missing.
- No provider CLI discovery/entitlement probing for routing; no measured billing receipts; providerUpdates pure core not wired to HTTP/UI (v7-routing-explain.md 'Not done').
- Static capability table in shall-providers is treated as verified contract without a probe/evidence field; capability/entitlement can be false.
- roleRouting assigns an arbitrary online device (roleRouting.js:122-130); explicit owner model override sets deviceId:null (app.js:6268+), so placement metadata is inconsistent; no compute node is actually invoked.
- V7 routing state uses unkeyed digest, single-process optimistic concurrency only (no cross-process lock).

**Missing functionality**

- One routing decision source of truth consumed by dispatch and explain; archive/deprecate the duplicate legacy/v7 paths.
- Failover/retry chain with failure classification, bounded attempts, cooldown/recovery probes and audit.
- Live provider health probes, credential verification, CLI discovery, entitlement/quota checks.
- Provider capability verification/evidence and provider update/rollback HTTP layer.
- Measured billing receipts feeding cost intelligence; per-prompt routing decision record with actual provider/model outcome.
- Real compute-node placement decision (or remove misleading deviceId).

**Duplication risks**

- Legacy roleRouting/router vs V7 providerRouting/providerRoutingExplain — two inventory/policy/decision systems, two UIs; /routing/decide and routeForRole can disagree.
- State duplication: routing_prefs/model_champions/model_scores vs workforce_settings v7.routing.state.v1; provider capabilities in shall-providers static table vs owner-supplied routing inventory capabilities.
- Role selection (selectRoleForTask) + role routing (routeForRole) + failoverRouting + route export from shall-router (imported app.js:95) are adjacent decision layers with overlapping concepts.

**Bottlenecks**

- Live inventory is manual/owner-supplied (no polling); health staleness is invisible unless owner updates; routing state single-writer with expectedRevision 409 conflicts.
- Per-dispatch synchronous SQLite candidate queries/scoring; no caching; no background refresh.
- Explain route recomputes the pure decision from persisted state; two views can diverge, increasing operator time to diagnose.

**Remediation**

1. **P1 · M (4-7 pd)** — Declare one source of truth. Add a flag to route prompt dispatch through providerRouting.decideProviderRoute (or bridge V7 state into roleRouting), persist the actual decision on prompt_runs, and make explain use that record. Keep local-only/classification gates first. Add an equivalence test.
2. **P1 · M (4-7 pd)** — Wire failoverRouting.routeForRoleWithFailover into the provider failure path with bounded retry/cooldown, write routing outcome events, and never auto-substitute away from local-only classes; test provider failure → fallback / wait.
3. **P1 · M (3-5 pd)** — Add live health/credential probes (CLI presence/version + vault credential presence; no secret values) that update inventory with testedAt; unknown/unhealthy blocks selection. Join connection lifecycle credential state to routing.
4. **P1 · S-M (2-4 pd)** — Verify capability claims: mark static adapter capabilities as declared, store evidence from probes/benchmarks; make missing capability explicit. Align deviceId with real executor or set null.
5. **P2 · M (3-5 pd)** — Add provider update/rollback HTTP surface + measured billing receipts from measured usage; retain local-only safety gates.
6. **P2 · S (1 pd)** — UI honesty: label /v7/routing/decide and explain as planning-only until dispatch is wired; add routing-decision source banner.

**Scores / target**

| Field | Value |
|---|---|
| Priority | P1 |
| Complexity | L |
| Effort estimate | 10–18 person-days |
| Owner area | Model routing / provider integration |
| Target milestone / wave | Phase Zero Wave 2 — one router + failover wiring (V7.x follow-up) |

**Acceptance criteria**

- [ ] For a given prompt/work item, the same routing decision is used for dispatch and returned by explain; prompt_runs records chosen provider/model/route source and rationale.
- [ ] A provider failure triggers at most bounded failover attempts per policy; local-only classifications are never routed remote; fallback/wait is tested.
- [ ] Routing inventory health/credential/capability fields carry evidence timestamps and can block selection when stale/unknown; no live secret is read into state.
- [ ] Unknown benchmark values are excluded, not invented; capability claims are labelled declared vs verified.
- [ ] No path passes a deviceId for a node that cannot execute the work.

**Required validation**

- node --test packages/shall-router/test/*.test.js packages/shall-product/test/providerRouting.test.js apps/local-runtime/test/v7-routing-explain.test.js apps/local-runtime/test/v7-routing-team-wiring.test.js apps/local-runtime/test/v7-routing-updates-plan.test.js apps/local-runtime/test/v7-routing-ui.test.js apps/local-runtime/test/v6-model-routing.test.js apps/local-runtime/test/v7-p107-routing-experiment.test.js
- Add + run: dispatch-uses-v7-decision equivalence test; provider failure→failover runtime test; stale inventory blocks; credential_missing excludes provider; deviceId null unless executor exists.
- Live provider probe validation where available (no credential/live provider call in this audit); record unverified otherwise.

**External blockers**

- No hard blocker for unifying routing/failover code (fixtures suffice).
- Live credential/health/entitlement proof needs real provider CLIs/credentials + network; forbidden/not available in this local-only audit.
- Real billing receipts need provider invoices/APIs; owner decision and credentials required; not exercised.

---

### 14 — AI Cost Intelligence

**State 4 — partially implemented** · **Priority P1** · **Complexity L** · **Effort 8–15 person-days** · **Owner area:** Spending authority / cost governance

**Business / engineering purpose**

Set hierarchical budgets; enforce spending authority at dispatch; distinguish measured/estimated/included/unpriced/unknown cost; attribute usage to scope; report actual vs estimated and flag unavailable data; forecast future spend without inventing billing numbers.

**State rationale**

A substantial pure BudgetLedger + unified SpendingAuthority (reservations, reconciliation, unknown quarantine, billing permissions, subscription status, unattended profiles), durable runtime adapter, owner HTTP routes and scheduler/Night-Shift gate exist with 90 direct tests. But the unified spending gate is opt-in DEFAULT OFF in code and not set in packaging; the existing Budget UI still calls legacy /api/v1/v7/budget routes which are refused when unified is ON and there is no /v7/spending UI; there is no forecast; actual cost is caller-supplied (no live billing reconciliation); and separate objective/economic usage ledgers coexist.

**Sub-capability states**

| Sub-capability | State | Note |
|---|---:|---|
| SpendingAuthority + BudgetLedger pure core | 2 | 90 direct tests; pure in-memory + state serialization; not a live billing system. |
| Durable runtime gate for prompt + Night Shift | 3 | wired behind SHALL_V7_UNIFIED_SPENDING=1 default false; legacy UI not adapted. |
| Cost attribution/actual vs estimated | 4 | scope hierarchy and usage kinds implemented; actual is caller-supplied; separate outcomeEconomics ledger not reconciled. |
| Forecast | 9 | no forecast in spending authority; only AWS Cost Explorer passthrough for cloud costs. |

**Module / repo and source files**

- `packages/shall-product/src/budgetLedger.js`
- `packages/shall-product/src/spendingAuthority.js`
- `apps/local-runtime/src/spendingRuntime.js`
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/src/nightShiftExecutor.js`
- `apps/local-runtime/src/v3-client.js`
- `packages/shall-product/src/outcomeEconomics.js`

| Source file | Lines | Evidence |
|---|---|---|
| `packages/shall-product/src/spendingAuthority.js` | 1-70,111,1564-1976,2157-2280 | SpendingAuthority: kinds measured/estimated/included/unpriced/unknown at 111; check 1564, reserve 1578, reconcile 1754, release 1976, resolveUnknown 2157, snapshot 2280; scope hierarchy account→workspace→project→team→provider→task→overnight_session; reservations of estimated max; unknown quarantine |
| `packages/shall-product/src/budgetLedger.js` | 1-1933 | BudgetLedger core: integer minor units, timezone daily/monthly windows, soft warnings, token/time limits, atomic reservation, overrun ack, unknown-cost quarantine, paid API permissions |
| `apps/local-runtime/src/spendingRuntime.js` | 44-51,237-300,1725-1930 | Durable adapter: V7_SPENDING_STATE_KEY v7.spending.state.v1; one sha256 tamper-evident row; prompt reservation mapping; status/config methods; line 1725 legacy budget routes note |
| `apps/local-runtime/src/app.js` | 8256-8340 | /api/v1/v7/spending/status/budgets/reservations/receipts/unknown/:usageId/resolve/quarantine/billing-permissions/unattended-profiles routes |
| `apps/local-runtime/src/app.js` | 8043-8231 | legacy /api/v1/v7/budget/* routes (limits/preflight/reservations/quarantine/unknown/unattended-profiles/billing-permissions) |
| `apps/local-runtime/src/app.js` | 831,6863,7088-7107,7232,7299-7350 | SHALL_V7_UNIFIED_SPENDING default false at 831; effective gate at 6863; prompt dispatch spending hooks; sweep/promotion on scheduler tick |
| `apps/local-runtime/src/app.js` | 5549-5562 | GET /api/v1/cost — separate AWS Cost Explorer read-only passthrough with ForecastedSpend field; not the AI spend ledger |
| `apps/local-runtime/src/v3-client.js` | 18183-18250,18564 | legacy v7 Budget & hard limits UI renders /api/v1/v7/budget; grep v3-client for v7/spending returns no matches |
| `packages/shall-product/src/outcomeEconomics.js` | 125-141,377-389 | second usage ledger: recordUsage/listUsage (manual/captured) with amountUsd, separate from SpendingAuthority |
| `apps/local-runtime/src/app.js` | 7080-7106 | v7NightShiftSpendingActual accepts optional v7NightShiftActualCost(input) seam; default null at 863 |
| `docs/implementation/workstreams/v7-p004-spending-runtime.md` | 1-50 | BUILT FIXTURE_TESTED VERIFIED_TEST; flag opt-in DEFAULT OFF; activation table; no migration from legacy limits |

**Owner:** No named individual DRI at HEAD. Owner area: Spending authority / cost governance (spendingAuthority commit e3f7bd66; v7 p004 runtime).

**Dependencies**

- SQLite workforce_settings row v7.spending.state.v1 (+ legacy v7.runtime.state.v1 budget ledger)
- prompt_runs (status/attempts/metadata_json), night shift session budget, scheduler tick
- budget scopes: account/workspace/project/team/provider/task/overnight_session ids from existing tables
- v7BoundaryFacadeOn optional sink gate for billing permissions (app.js boundary hooks)
- owner-only auth gate; project cost authority via w58 for explicit project usage
- injected clock/idFactory/estimator/actual-cost seams; no network

**Integration points**

- Prompt dispatch gate in goalAwarePromptWorker: reservePromptDispatch → finalizePromptDispatch; holds surfaced in metadata_json.v7SpendingHold (app.js ~7080-7350)
- Night Shift session budget sync via nightShiftExecutor spending option; /api/v1/v7/night-shift/unknown-costs/:unknownId/resolve
- /api/v1/v7/spending/* routes 8256-8340; legacy /api/v1/v7/budget/* routes 8043-8231
- v3-client Budget & hard limits UI still calls legacy /v7/budget (18564); no /v7/spending client usage
- Outcome economics usage routes separate (e.g. GET usage at app.js:15816; outcomeEconomics recordUsage/listUsage)
- game studio monthly budget routes (game-studio/games/:id/budget & cost-checks at 13405-13410) separate

**Test coverage measured (static test() count, not executed in this audit)**

- Static test() count; not executed in this audit.
- Direct tests counted: **90** test() declarations.

| Test file | test() count |
|---|---:|
| `packages/shall-product/test/budgetLedger.test.js` | 22 |
| `packages/shall-product/test/spendingAuthority.test.js` | 23 |
| `apps/local-runtime/test/v7-p004-spending-runtime.test.js` | 15 |
| `apps/local-runtime/test/v7-p004-unified-spending-independent.test.js` | 17 |
| `apps/local-runtime/test/v7-direct-execute-spending.test.js` | 13 |

Not covered / missing tests:
- No UI test for unified /v7/spending routes or flag-on Budget page (there is no /v7/spending UI code).
- No forecast/variance tests.
- No live provider invoice/billing reconciliation tests.
- No test of budget gate default behaviour in packaged installed app (not configured).

**Runtime evidence**

- SHALL_V7_UNIFIED_SPENDING default false: app.js:824-832 sets v7UnifiedSpending = process.env.SHALL_V7_UNIFIED_SPENDING === '1'; legacy v7BudgetEnforcement also default false. grep of scripts/packaging/launch paths found no place setting either flag (only source manifest evidence lists them).
- With unified flag ON, legacy /api/v1/v7/budget routes are refused with a pointer to /api/v1/v7/spending (app.js around 6876-6910, 8139); the v3-client Budget section still calls /api/v1/v7/budget (v3-client.js:18564, 17783-17796) → enabling the flag would leave the only Budget UI on an error path.
- v7-p004-spending-runtime.md status: BUILT FIXTURE_TESTED VERIFIED_TEST; owner configuration required before paid work: POST /v7/spending/budgets + billing permission; no migration from legacy limits; with flag ON an unbounded prompt is denied unpriced_charge_blocked.
- No forecast code in spending modules: grep 'forecast' in packages/shall-product/src (spending/budget) and spendingRuntime found none; the only 'forecast' hit is AWS Cost Explorer passthrough at app.js:5561.
- Actual cost: app.js:7080-7106 passes optional v7NightShiftActualCost (default null) into nightShift spending actualCostMinor; main prompt reconcile uses estimator/reported usage; no provider billing API or invoice is imported anywhere.
- Separate usage ledger: outcomeEconomics.js:125-141 recordUsage/listUsage with amountUsd, manual/captured source flags; usage route at app.js:15816; no reconciliation with SpendingAuthority receipts.
- Latest recorded L4 at 6287effa includes the direct suites; L4 evidence is 20 commits older than HEAD.

**Security implications**

- Default OFF means no prompt spending enforcement: with neither SHALL_V7_UNIFIED_SPENDING=1 nor SHALL_V7_BUDGET_ENFORCEMENT=1, goalAwarePromptWorker has no pre-dispatch budget gate (app.js:7232, 7299-7350; spending doc 'flag OFF: prompt gate is exactly the pre-existing one; otherwise skipped'). That is a governance gap, not a secret leak.
- When ON, the authority is fail-closed: unknown/unpriced cost has amountMinor null (never zero), paid use without a bounded ceiling is blocked unless billing permission exists, unresolved unknown blocks overlapping scope, reservations atomic before dispatch. This is the desired direction.
- State is an unkeyed sha256 envelope (spendingRuntime.js:10-11,267-305): tamper-evident against accidental edits, not a MAC; an attacker with write access can recompute it.
- Actual cost is caller/injected seam supplied (v7NightShiftActualCost default null); a compromised or buggy estimator can under-report. No provider-signed billing evidence exists.
- Owner-only routes; non-owner usage reads require tenant cost authority (w58 authz, app.js:3204-3216); budget mutations owner-only.
- Single JSON state row plus receipts stored together; unbounded growth/retention could cause DoS on every mutation full serialize (check retention policies before setting caps).

**Known defects**

- Unified spending authority is default-off and not enabled by packaging: no enforcement unless an operator sets an env flag. Legacy budget enforcement is also opt-in.
- No unified spending UI: v3-client still renders legacy /api/v1/v7/budget; enabling unified mode returns 409/legacy refusal for that UI (app.js:8139; v3-client:18564).
- No forecast/projection: only cloud AWS Cost Explorer forecast passthrough (app.js:5561); no burn-rate or month-end spend forecast for AI usage.
- Multiple cost ledgers not reconciled: SpendingAuthority receipts vs outcomeEconomics usage (amountUsd, manual/captured) vs game studio monthly budget/cost events vs /api/v1/cost cloud; totals can disagree.
- Actual cost is optional/injected (default null) and no live provider invoice/billing integration; actual vs estimated coverage is seam-dependent.
- All usage/receipts live inline in one workforce_settings JSON state; no retention/archival policy verified; full-state digest/writes could be heavy.

**Missing functionality**

- Owner-approved default-on enforcement configuration (or explicit documented opt-in) with migration/typing of legacy budgets.
- Spending settings UI: budgets/limits/reservations/receipts/unknown resolution/billing permissions/unattended profiles (API exists).
- Forecast/burn-rate/month-end projection using measured/estimated kinds and explicitly unknown.
- Provider actual billing ingestion/reconciliation and per-user/agent attribution beyond scope hierarchy.
- Reconcile outcome economics usage ledger and game studio budgets with spending authority (single source).
- Retention/pagination for receipts/usage entries; alerting on warnings.

**Duplication risks**

- BudgetLedger legacy state (v7.runtime.state.v1 + /v7/budget) vs SpendingAuthority state (v7.spending.state.v1 + /v7/spending): both exist; code says never both gates active, but state/route/UI duplication remains.
- Outcome economics usage records with amountUsd duplicate cost data; no shared id/receipt reference to SpendingAuthority.
- Game studio monthly budgets/cost-events are a separate budget subsystem; /api/v1/cost cloud AWS forecast is yet another cost surface.

**Bottlenecks**

- Opt-in flag + missing UI means the governance value is unrealized in the installed product.
- Single SQLite connection + synchronous full-state serialize/read on each prompt reserve/reconcile; scheduler tick preflight loop; no caching.
- No live estimate for providers: unpriced requests fail closed (intended) but require owner configuration before paid work; no estimator means blocked paid work.

**Remediation**

1. **P1 · S-M (2-4 pd)** — Owner decision + default-on gate behind a clear rollback flag; migrate/seed legacy budgets or explicitly retain legacy mode; add a startup warning if no estimator/budget exists.
2. **P1 · M (3-5 pd)** — Wire a unified spending UI to /api/v1/v7/spending/status|budgets|reservations|receipts|unknown|billing-permissions and make the legacy Budget panel redirect/adapt when unified is enabled (no 409 dead-end).
3. **P1 · M (2-4 pd)** — Add a forecast endpoint computed only from recorded measured/estimated usage (exclude unknown, label assumptions), with tests; show variance actual vs estimated.
4. **P1 · M (3-5 pd)** — Consolidate ledgers: reference SpendingAuthority receipt ids from outcome economics or mark one deprecated; align game studio budget or clearly scope; add reconciliation test.
5. **P2 · M (3-5 pd)** — Add actual-cost adapters (provider usage receipts/estimates) with explicit unknown when unavailable; add retention/archival for receipts.

**Scores / target**

| Field | Value |
|---|---|
| Priority | P1 |
| Complexity | L |
| Effort estimate | 8–15 person-days |
| Owner area | Spending authority / cost governance |
| Target milestone / wave | Phase Zero Wave 1 — cost authority activation + UI (V7.x follow-up) |

**Acceptance criteria**

- [ ] Owner can enable unified spending without any UI 409/route mismatch; Settings Budget shows budgets, status, reservations, receipts, unknown and billing permissions; flag OFF path unchanged.
- [ ] An unbounded paid prompt is blocked when enforcement is on; a bounded budgeted request reserves exactly one hold atomically and reconciles/releases with no invented cost; unknown blocks overlapping scope until resolved (existing tests + new runtime test).
- [ ] Forecast output is derived only from recorded usage kinds and labels unknown data; no fabricated number exists.
- [ ] A single receipt id links spending use to attribution/ledger; outcome economics or game budget is marked deprecated or reconciled.
- [ ] Actual vs estimated vs unknown totals are visible and consistent across routes for a fixture scenario.

**Required validation**

- node --test packages/shall-product/test/budgetLedger.test.js packages/shall-product/test/spendingAuthority.test.js apps/local-runtime/test/v7-p004-spending-runtime.test.js apps/local-runtime/test/v7-p004-unified-spending-independent.test.js apps/local-runtime/test/v7-direct-execute-spending.test.js packages/shall-product/test/outcomeEconomics.test.js
- Add + run UI tests for flag ON/OFF budget page; forecast unit tests; cross-ledger reconciliation tests.
- npm run local:l0/l1 targeted after changes; no live billing network call in this audit.

**External blockers**

- No hard blocker for UI/forecast/reconciliation (fixtures).
- Real provider invoice/billing ingestion needs provider API credentials and owner consent; not available here.
- Enabling a default spend gate requires owner policy decision.

---

### 23 — Self-Hosted AI Runtime

**State 4 — partially implemented** · **Priority P1** · **Complexity L** · **Effort 6–12 person-days** · **Owner area:** Local inference runtime

**Business / engineering purpose**

Discover/install/activate local models, run them via a self-hosted loopback runtime (Ollama), health-check, load/unload with bounded lifecycle, benchmark and record verified scores, and place models on compute nodes when distributed.

**State rationale**

The Ollama runtime path is substantial and live-verified on this Mac (loopback-only client, health/list/show/load/unload/remove routes, model marketplace install/sync/toggle UI, real benchmark runner CLI, model release/unload adapter). But benchmark is CLI-only (not API/UI) and points at a legacy data path; distributed placement does not exist (roleRouting only stamps an arbitrary online deviceId); only Ollama is supported; power-aware unload is opt-in; several inventory/health paths are duplicated.

**Sub-capability states**

| Sub-capability | State | Note |
|---|---:|---|
| Ollama loopback client + runtime health/list/load/unload/remove | 2 | live evidence exists on this Mac (qwen2.5:0.5b load/unload), API-level; load/unload has no v3-client call found. |
| Model discovery/catalog + marketplace install/sync/toggle | 2 | 13 VM tests + live marketplace e2e; install jobs in memory. |
| Benchmark runner + scores | 3 | CLI only, hardcoded data path, no API/UI. |
| Distributed placement across compute nodes | 9 | missing; roleRouting assigns arbitrary online device to local model capacity. |

**Module / repo and source files**

- `packages/shall-inference/src/index.js`
- `packages/shall-inference/src/runtimeManagement.js`
- `packages/shall-model-discovery/src/index.js`
- `packages/shall-benchmarks/src/index.js`
- `packages/shall-benchmarks/src/runner.js`
- `scripts/run-benchmarks.mjs`
- `apps/local-runtime/src/modelMarketplace.js`
- `apps/local-runtime/src/modelReleaseAdapter.js`
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/src/v3-client.js`
- `apps/local-runtime/src/hostResourceFacts.js`

| Source file | Lines | Evidence |
|---|---|---|
| `packages/shall-inference/src/index.js` | 1-10,49,102 | OllamaClient; only loopback endpoints allowed; lifecycle enum; NEEDS_BENCHMARK requires_benchmarking |
| `packages/shall-inference/src/runtimeManagement.js` | 1-35,62,285+ | createOllamaRuntimeClient: health/list/show/load/unload/remove; loopback only; limits (context window 512..262144, keepAlive <=7d); loadTimeoutMs 60s |
| `apps/local-runtime/src/app.js` | 1065-1071 | ollamaRuntime = createOllamaRuntimeClient({ endpoint: SHALL_OLLAMA_URL ?? http://127.0.0.1:11434 }); catch returns null |
| `apps/local-runtime/src/app.js` | 11087-11265 | /api/v1/runtime/ollama/health/models/show/load/unload/remove; /api/v1/models/installed-local,sync-local,install,install/:jobId; /api/v1/settings/models* routes |
| `apps/local-runtime/src/app.js` | 11185-11220 | install spawns ollama pull hf.co/<publisher/repo>; in-memory installJobs map; regex identifier validation |
| `apps/local-runtime/src/modelMarketplace.js` | 1-60,257-360,478-501 | curated offline catalogue, hardware fit heuristic, runtime probe, installed upsert, lifecycle toggle, installer job runner |
| `apps/local-runtime/src/v3-client.js` | 28702-28848,29023-29066 | Settings Models UI + install polling; grep runtime/ollama/load/unload in v3-client returns no matches |
| `scripts/run-benchmarks.mjs` | 1-45 | CLI benchmark: openStore(join(process.cwd(),'data','shall-control-center.db')); default models qwen2.5-coder:7b,gpt-oss:20b; runSuite; recordSuiteResult; discovery.recordScore; no API |
| `packages/shall-benchmarks/src/runner.js` | 83-90 | writes benchmark_definitions/benchmark_runs |
| `apps/local-runtime/src/modelReleaseAdapter.js` | 1-30,125-142 | release idle model via ollamaRuntime.runningModels/unloadModel; owner allow-list |
| `packages/shall-store/migrations/0001_init.sql` | 106,132-141 | models lifecycle enum; benchmark_definitions, benchmark_runs |
| `docs/implementation/workstreams/v65-models-marketplace.md` | 1-30 | Settings Models detection/toggle/install UI; live e2e; limits |

**Owner:** No named individual DRI at HEAD. Owner area: Local inference runtime (commits f8233cc7 load timeout, 962e0be5 inference runtime management).

**Dependencies**

- Ollama binary + loopback HTTP endpoint (http://127.0.0.1:11434)
- SQLite tables models, model_scores, benchmark_definitions, benchmark_runs, model_installations
- SHALL_OLLAMA_URL (loopback only), model marketplace curated catalogue, hardware fit assessor
- boundary gate v7BoundaryFacadeOn for load/unload/remove/install/sync (default off)
- resource profile / hostResourceFacts + modelReleaseAdapter for idle unload (opt-in)
- v3-client Settings → Models UI; /api/v1/settings/models* routes

**Integration points**

- /api/v1/runtime/ollama/* routes (app.js:11087-11142), /api/v1/models/installed-local (11143), /api/v1/models/sync-local (11180), /api/v1/models/install (11185), /api/v1/models/install/:jobId (11211), /api/v1/settings/models* (11225-11265)
- Settings → Models UI in v3-client (28702-28848, 29023-29066): runtime banner, installed toggle, marketplace install; no load/unload UI calls found
- routeForRole local model candidate selection from models/model_scores; roleRouting stamps first online deviceId (roleRouting.js:122-130)
- modelReleaseAdapter + SHALL_MODEL_RELEASE_ENABLED and v7HardwareUnload flags for idle unload; hostResourceFacts probe
- CLI benchmark scripts/run-benchmarks.mjs writes benchmark_runs + model_scores

**Test coverage measured (static test() count, not executed in this audit)**

- Static test() count; not executed in this audit.
- Direct tests counted: **93** test() declarations.

| Test file | test() count |
|---|---:|
| `packages/shall-inference/test/inference.test.js` | 5 |
| `packages/shall-inference/test/runtimeManagement.test.js` | 28 |
| `packages/shall-model-discovery/test/discovery.test.js` | 7 |
| `packages/shall-benchmarks/test/benchmarks.test.js` | 12 |
| `apps/local-runtime/test/v65-models-marketplace.test.js` | 13 |
| `apps/local-runtime/test/v65-models-live-e2e.test.js` | 1 |
| `apps/local-runtime/test/v64-model-release.test.js` | 13 |
| `apps/local-runtime/test/v64-model-release-live-e2e.test.js` | 1 |
| `apps/local-runtime/test/v7-hardware-unload.test.js` | 12 |
| `apps/local-runtime/test/v65-real-model-queue-e2e.test.js` | 1 |

Not covered / missing tests:
- No benchmark API/UI test and no runtime test of scripts/run-benchmarks.mjs data path.
- No distributed placement tests (no placement implementation).
- No non-Ollama local engine tests (MLX/llama.cpp absent).
- No load/unload UI flow test found (API tests only).

**Runtime evidence**

- reports/evidence/v64-model-release-live-e2e-2026-12-22.json: ok true; live qwen2.5:0.5b load→idle→release→/api/ps [] (CP-168/174), 4 tags intact.
- reports/evidence/v65-models-marketplace-live-e2e.json exists; v65-models-live-e2e.test.js 1/1 gated live (per workstream doc).
- reports/evidence/v65-real-model-queue-e2e-2026-12-22.json: ok true (real model queue E2E).
- reports/evidence/v6-real-ollama-qa-2026-12-21.json exists; baseline MATURITY_BASELINE: Ollama 0.40.18 installed, not running at baseline; qwen2.5:0.5b live evidence recorded later.
- Runtime defaults: SHALL_OLLAMA_URL default 127.0.0.1:11434 (app.js:1066); loopback-only enforced by createOllamaRuntimeClient (runtimeManagement.js; index.js:7-9).
- Benchmark CLI exists only (scripts/run-benchmarks.mjs); no /api route matched 'benchmark' in app.js route registrations (grep).

**Security implications**

- Loopback-only is enforced at client construction (index.js:7-9: URL must match 127.0.0.1|localhost|::1; runtimeManagement assertLoopbackEndpoint). Remote inference endpoints are refused — good boundary.
- Model installs spawn ollama pull hf.co/<identifier> with identifier regex ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ (app.js:11185-11193); this is network egress and disk usage. The v7 boundary gate (sink gate for model_install, remote:true) only runs when SHALL_V7_BOUNDARY_FACADE is explicitly enabled (default false).
- Load/unload/remove boundaries are wrapped by v7 boundary gate only when facade enabled; owner-only default-deny routes protect them otherwise. Remove delegates to Ollama DELETE only after explicit exact-name confirm (runtimeManagement header).
- Install job state is an in-memory Map (installJobs) keyed by jobId and only polled through owner route: jobs are lost on restart, map can grow for the process lifetime.
- Model unload impacts a shared Ollama server used by other local apps; modelReleaseAdapter restricts automatic unload to allow-listed Shall-owned models (owner:'shall') and only with flags; direct owner /runtime/ollama/unload can unload any named model — intentional owner action.
- Benchmark script writes to a data DB path under cwd data/, potentially a different DB than the configured runtime dataDir; could update scores in unintended DB when run from repo root.

**Known defects**

- Distributed placement is absent: roleRouting uses first online remote-control device id for a local_model capacity (roleRouting.js:122-130) but the local coding/model call runs on the host; explicit model selection sets deviceId null (app.js:6268+). No compute node model placement/scheduling exists.
- Benchmark is CLI-only: scripts/run-benchmarks.mjs opens join(process.cwd(),'data','shall-control-center.db') (not the active dataDir/profile) and defaults models qwen2.5-coder:7b,gpt-oss:20b; no owner API/UI to trigger/observe benchmarks; no benchmark route found in app.js.
- No UI wiring for /api/v1/runtime/ollama/load|unload|health (grep v3-client finds no calls); Models UI covers detection/toggle/install only. Loaded-model state comes via /settings/models probe (not necessarily real-time).
- Install jobs are in-memory only (no persistence/restart recovery), unbounded map; no concurrency cap on installs across different identifiers (only duplicate same-identifier running check at 11188).
- Power-aware unload is opt-in multiple flags (SHALL_RESOURCE_PROFILE_AWARE=1 and SHALL_MODEL_RELEASE_ENABLED=1; SHALL_V7_HARDWARE_UNLOAD=1 for v7 cycle) and hostResourceFacts probe is macOS pmset-specific; default OFF (app.js:6535-6590).
- Only Ollama is supported; MLX/llama.cpp/other local engines were not detected at baseline. No model activation scheduling/queue.
- Model state is copied across models/model_scores, modelMarketplace, routing inventory; no single source of truth; stale running/loaded status possible when Ollama crashes.

**Missing functionality**

- Benchmark API/UI + correct active dataDir + persisted benchmark job/scheduling; period/compare.
- Distributed placement of local models on compute nodes with health/capacity/power constraints.
- Unified model inventory/health truth across marketplace, model registry, routing inventory.
- Load/unload/keep-alive lifecycle controls in the UI and safe model warm-up eviction policy defaults (owner decision on flags).
- Multi-engine local runtime support; persistent installer job state; concurrent install limits; disk quota checks before pull.

**Duplication risks**

- Model inventory duplicated: models table + modelMarketplace catalogue/installed view + v7 routing inventory (owner-supplied capabilities) + modelDiscovery discovery rows.
- Health/running probes duplicated across runtime/ollama/health, settings/models runtime probe, plugin health adapter ollama probe, modelReleaseAdapter runningModels.
- Benchmark evidence written twice: benchmark_runs rows and model_scores records (discovery.recordScore) by the CLI script; risk of divergence.
- Model unload logic appears in direct route and modelReleaseAdapter + v7 hardware unload; ownership flags differ.

**Bottlenecks**

- Single Ollama loopback server; a load can take 60s+ (loadTimeoutMs 60_000) and no load concurrency control; large model weights cause disk/load pressure (disk pressure audit exists).
- Installer jobs are memory-only and polled; process restart loses them.
- No periodic health loop: health is checked on request; UI may show stale model running state.
- Benchmark runs use a local model sequentially; no parallel benchmark scheduling.

**Remediation**

1. **P1 · M (3-5 pd)** — Add owner benchmark API + UI, write benchmark_runs + model_scores using the active dataDir (fix scripts/run-benchmarks.mjs path), show scores in Models; add tests.
2. **P1 · S-M (2-4 pd)** — Fix placement semantics: set deviceId null unless a real compute-node executor is selected; when compute orchestration lands, place local models based on capacity/health (avoid first-online-device stamping).
3. **P1 · M (3-5 pd)** — Unify model inventory/health: one read model (models + model_scores + runtime state) used by marketplace, routing and readiness; add single periodic health probe with TTL.
4. **P2 · M (2-4 pd)** — Persist install jobs / add restart recovery and concurrent-install cap; surface runtime health/unload/load in UI; document flag-gated idle unload.
5. **P2 · S (1-2 pd)** — Decide default posture for power-aware unload (currently opt-in); add non-macOS facts fallback/fail-safe.

**Scores / target**

| Field | Value |
|---|---|
| Priority | P1 |
| Complexity | L |
| Effort estimate | 6–12 person-days |
| Owner area | Local inference runtime |
| Target milestone / wave | Phase Zero Wave 2 — local runtime benchmark/placement/inventory (V7.x follow-up) |

**Acceptance criteria**

- [ ] Owner can trigger a benchmark for a selected installed model from API/UI; results are written to the active profile DB and displayed; no invented scores when unavailable.
- [ ] A local-model routing decision never reports a deviceId for a device that will not execute it; real placement is only asserted when a compute node lease exists.
- [ ] One health probe/inventory truth is used by UI, routing and readiness; stale/unknown is labelled and blocks routing.
- [ ] Installer jobs survive restart or explicitly report lost; concurrent installs are bounded; pull paths are loopback/owner-gated.
- [ ] Loopback-only safety and no-secret guarantees remain (no remote endpoint accepted).

**Required validation**

- node --test packages/shall-inference/test/*.test.js packages/shall-model-discovery/test/discovery.test.js packages/shall-benchmarks/test/benchmarks.test.js apps/local-runtime/test/v65-models-marketplace.test.js apps/local-runtime/test/v64-model-release.test.js apps/local-runtime/test/v7-hardware-unload.test.js
- Live opt-in tests only where intentionally enabled (SHALL_V65_MODELS_MARKETPLACE_E2E / SHALL_V64_MODEL_RELEASE_E2E) — not run in this audit; no live model call here.
- Add + run benchmark API/UI tests, placement-null test, inventory unification tests; npm run local:l0/l1 targeted.

**External blockers**

- Real live model execution depends on a running local Ollama and available model weights (host-dependent; not run in this audit).
- Ollama binary presence/version is host-dependent; baseline detected 0.40.18; no guarantee at other hosts.
- No external blocker for benchmark API/inventory refactor (fixtures/fake runtime).

---

### 25 — Intelligent Deployment Engine

**State 7 — implemented but unavailable in installed application** · **Priority P0** · **Complexity XL** · **Effort 15–30 person-days + Apple signing lead time** · **Owner area:** Release / deployment / updater

**Business / engineering purpose**

Build and promote artifacts, stage release candidates, install/update/rollback and keep Dev/Stable consistent, with provenance/history and honest signing limits. Handle real installed macOS app bundles — not only synthetic content roots.

**State rationale**

A gated content-file updater exists with manifest/hash/channel/consent/backup/journal/rollback and 299 test() declarations; a release provenance route and a guarded Dev deploy script exist and have been operated (Dev running, Stable synced at the same tree). But the shipped updater explicitly refuses a real .app bundle (unsupported_app_bundle / unsupported_symlink), the app-bundle updater is an unwired prototype (ad-hoc only), update routes are unavailable without SHALL_UPDATE_ROOT plus injected updateSigningTrust (no bundled trust), and there is no deployment-history or release-candidate ledger. So deployment capability is implemented as code but unavailable in the installed app, and the installed build lags HEAD.

**Sub-capability states**

| Sub-capability | State | Note |
|---|---:|---|
| Content-file update engine + update center UI + update signing gate | 7 | 299 tests; requires env update root + injected trust; installed .app is refused. |
| Release provenance (installed/running/channel/artifact contradictions) | 2 | read-only owner route + UI, fail-closed on unobservable root; never Verified for source checkout. |
| App bundle updater prototype | 3 | ad-hoc re-sign only; not wired to routes/engine; no nested Mach-O/notarization; exercised on template/minimal app. |
| Guarded Dev/Stable deploy script | 2 | manually operated (Dev 6287effa, Stable ece4f6b6 same tree); requires L4 log; human-run. |
| Deployment history / release candidate ledger | 9 | missing; no table/route found. |

**Module / repo and source files**

- `scripts/shall-updates.mjs`
- `packages/shall-product/src/updatePolicy.js`
- `packages/shall-product/src/updateSigning.js`
- `apps/local-runtime/src/updateSigningGate.js`
- `apps/local-runtime/src/updateCenter.js`
- `apps/local-runtime/src/releaseRoute.js`
- `apps/local-runtime/src/releaseProvenanceAdapter.js`
- `apps/local-runtime/src/runtimeBuildInfo.js`
- `scripts/app-bundle-updater.mjs`
- `scripts/shall-app-bundle-update.mjs`
- `scripts/deploy-macos-dev.sh`
- `scripts/local/deploy-macos-dev-helpers.mjs`
- `scripts/package-macos-dmg.sh`
- `scripts/install-macos-app.sh`
- `.github/workflows/release.yml`

| Source file | Lines | Evidence |
|---|---|---|
| `scripts/shall-updates.mjs` | 1-60,334,420-491 | Content updater engine; app bundles refused: APP_BUNDLE_REFUSAL_CODE unsupported_app_bundle at 334; appBundleSafetyForRoot at 483; manifest/hash/consent/backup/journal/rollback |
| `packages/shall-product/src/updatePolicy.js` | 29 | AUTO_INSTALL_SUPPORTED = false |
| `apps/local-runtime/src/updateCenter.js` | 45-46,202,321,427 | APP_BUNDLE_DISABLED_STATEMENT; unsupported_app_bundle message; requiredCapability signed_app_bundle_updater; pure browser-safe UI controller |
| `apps/local-runtime/src/updateSigningGate.js` | 1-40,154 | route-level fail-closed signing gate for check/preview/apply; trust injected via createApp({updateSigningTrust}); no bundled key/default trust -> 503 update_signing_unavailable |
| `apps/local-runtime/src/app.js` | 13019-13105 | /api/v1/updates/status/check/preview/apply/rollback/channel; updateRoot required (503 if unset); updateSigning.verify* before engine; server-derived activeTasks |
| `apps/local-runtime/src/app.js` | 12972 | createUpdateSigningGate(updateSigningTrust) |
| `apps/local-runtime/src/releaseRoute.js` | 1-30,197,317 | owner-only read-only GET /api/v1/v7/release/provenance; server-derived observations only; no network/child process/write; source checkout Unknown, never Verified; 503 if runtime root unobservable |
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | 1-40,1337 total | maps observed build/install/migration facts into release provenance; contradictions build/commit/channel/artifact hashes |
| `scripts/app-bundle-updater.mjs` | 1-23,49-58 | PROTOTYPE not wired to routes/engine: ad-hoc codesign only, no Developer ID/hardened runtime/notarization, no publisher trust anchor, unsigned candidate, no nested Mach-O, no crash journal; plan/apply/rollback API |
| `scripts/shall-app-bundle-update.mjs` | 1-495 | CLI for the prototype only |
| `scripts/deploy-macos-dev.sh` | 1-70+ | guarded local Dev deploy: clean committed tree, matching L4 evidence (or loud --skip-l4-check), build staging package, backup app/DB/config/Dock prefs, SIGTERM/restart, rename replace, LaunchServices, open, health/title/package-info verify, rollback on failure |
| `scripts/package-macos-dmg.sh` | 288 | DMG staging; channels separate app/bundle ids; ad-hoc signing only (per docs) |
| `.github/workflows/release.yml` | 1-20+ | workflow_dispatch only with required approval + approved_sha inputs; no tags/publish step; manual final qualification |
| `docs/implementation/STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md` | 138-165 | installed app facts: Dev/Stable identity, commits, ad-hoc codesign (flags=0x2(adhoc), TeamIdentifier not set), tree match, notarization absent |
| `docs/implementation/CURRENT_CHECKPOINT.md` | 1-12 | CP-358: Dev running 6287effa; Stable installed ece4f6b6; local L4 PASSED 6287effa 6184/6014/0/170 707677ms; guarded deploy; no GitHub Actions; no release GO |
| `docs/implementation/workstreams/v64-app-bundle-update.md` | 1-30 | D08 characterization: real .app copy refused status not_initialized; symlink payload refused unsupported_symlink; content-only minimal signed app apply breaks codesign; rollback restores |

**Owner:** No named individual DRI at HEAD. Owner area: Release / deployment / updater (commit f1848a66 app-bundle prototype; D-05 signing deferred per FOUNDER_DECISIONS).

**Dependencies**

- SHALL_UPDATE_ROOT managed install dir + SHALL_UPDATE_SOURCE_DIR; state/install.json receipts and candidate manifests
- updateSigningTrust injected (trustedKeys with signerId/teamId); no bundled trust
- SHALL_UPDATE_CHANNEL stable/development (beta unsupported per ledger), install state, backup/journal dirs
- macOS /usr/bin/codesign + /usr/bin/plutil; Apple signing identity/notarization (external)
- release provenance observations: health, database readiness, migration count, readiness latest, runtime root/package.json/scripts/shall.mjs VERSION
- deploy-macos-dev.sh: git, L4 log evidence, sqlite3, plutil, Dock prefs, loopback health; package-macos-dmg.sh/build staging
- D-05 signing/notarization deferred (FOUNDER_DECISIONS), owner release GO required

**Integration points**

- /api/v1/updates/* routes app.js:13019-13105 (owner-only; updateRoot + updateSigning gate before engine); Settings → Updates & Versions controller (v3-client.js:11051-11084; updateCenter.js)
- GET /api/v1/v7/release/provenance (releaseRoute.js:317; app.js:16339) + v3-client Release Provenance section (v3-client.js:18734,18954)
- scripts/deploy-macos-dev.sh + helpers operate installed ~/Applications app; CP-358 records guarded deploy of Dev 6287effa and Stable ece4f6b6
- scripts/app-bundle-updater.mjs NOT imported by scripts/shall-updates.mjs or routes (header lines 3-5)
- release workflow manual-only workflow_dispatch with approved_sha token; release.yml no publish step
- release provenance adapter maps observedBuild via runtimeBuildInfo.js (server-owned sources only)

**Test coverage measured (static test() count, not executed in this audit)**

- Static test() count across update/release/package test files matched by filename patterns; not executed in this audit.
- Direct tests counted: **299** test() declarations.

| Test file | test() count |
|---|---:|
| `apps/local-runtime/test/v64-updates.test.js` | 18 |
| `apps/local-runtime/test/v64-update-center-ui.test.js` | 22 |
| `apps/local-runtime/test/v64-app-bundle-updater.test.js` | 10 |
| `apps/local-runtime/test/v64-appbundle-refuse.test.js` | 9 |
| `apps/local-runtime/test/v64-bundle-status.test.js` | 5 |
| `apps/local-runtime/test/v64-bundle-ui.test.js` | 12 |
| `apps/local-runtime/test/v64-updater-cli.test.js` | 7 |
| `apps/local-runtime/test/v64-updates-apply-e2e.test.js` | 3 |
| `apps/local-runtime/test/v64-app-bundle-update-e2e.test.js` | 1 |
| `apps/local-runtime/test/v7-p010-release-*.test.js` | 0 |

Not covered / missing tests:
- No test of an end-to-end signed+notarized app-bundle update in the installed app (does not exist).
- No deployment history/ledger tests (no implementation).
- No test that update routes work in the packaged installed app without SHALL_UPDATE_ROOT/trust (default is 503).
- No crash/power-loss test for the real bundle swap (prototype has no crash journal).

**Runtime evidence**

- CP-358 (CURRENT_CHECKPOINT.md:1-12): Dev running Vanthor Dev 0.1.0 (301) commit 6287effa; Stable installed (not running) main tree ece4f6b6; local L4 PASSED verified 6287effa: 6184 tests / 6014 pass / 0 fail / 170 skip / 707677ms; guarded deploy with backups; Stable synced; PR #72 merged main ece4f6b6; no GitHub Actions; no commercial release/signing.
- Audit verification: git rev-parse 6287effa^{tree} = git rev-parse ece4f6b6^{tree} = 417a08d9e06af4536bc2f563fa6f99669a3d430e (Dev and Stable installed content tree equal). HEAD c6b88732 is 20 commits after 6287effa and 19 after ece4f6b6.
- STEER doc lines 151-165: Dev running Vanthor Dev 0.1.0 (301) 1e87ea34 at loopback 3996/Stable 73515bc7 (earlier checkpoint); both codesign --verify --deep --strict valid; flags=0x2(adhoc), Signature=adhoc, TeamIdentifier not set; tree match; Gatekeeper/notarization absent; manual UX checklist pending.
- D08 real-bundle characterization: real installed app copy as root => status {ok:false,code:'not_initialized'}; staged as <root>/app + valid receipt => preview refuses unsupported_symlink (30 symlinks in installed bundle); minimal signed symlink-free app allows content-only apply, modifies files, codesign --verify then exits 1; rollback byte-exact restores.
- update routes: default no SHALL_UPDATE_ROOT => 503 update_root_not_configured; updateSigningGate has no bundled trust => 503 update_signing_unavailable before engine calls. No packaging/launch grep hit sets these (docs confirm 'no managed update root by default').
- No deployment-history table/route found: grep deployments/deployment_history/release_candidate in runtime source/migrations returns only unrelated integrationQueue candidate resource release and synthetic portfolio fixtures.
- Latest L4 at 6287effa (707677ms, 6184 tests) predates HEAD; no L4 at HEAD in this audit.

**Security implications**

- Ad-hoc signing only: codesign --verify passes locally but there is no Developer ID Application identity, hardened runtime, secure timestamp or notarization. TeamIdentifier not set. A quarantined download on another Mac would be blocked. This is not a production distribution path (FOUNDER D-05 deferred; release GO absent).
- App bundle updater prototype manifest is an integrity manifest (sha256 of payload bytes), not a publisher signature/trust anchor — anyone able to rewrite the candidate directory can rewrite its manifest (header AD_HOC_LIMITATIONS). No network/revocation/notarization check.
- Prototype re-signs outer bundle ad-hoc only; candidate must be unsigned (no Contents/_CodeSignature); nested Mach-O (helpers/frameworks/dylib/bundled Node/native host) is not re-signed; exercised only on template minimal .app. No crash journal across power loss between the two renames.
- Real .app update by content updater must be refused: applying content files to a real bundle would leave codesign --verify failing (a sealed resource modified). The engine refuses bundle-shaped roots/targets. Good fail-closed, but no usable bundle update path.
- Update signing gate: no bundled key; trust injected via createApp({updateSigningTrust}); missing/invalid returns 503 before any lock/audit/consent/staging/backup/app write. Candidate integrity hash alone (without signing) is integrity not authenticity.
- Deploy script is guarded: clean committed tree, L4 log must contain '[L4] PASSED (verified)' and the deployed SHA; active prompt run/child model process conflict refuses; backs up app/DB/config/Dock prefs; rollback on post-replace failure. --skip-l4-check is an explicit loud bypass.
- Serving update routes with SHALL_UPDATE_ROOT configured grants local filesystem write reach under root; only owner-gated; channel validation and path allowlists exist in updatePolicy.

**Known defects**

- Installed-app update path is not usable: shipped content updater refuses a real .app (unsupported_app_bundle / unsupported_symlink), the app-bundle updater prototype is unwired and ad-hoc-only. updateCenter.js says 'App bundle updates are disabled in this build — a signed app-bundle updater is required' but there is no way to satisfy it.
- Default packaged runtime has no managed update root and no update signing trust: /api/v1/updates routes return 503 by default; no persisted owner config path to set them (env + createApp injection only).
- No deployment history / release-candidate ledger: no table, route or script record for deployment events (commit, artifact sha, l4 evidence sha, operator, timestamp, result). Release provenance is a point-in-time observation, not history.
- Installed builds lag HEAD: Dev 6287effa is 20 commits behind c6b88732; Stable ece4f6b6 is 19 behind. Deploy-to-Dev is manual script; Stable synced manually.
- No signed/notarized release artifacts. No Developer ID evidence; release GO absent; 0 qualification days. beta channel unsupported (CHANNELS stable/development per ledger).
- Release path manual-only and CI-hosted workflow_dispatch-gated; release.yml has no publish step; no automated build→signed artifact→candidate chain.
- No automatic rollback for a failed installed-app launch after update; no crash-safe journal for real .app swap (prototype only handles thrown errors inside one process).

**Missing functionality**

- Signed+notarized app-bundle update path wired into /api/v1/updates and Settings (or formally remove the update feature from installed UX while keeping honesty).
- Persisted owner update configuration (update root, trusted signing keys) and a way to initialize/adopt a real app install.
- Deployment history ledger + API/UI; release candidate promotion and approvals tied to source manifest/L4 evidence.
- Crash-safe bundle swap/journal, nested Mach-O re-sign, rollback for launch failures.
- Automated Dev/Stable deploy after fresh L4 (still guarded) and installed-build-at-HEAD verification; Windows/mobile packaging beyond macOS.
- Beta channel support if required; key management for update signatures.

**Duplication risks**

- Three deployment/update paths coexist: scripts/shall-updates.mjs content updater, scripts/app-bundle-updater.mjs prototype, scripts/deploy-macos-dev.sh installer; each has its own manifest/backup/rollback logic; updateCenter.js the UI.
- Release provenance (releaseRoute/releaseProvenanceAdapter/runtimeBuildInfo) overlaps installed/running consistency facts in deploy script and package-info; no shared vocabulary.
- Backup/rollback implemented in content updater journal, app-bundle prototype, deploy script and DB backup scripts — duplication of recovery logic.

**Bottlenecks**

- Manual deployment requires a preceding full local L4 (latest 707677 ms ≈ 11.8 min), human approval, backups and relaunch; no automation.
- Apple Developer signing/notarization needs credentials/network and lead time (external).
- Installed apps lag HEAD; re-deploy consumes a big L4 run and manual intervention.
- Content-update apply copies whole candidate files and uses synchronous backups; no incremental patching.

**Remediation**

1. **P0 · XL (15-30 pd + signing lead time)** — Decide distribution posture: obtain Apple Developer ID/notarization (owner/Apple external), then wire app-bundle-updater behind owner routes with full bundle re-sign + crash journal + launch/health verification; otherwise remove/disable update claims clearly (current disabled statement remains). P0 to avoid a false installed-app update expectation.
2. **P1 · M (2-4 pd)** — Add deployment history ledger and record every guarded Dev/Stable deploy and update apply/rollback: commit SHA, tree, artifact sha256, channel, L4 evidence sha256, operator, timestamp, outcome, rollback target; expose owner read API + UI. No history exists today.
3. **P0 · S (same-day operational)** — Re-deploy Dev and Stable from audited HEAD after fresh local L4 with guarded deploy; record SHA/L4; verify tree equality and health.
4. **P1 · M (2-4 pd)** — Make update root/trust owner-configurable persistently (initialised via explicit CLI/owner action, never default), and surface exact unavailable reasons in UI (currently many 503s).
5. **P1 · L (6-10 pd)** — Add release-candidate promotion: build artifact -> signed candidate -> preview/consent -> apply -> verify -> rollback; bind to release workflow (manual-only) and source manifest.

**Scores / target**

| Field | Value |
|---|---|
| Priority | P0 |
| Complexity | XL |
| Effort estimate | 15–30 person-days + Apple signing lead time |
| Owner area | Release / deployment / updater |
| Target milestone / wave | Phase Zero Wave 1 — P0 release/update trust path + deployment history |

**Acceptance criteria**

- [ ] On a temp copy of a REAL installed .app, a signed candidate can be previewed, consented, applied, verified (codesign --verify --deep --strict exit 0, app launches, health OK) and rolled back byte-exactly; no real installed app is modified without explicit owner action.
- [ ] Deployment history exists and records each Dev/Stable deploy and update apply/rollback with commit/artifact/L4 digest/outcome; owner can list it; a test proves recording.
- [ ] Installed Dev and Stable report the same observed tree at an audited HEAD; installed/running/channel contradictions surface in release provenance.
- [ ] Update routes fail closed with honest reason codes when update root/trust are unset; configuring them is an explicit owner action, not an env undocumented side effect.
- [ ] Signing limits are stated in UI/route: ad-hoc is not presented as distribution-ready; no release GO claim without Developer ID/notarization evidence.

**Required validation**

- node --test apps/local-runtime/test/v64-updates.test.js apps/local-runtime/test/v64-update-center-ui.test.js apps/local-runtime/test/v64-app-bundle-updater.test.js apps/local-runtime/test/v64-appbundle-refuse.test.js apps/local-runtime/test/v7-p010-release-provenance-route.test.js ... (full update/release families).
- SHALL_V64_APP_BUNDLE_E2E=1 node --test apps/local-runtime/test/v64-app-bundle-update-e2e.test.js (macOS only; copies real installed app to temp; uses codesign/plutil).
- New: deployment-history recording test; flag on/off release provenance route; temp real-bundle apply/rollback codesign verify test once signer exists.
- scripts/deploy-macos-dev.sh --dry-run with fresh L4 log; never run a real deploy from this audit.

**External blockers**

- Apple Developer ID Application certificate + notarization credentials/network; currently no signing identity/TeamIdentifier. Owner decision on distribution signing (D-05 deferred).
- Owner release GO / final qualification authorization is absent; workflows remain manual-only until owner explicitly requests final qualification.
- No genuine blocker for deployment-history ledger or update-config persistence (code only).

---

### 38 — Local CI & Engineering Productivity

**State 4 — partially implemented** · **Priority P2** · **Complexity M** · **Effort 5–10 person-days** · **Owner area:** Engineering productivity / local CI

**Business / engineering purpose**

Reproducible local L0–L4 pipeline (lint/security/migrations/build/tests/browser), test budget enforcement, merge trains/admission, timing metrics (p50/p95), test failure reporting, caching and worktree/disk hygiene; GitHub Actions manual-only.

**State rationale**

A real local pipeline exists (scripts/local/pipeline.mjs with L0-L4, explicit selections, isolation, exit codes 0/1/2/3, budget wrapper, L4 container plan/execute, security scan) with 144 direct tests, plus real L4 PASSED evidence at 6287effa (6184 tests, 6014 pass, 0 fail, 170 skip over 707677 ms), worktree hygiene/inventory (741→242 worktrees, ~76 GiB reclaimed) and operational observation. Missing: caching, local p50/p95 timings (only GitHub queue latency baseline), structured test-failure/flake reporting, local merge train (pr-train is GitHub-dependent/dormant), scheduled hygiene; 170 skips and heavy L4 remain.

**Sub-capability states**

| Sub-capability | State | Note |
|---|---:|---|
| L0–L4 local pipeline, budget wrapper, isolation, security scan | 2 | 19+ tests; real L4 PASSED at 6287effa; no tests executed at HEAD in this audit. |
| CI metrics / train admission / capacity gate | 3 | scripts + 87 tests; GitHub API/capacity dependent; dormant under local-first. |
| Caching, local timings p50/p95, failure analytics | 4 | per-command durationMs exists in JSON report; no cache, no percentile aggregation, failure list is step-level only. |
| Worktree hygiene / disk / operational observation | 2 | one real apply run with evidence; standalone scripts, no dedicated behaviour tests, no schedule. |

**Module / repo and source files**

- `scripts/local/pipeline.mjs`
- `scripts/local/README.md`
- `scripts/local/l4-container.sh`
- `scripts/local/l4.Dockerfile`
- `scripts/local/security-scan.mjs`
- `scripts/local/operational-observation.mjs`
- `scripts/local/worktree-inventory.mjs`
- `scripts/local/worktree-hygiene.mjs`
- `scripts/ci/run-budgeted-tests.mjs`
- `scripts/ci/verify-workflow-triggers.mjs`
- `scripts/ci/classify-changes.mjs`
- `scripts/ci/admission-lease.mjs`
- `scripts/ci/capacity-gate.mjs`
- `scripts/ci/ci-metrics.mjs`
- `scripts/ci/pr-train.mjs`
- `scripts/ci/stale-run-audit.mjs`
- `.github/ci-budget.json`
- `.github/workflows/ci.yml`

| Source file | Lines | Evidence |
|---|---|---|
| `scripts/local/pipeline.mjs` | 1-56,58-134,387-475 | PIPELINE_SCHEMA, LEVELS L0..L4, exit codes, safety defaults, budgets L4 900..7200; report fields durationMs; usage/level list; no caching |
| `scripts/local/pipeline.mjs` | 705-710,709-760,1395+ | testArgv node --test --test-concurrency/timeout; createIsolation temp HOME/TMPDIR/XDG/SHALL_DATA_DIR/KEYCHAIN_VAULT_TEST=0; L4_CHECKOUT_BRANCH l4-candidate |
| `scripts/local/README.md` | 1-40,60-125,120-190 | L0-L4 commands, exit codes, L1/L2 selection, L3 steps, L4 plan/default budget, report contract, isolation/no network |
| `scripts/local/l4-container.sh` | 1-72 | container entry: validate CI_TEST_BUDGET_SECONDS, secret scan, budgeted full node --test, packaging smoke |
| `scripts/local/l4.Dockerfile` | 1-22 | node:24-bookworm, node user, pinned Playwright cache HOME, workdir |
| `scripts/local/security-scan.mjs` | 1-40,487-492 | blocking secret-scan; advisory privacy scan; offline deps; npm audit opt-in only; exit 0/1/2/3 |
| `scripts/ci/run-budgeted-tests.mjs` | 1-78 | wall budget wrapper shared by L3/L4 and CI; CI_TEST_BUDGET_SECONDS |
| `scripts/ci/verify-workflow-triggers.mjs` | 1-558 | offline workflow_dispatch event matrix validator; used by L0 when present |
| `scripts/ci/ci-metrics.mjs` | 1-60,134-309 | GitHub Actions GET-only metrics; p50/p95 R-7 percentile; queueLatencySeconds; wallRunnerMinutes; needs GITHUB_TOKEN; network |
| `scripts/ci/pr-train.mjs` | 1-22 | local PR-train control; remote/GitHub checks; requires capacity-gate allow; state in git-dir; dormant local-first |
| `scripts/ci/capacity-gate.mjs` | 234 | capacity gate used by pr-train/admission; busy/tight/unknown/stale => defer exit 2 |
| `.github/ci-budget.json` | 1-13 | maxTestWallSeconds 900; testConcurrency 2; testCommand node --test ... |
| `.github/workflows/ci.yml` | 1-17 | workflow_dispatch only; local-first manual final-qualification mode |
| `scripts/local/worktree-hygiene.mjs` | 2-24 | D-06; default plan; --apply --yes; non-forced remove only; no branch deletion |
| `scripts/local/operational-observation.mjs` | 1-30 | read-only operational collector baseline (2026-12-25); loop observation only, 0 formal 14-day days (CP-358) |

**Owner:** No named individual DRI at HEAD. Owner area: Engineering productivity / local CI (workstreams w657/w658/w748 plus CI metrics).

**Dependencies**

- Node >=22.5, git, npm; Docker/Podman only for L4 execute; Chromium + playwright-core for browser E2E
- .github/ci-budget.json, scripts/ci/run-budgeted-tests.mjs, scripts/secret-scan.mjs, scripts/privacy-scan.mjs, scripts/branding/check-legacy-branding.mjs
- local git worktrees and temp directories; /tmp cache for worktree inventory
- GitHub API + GITHUB_TOKEN for scripts/ci/ci-metrics.mjs / pr-train / stale-run-audit (dormant; not used locally)
- Docker daemon/container image for L4 execute; no network inside (--network none)

**Integration points**

- package.json scripts local:l0..local:l4 → scripts/local/pipeline.mjs (package.json:24-28); npm test workspaces; exit codes 0/1/2/3
- scripts/ci/run-budgeted-tests.mjs shared by L3/L4 and GitHub ci.yml
- scripts/ci/verify-workflow-triggers.mjs run by L0 when present; all workflows manual-only workflow_dispatch
- .github/ci-budget.json budget 900s full CI, 25min test job, concurrency 2, testCommand; L4 local override 60..7200 via --budget-seconds
- scripts/local/security-scan.mjs wraps secret-scan + privacy-scan + offline npm ls; no gh
- worktree-inventory/hygiene standalone CLI; reports/evidence files; worktree count observable via git worktree list

**Test coverage measured (static test() count, not executed in this audit)**

- Static test() count; not executed in this audit.
- Direct tests counted: **144** test() declarations.

| Test file | test() count |
|---|---:|
| `apps/local-runtime/test/v10-local-pipeline.test.js` | 19 |
| `apps/local-runtime/test/v10-ci-governance.test.js` | 7 |
| `apps/local-runtime/test/v10-ci-metrics.test.js` | 27 |
| `apps/local-runtime/test/v10-ci-train-admission.test.js` | 32 |
| `apps/local-runtime/test/v10-ci-train-independent-audit.test.js` | 22 |
| `apps/local-runtime/test/v10-ci-train-revalidation.test.js` | 28 |
| `apps/local-runtime/test/v10-local-workflow-triggers.test.js` | 9 |

Not covered / missing tests:
- No behaviour tests for worktree-hygiene.mjs / worktree-inventory.mjs (only allowlist path mentions).
- No caching implementation to test; no local percentile aggregation tests.
- No structured per-test failure/flake parser tests.
- No active after-local-first CI metrics measurement (48h after not measured).

**Runtime evidence**

- CP-358 (CURRENT_CHECKPOINT.md:5): local L4 PASSED verified at 6287effa — 6184 tests / 6014 pass / 0 fail / 170 skip / 707677ms; Development GO, commercial release NO-GO.
- L4_SKIPPED_TEST_CLASSIFICATION_2026-12-25.md:18 / reports/evidence/l4-skipped-test-classification-2026-12-25.json: earlier L4 at 1e87ea34 totals tests 6120, pass 5950, fail 0, skipped 170, duration_ms 454253.989208; env node:24-bookworm linux/arm64 Node v24.24.0, CI=1, docker run --network none, concurrency 2, budget 1800. 170/170 skips classified: 111 opt-in, 54 non-darwin, 5 missing tool/cache (0 unconditional).
- CI metrics baseline (docs/implementation/workstreams/v10-ci-metrics-baseline-after.md:290-310, window 2026-12-21T19:15Z→2026-12-23T19:15Z, pre local-first): 582 runs, 605 jobs, 333 runs failures, 52 cancelled, wallRunnerMinutes 4289.233, jobConcurrency max 20, runConcurrency 48; queueLatencySeconds p50 7 s, p95 957.6 s, max 4278 s. After-48h NOT MEASURED (local-first stop of hosted workload).
- Worktree hygiene evidence (reports/evidence/worktree-hygiene-2026-12-25.json): 741→242 registered, removed 500, 0 failures, 79,925,084 KiB reclaimed (~76.22 GiB), 25 batches, forceUsed false, branchDeletions 0, networkCalls 0; audit-time git worktree list --porcelain = 260 registered.
- reports/evidence/v10-worktree-inventory-2026-12-24.json: 669 registered; linked disk total 98,978,543 KiB; median 147,929 KiB; p95 223,002 KiB; wallMs 136,423.
- No cache: grep 'cache' in scripts/local/pipeline.mjs hits only XDG_CACHE_HOME isolation temp path and Dockerfile Playwright cache assertions; no task/test result cache exists.
- Per-command durationMs is recorded in JSON report (pipeline.mjs:387-475; README report contract), but no percentile aggregation across runs is written; p50/p95 exist only in GitHub ci-metrics.mjs.
- operational-observation baseline: reports/evidence/d03-operational-observation-baseline-2026-12-25.json (D-03 lane; loop only, 0 formal 14-day days); worktree/disk pressure flagged.

**Security implications**

- Safety defaults are strong: L0-L4 isolation gives throwaway HOME/TMPDIR/XDG/SHALL_DATA_DIR; SHALL_KEYCHAIN_VAULT_TEST=0; credential env names removed; L2 refuses main checkout and needs linked non-main worktree; L4 network none, resource caps; L4 default is plan-only; exit 3 for skipped/missing never verified.
- L4 --execute needs explicit owner flag and all prerequisites; default plan does not run heavy suite (pipeline README). CI_TEST_BUDGET_SECONDS validated 60..7200.
- Escape hatches are explicit and auditable but can weaken assurance: --allow-glob for glob/full selection, --allow-dirty for SHA checks, deploy --skip-l4-check; they print warnings and leave report fields (workingTreeDirty etc.).
- ci-metrics/pr-train emit GitHub GETs with GITHUB_TOKEN/GH_TOKEN (Bearer, never printed); snapshot files local. They are network/credential paths and not run in local-first. GitHub workflows have workflow_dispatch only (manual).
- worktree-hygiene removes dirs (only git worktree remove non-forced) after safety probes; no rm -rf/force/branch delete. It only processes .worktrees/worker-<n>-* worktrees and protects active owner names (DEFAULT_PROTECTED_NAMES). Its standalone script has no dedicated tests, so regression risk is untested.
- worktree inventory README: output privacy — stable path-hash ids by default; --local-paths emits absolute paths, do not commit.

**Known defects**

- No caching: pipeline.mjs has no test/task result cache (grep cache = isolation paths only); every run repeats all selected work. Caching is a named requirement and is absent.
- Local timings lack percentiles: per-run durationMs exists, but p50/p95 aggregation exists only for GitHub queue latency (ci-metrics.mjs) and the after-local-first 48h measurement is NOT MEASURED. Local history is not persisted by default beyond terminal output/optional JSON.
- Structured test failure/flake reporting is minimal: report.failures records stepId/message/exitCode only; no per-test failure parsing/TAP aggregation/flake history. L4 170 skipped tests classified but opt-in/browser gates are not part of default pipeline.
- No working local merge train: pr-train.mjs requires GitHub PR checks + green main ci push run + capacity gate; with workflows workflow_dispatch only and local-first stop, that state cannot be produced; it is dormant/discipline only (state in git-dir, never committed).
- Worktree hygiene/inventory scripts are not wired into pipeline/scheduler and have no dedicated behaviour tests (only allowlisted evidence paths in vanthor-tests-compat-policy.test.js:179-180); cleanup is manual and worktree count regrew 242→260.
- L4 is heavy: latest recorded 707,677 ms (≈11.8 min) for 6184 tests with 170 skip and needs a Docker container; 111 opt-in tests (94 browser) are skipped by default. Skipped/browser/platform coverage is invisible in a green run (exit 0 with 170 skip).
- Local-first transition intentionally stopped hosted Actions; pre-rollout metrics are baseline only; no after measurement. CI docs baseline uses pre-rollout data with 57% run failures.

**Missing functionality**

- Result caching (test/step cache keyed by tree/inputs) — absent.
- Local p50/p95 timing aggregation + historical trend store; flake/retry analytics.
- Structured per-test failure report (JUnit/TAP parsing) and triage summary.
- Local merge train / queue that works without GitHub; capacity/admission offline equivalents.
- Scheduled worktree hygiene + disk quota; tests for hygiene/inventory.
- Local schedule for opt-in gates (111) and platform/macOS lane; after-change metrics.

**Duplication risks**

- L3 and L4 both reuse run-budgeted-tests.mjs; security-scan wrapper repeats secret-scan/privacy-scan; verify-workflow-triggers vs v10-local-workflow-triggers tests cover same policy — small duplication is intentional but drift risk exists.
- scripts/ci/ci-metrics.mjs GitHub queue latency definitions vs local pipeline timings; two timing systems with no shared schema.
- operational-observation.mjs may overlap diagnostics/readiness routes; worktree-inventory vs worktree-hygiene vs git worktree list each re-enumerate worktree state; pr-train vs integrationQueue ownership/admission concepts.

**Bottlenecks**

- Latest L4 707,677 ms / 6184 tests; container-only; --l4 --execute heavy; re-running full L4 required before each guarded deploy.
- No cache → every targeted or full run repeats work.
- 170 skip with 111 opt-in means default green runs omit many security/behavior paths; verifying those needs explicit env and time.
- 260 worktrees registered at audit; disk pressure (baseline ~98% volume use per MATURITY_BASELINE; 76 GiB reclaimed once); manual hygiene.
- GitHub metrics/train path needs network/token and cannot operate in local-first.

**Remediation**

1. **P2 · S-M (2-3 pd)** — Persist local pipeline reports (JSON per run) and aggregate per-command durations into p50/p95 + failure summary; parse node --test output for per-test failures. Add a small read-only report script + tests.
2. **P2 · M (3-5 pd)** — Add opt-in local result cache keyed by tree SHA + command + env; include hits/misses in report; never treat a cache hit as a fresh verified pass without label.
3. **P1 · S-M (2-4 pd)** — Schedule/check worktree hygiene via operational observation with threshold alerts; add node:test coverage for worktree-hygiene/inventory; expose count/disk in readiness.
4. **P2 · M (3-5 pd)** — Make a local merge train feasible (drop GitHub dependency or mark pr-train dormant/unavailable; add offline queue/admission) and measure after-local-first baseline from new runs.
5. **P2 · S-M (1-3 pd)** — Add a lighter changed-files lane and rotating opt-in gate schedule; report skip coverage explicitly in every green output. Keep manual-only GitHub.

**Scores / target**

| Field | Value |
|---|---|
| Priority | P2 |
| Complexity | M |
| Effort estimate | 5–10 person-days |
| Owner area | Engineering productivity / local CI |
| Target milestone / wave | Phase Zero Wave 3 — local CI metrics/caching + worktree hygiene (V7.x follow-up) |

**Acceptance criteria**

- [ ] A local run writes a persisted report with per-command/per-test durations, failure names and p50/p95 across recent runs (no invented numbers; unknown labelled).
- [ ] Optional cache reports hit/miss and never promotes skipped/cached data to verified.
- [ ] Worktree hygiene/inventory have tests and a scheduled or thresholded check; worktree count/disk appear in operational evidence.
- [ ] A local-only merge-train/admission flow exists or pr-train is explicitly marked dormant/unavailable; no remote requirement in the local path.
- [ ] Default L0-L4 output continues to distinguish passed vs not-verified (exit 3) and preserves no-network/keychain isolation.

**Required validation**

- node --test apps/local-runtime/test/v10-local-pipeline.test.js apps/local-runtime/test/v10-ci-governance.test.js apps/local-runtime/test/v10-ci-metrics.test.js apps/local-runtime/test/v10-ci-train-admission.test.js apps/local-runtime/test/v10-ci-train-independent-audit.test.js apps/local-runtime/test/v10-ci-train-revalidation.test.js apps/local-runtime/test/v10-local-workflow-triggers.test.js
- Run npm run local:l0 and a targeted npm run local:l1 -- --test-files ... at HEAD after edits; record output. Do not rerun full L4 in this audit.
- Add + run new tests for report aggregation, cache labels, hygiene/inventory temp repos.

**External blockers**

- No external blocker for local report/caching/hygiene tests.
- Docker/Podman daemon + container image needed for real L4 execute; GitHub API/token needed for ci-metrics/pr-train (not used local-first).
- Owner permission required to resume any hosted workflow/final qualification; GitHub Actions remains manual-only.
- Windows/mobile verification unavailable on this host.

---

## 6. Reusable code (do not rebuild)

| Code | Reuse |
|---|---|
| `packages/shall-product/src/computeNetwork.js` | Lease/token/claim/receipt state machine and audit_events idempotency (cnclaim_/cnreceipt_ id). Reuse as the contract layer for a real worker; do not build a second lease ledger. |
| `packages/shall-device/src/index.js + packages/shall-remote/src/index.js (verifyDeviceRequest, deviceAuth)` | Existing Ed25519 request-signature verification, one-time pairing tokens, fencing tokens, device policies; mount/bridge to local-runtime and fix agent header/signature contract. |
| `packages/shall-product/src/spendingAuthority.js + budgetLedger.js + apps/local-runtime/src/spendingRuntime.js` | Scope hierarchy, reservation/reconcile/unknown quarantine, billing permissions and receipt binding. Already runtime-wired behind a flag; add UI/forecast rather than reimplementing. |
| `packages/shall-router/src/failover.js + failoverRouting.js` | Pure failure classification/cooldown/recovery-probe policy with 34 tests. Wire into the provider failure path; do not invent a new failover rule set. |
| `packages/shall-product/src/providerRouting.js + apps/local-runtime/src/providerRoutingExplain.js` | Deterministic capability/health/cost route decision and ranked/excluded explanation. Use as the one routing core for dispatch after unifying inputs. |
| `packages/shall-product/src/integrationQueue.js + apps/local-runtime/src/lifecycleIntegration.js` | Writer lease/CAS/ref-update/combined-check validation/conflict diagnostics and real local git adapter; extend candidate intake and revert rather than adding another queue. |
| `scripts/local/pipeline.mjs + scripts/ci/run-budgeted-tests.mjs + scripts/local/security-scan.mjs` | L0-L4 driver with isolation, exit-3 semantics, budget wrapper and scan wrapper. Add report persistence/aggregation here; do not fork a new CI runner. |
| `scripts/local/worktree-inventory.mjs + scripts/local/worktree-hygiene.mjs` | Safe plan/apply hygiene with evidence; add tests and scheduling. Reuse its low-IO inventory and privacy hash ids. |
| `packages/shall-inference/src/runtimeManagement.js + apps/local-runtime/src/modelMarketplace.js + modelReleaseAdapter.js` | Loopback-only Ollama client, runtime probes, install/release logic; build benchmark API and unified inventory on top. |
| `apps/local-runtime/src/updateSigningGate.js + packages/shall-product/src/updateSigning.js + releaseRoute/releaseProvenanceAdapter` | Fail-closed signing gate, provenance mapping and read-only provenance route; reuse for signed bundle updater and deployment history rather than new trust logic. |
| `scripts/deploy-macos-dev.sh + scripts/local/deploy-macos-dev-helpers.mjs` | Guarded local deployment with backups/L4 evidence/health checks; add deployment-history recording here; keep --dry-run. |
| `apps/local-runtime/src/providerRoutingExplain.js` | Bounded query parser + pure projection pattern for explain UIs; also candidate to explain the actual stored prompt routing decision. |

## 7. Quick wins

### QW-01 — P1 · S (0.5-1 pd)

Fail-closed compute worker token: verifyNodeToken must return false when worker_token_hash is null; add a rotation path for legacy rows and a test on heartbeat/lease acquire.

Files: `packages/shall-product/src/computeNetwork.js:77-84`

### QW-02 — P1 · S-M (2-4 pd)

Device heartbeat trust: align scripts/shall-device-agent.mjs to send x-device-id + x-device-timestamp and sign method\npath\ntimestamp\nsha256(body); call verifyDeviceRequest on local-runtime device heartbeat route (or mount deviceAuth); add accept/reject/replay tests.

Files: `apps/local-runtime/src/app.js:5631-5637` · `scripts/shall-device-agent.mjs:55-66` · `packages/shall-remote/src/index.js:33-77`

### QW-03 — P1 · S (1-2 pd)

Flag-safe Budget UI: when GET /v7/spending/status reports enabled or unified flag is on, render the unified spending status/budgets/reservations/receipts instead of calling legacy /v7/budget that returns 409.

Files: `apps/local-runtime/src/v3-client.js:18564,18183-18250` · `apps/local-runtime/src/app.js:6876-6910`

### QW-04 — P2 · XS (0.5 pd)

Label /api/v1/v7/routing/decide and /explain UI as planning-only (not used by dispatch) until unified; add one banner and a doc line; no behavioural change.

Files: `apps/local-runtime/src/v3-client.js:27929,27958` · `docs/implementation/workstreams/v7-routing-explain.md`

### QW-05 — P1 · S-M (2-3 pd)

Add temp-repo node:test for worktree-hygiene/inventory (plan only; temp apply; refuses dirty/unmerged/protected; branch refs preserved) and run hygiene --plan from the local observation loop.

Files: `scripts/local/worktree-hygiene.mjs` · `scripts/local/worktree-inventory.mjs` · `scripts/local/operational-observation.mjs`

### QW-06 — P1 · S (1-2 pd)

Add deployment-history records starting with the current Dev 6287effa / Stable ece4f6b6 deploy: one JSON/table row (channel, commit, tree, L4 log sha, operator, timestamp, result); read API first.

Files: `scripts/deploy-macos-dev.sh` · `apps/local-runtime/src/app.js`

### QW-07 — P2 · S (1-2 pd)

Add a small script that reads local pipeline JSON/L4 logs and prints/persists per-command p50/p95 and failure names; add npm script; no new runner.

Files: `scripts/local/pipeline.mjs:387-475` · `scripts/local/README.md`

### QW-08 — P2 · S (1 pd)

Fix scripts/run-benchmarks.mjs to open the active dataDir (use DATA_DIR/brand config or --db) instead of cwd/data and accept --model; add a tiny fixture test for argument/path resolution.

Files: `scripts/run-benchmarks.mjs:13-22`

### QW-09 — P2 · XS (0.5 pd)

Set roleRouting local_model capacity.deviceId to null unless a real executor exists (or add an explicit executable:false flag); keeps status truthful until compute placement lands.

Files: `packages/shall-router/src/roleRouting.js:122-130`

### QW-10 — P2 · S (same-day operational)

Re-deploy Dev and Stable from audited HEAD after a fresh local L4 with the existing guarded deploy script; verify tree equality and health; record L4 SHA.

Files: `scripts/deploy-macos-dev.sh` · `docs/implementation/CURRENT_CHECKPOINT.md`

## 8. Concrete immediate improvement tasks for Lead

Ordered by priority. Estimates are person-day ranges, not commitments. None of these were executed in this read-only audit.

### LEAD-C-01 — P0 · same-day ops: Sync Dev and Stable to audited HEAD c6b88732 after a fresh local L4

- **Scope files:** `scripts/deploy-macos-dev.sh`
- **Action:** Run a fresh local L4 (do not reuse 6287effa evidence), then guarded deploy Dev and sync Stable; record sourceCommit/L4 duration/pass counts and verify package-info, health, title, tree equality.
- **Acceptance:** Dev running sourceCommit == c6b88732 (or documented newer HEAD), Stable same tree, L4 log contains '[L4] PASSED (verified)' and the SHA, health 200, no app regression.
- **Validation:** scripts/deploy-macos-dev.sh --dry-run then guarded deploy with --l4-log; curl loopback health (read-only); record evidence.
- **Depends on:** fresh L4 at HEAD; owner approval for deploy

### LEAD-C-02 — P1 · S (0.5-1 pd): Close compute null-hash fail-open and set token expiry posture

- **Scope files:** `packages/shall-product/src/computeNetwork.js:77-84` · `packages/shall-product/test/computeNetwork.test.js`
- **Action:** verifyNodeToken returns false if no hash; document/require rotateNodeToken to adopt legacy nodes; enforce default/bounded max-age or explicit opt-out; add tests.
- **Acceptance:** Existing null-hash legacy node cannot heartbeat/acquire/renew/release; rotation restores access; tests added and pass.
- **Validation:** node --test packages/shall-product/test/computeNetwork.test.js apps/local-runtime/test/v5-compute-token-expiry.test.js
- **Depends on:** none

### LEAD-C-03 — P1 · S-M (2-4 pd): Verify device request signatures on local runtime; align agent headers/payload

- **Scope files:** `apps/local-runtime/src/app.js:5631-5637` · `scripts/shall-device-agent.mjs:55-66` · `packages/shall-remote/src/index.js:33-77` · `apps/local-runtime/test/devices.test.js`
- **Action:** Use verifyDeviceRequest (or mount deviceAuth) for device heartbeat; change agent to send x-device-id + x-device-timestamp and sign method/path/timestamp/sha256(body). Keep legacy unconfigured mode explicit.
- **Acceptance:** missing/invalid/replay signature 401; valid signed heartbeat accepted; revoked device rejected; tests.
- **Validation:** node --test apps/local-runtime/test/devices.test.js packages/shall-device/test/device.test.js packages/shall-remote/test/remoteControl.test.js
- **Depends on:** LEAD-C-02 (token/trust posture alignment)

### LEAD-C-04 — P1 · S (1-2 pd): Make Settings Budget flag-safe for unified spending (no 409 dead-end)

- **Scope files:** `apps/local-runtime/src/v3-client.js:18183-18250,18564` · `apps/local-runtime/src/app.js:6876-6910`
- **Action:** Detect unified spending enabled and render /v7/spending status/budgets/reservations/receipts/unknown; else keep legacy. Add VM/UI test for both flag states.
- **Acceptance:** With SHALL_V7_UNIFIED_SPENDING=1 the Budget page loads unified data (no legacy 409); with flag OFF current UI unchanged.
- **Validation:** targeted v3-client UI tests + v7-p004 runtime tests; manual temp runtime if available.
- **Depends on:** owner decision before default-on

### LEAD-C-05 — P1 · M (4-7 pd): Make V7 routing one source of truth and wire failoverRouting

- **Scope files:** `apps/local-runtime/src/app.js:6267,9916-9935` · `packages/shall-router/src/roleRouting.js` · `packages/shall-router/src/failoverRouting.js` · `apps/local-runtime/src/v7RoutingTeamRuntime.js`
- **Action:** Behind a flag route prompt dispatch through the same providerRouting decision used by explain; persist actual decision on prompt_runs; then import/wire failoverRouting on provider failure with bounded attempts/cooldown and tests. Do not bypass local-only gates.
- **Acceptance:** Dispatch and explain agree; prompt_runs records chosen provider/model/source; provider failure→bounded fallback/wait tested; local-only classes never remote.
- **Validation:** packages/shall-router tests + providerRouting + runtime routing tests + new dispatch/failover tests
- **Depends on:** design decision on roleRouting vs providerRouting ownership

### LEAD-C-06 — P1 · M (2-4 pd): Add deployment-history ledger and record current Dev/Stable deploy

- **Scope files:** `apps/local-runtime/src/app.js` · `scripts/deploy-macos-dev.sh` · `packages/shall-store/migrations (new additive migration)`
- **Action:** Additive deployment_events table or append-only JSON evidence with owner GET route; record channel, commit, tree, artifact sha, L4 log sha, operator, timestamp, result, rollback target; write at deploy/update apply/rollback.
- **Acceptance:** Owner can list deployment history; a test writes and reads a record; Dev/Stable current deploy recorded; no secrets.
- **Validation:** new node:test; migration count test if migration added; update/release families remain green.
- **Depends on:** migration prefix allocation from lead

### LEAD-C-07 — P1 · S-M (2-4 pd): Add worktree hygiene/inventory tests and schedule; alert on worktree count/disk

- **Scope files:** `scripts/local/worktree-hygiene.mjs` · `scripts/local/worktree-inventory.mjs` · `scripts/local/operational-observation.mjs`
- **Action:** New temp-repo node:test (plan no-op; apply removes only eligible temp worker worktree; preserves branch; refuses dirty/unmerged/protected); add threshold read to observation loop / readiness self-check.
- **Acceptance:** Tests pass; hygiene plan output includes count/disk; worktree count 260 at audit is visible/alerted; no force/branch deletion.
- **Validation:** node --test new hygiene tests; run hygiene --plan (read-only).
- **Depends on:** none

### LEAD-C-08 — P2 · S (1-2 pd): Local CI report aggregation: persist pipeline JSON and compute p50/p95 + failure names

- **Scope files:** `scripts/local/pipeline.mjs` · `scripts/local/README.md`
- **Action:** Write per-run JSON (or --out) to a local reports dir; small aggregator computes per-command p50/p95 and parses node --test failures; label unknown correctly. No cache in this step.
- **Acceptance:** A run produces history + p50/p95 from actual durations (not invented); failure summary lists test names; tests added.
- **Validation:** v10-local-pipeline tests + new aggregation test.
- **Depends on:** none

### LEAD-C-09 — P2 · S (1 pd): Fix benchmark CLI data path and document/allow model selection

- **Scope files:** `scripts/run-benchmarks.mjs:13-22`
- **Action:** Open the active runtime dataDir (brand DATA_DIR or explicit --db) instead of process.cwd()/data; accept explicit model args and fail honestly if missing; add path resolution test.
- **Acceptance:** CLI writes to the active installed-profile DB in a temp fixture; docs updated; no hardcoded model default requiring missing rows.
- **Validation:** targeted node:test fixture for path/model args.
- **Depends on:** none

### LEAD-C-10 — P1 · M (3-5 pd): Add audited revert path for delivered Git integration candidates

- **Scope files:** `apps/local-runtime/src/lifecycleIntegration.js` · `packages/shall-product/src/integrationQueue.js` · `apps/local-runtime/test/v7-p001-integration.test.js`
- **Action:** Create a revert candidate through the same queue from a delivered SHA (never rewrite refs); owner action + audit row; test on temp repo.
- **Acceptance:** Delivered candidate can be reverted via queued candidate that passes checks; no base rollback/rewrite; refusal of reject integrated remains.
- **Validation:** v7-p001-integration tests + new revert test.
- **Depends on:** none

## 9. Cross-cutting findings

- Several capabilities ship real, tested cores while the installed product cannot exercise them: unified spending (default off + no UI), V7 routing decisions (planning only), compute leases (no executor), app-bundle updater (unwired), worktree hygiene (manual untested script). Gap analysis should count wired-to-installed-app separately from code present.
- Duplication is recurring: two routing systems, two device/compute registries, multiple budget ledgers, multiple worktree managers, multiple updater paths. Consolidating on one truth per capability is higher leverage than adding features.
- Default-off flags (SHALL_V7_UNIFIED_SPENDING, SHALL_RESOURCE_PROFILE_AWARE, SHALL_MODEL_RELEASE_ENABLED, SHALL_V7_BOUNDARY_FACADE, SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS) are not set by packaging; any capability claim must say which flag/route provides it.
- Evidence provenance: latest recorded L4 is at 6287effa (6184/6014/0/170, 707677 ms); installed Dev at 6287effa / Stable tree ece4f6b6; HEAD c6b88732 is 20/19 commits later. Earlier documents cite 1e87ea34/73515bc7. This report cites each by its commit; no HEAD L4 is claimed.
- All .github/workflows are workflow_dispatch only (manual final qualification). GitHub Actions, PRs, hosted CI/trains are intentionally manual-only under the local-first steer; gaps in that area are not all defects.
- No instrumented coverage percentages exist in the repo for these suites; this audit reports static test() counts and recorded evidence only.

## 10. Audit limits and provenance

- Read-only audit; no tests executed (no node_modules in the worktree and no install/network). Test counts are static declarations.
- No installed-app UI/GUI operation, no live model/provider call, no Docker L4 rerun, no GitHub API call, no Keychain/credentials/live data.
- Evidence dates/commits differ: reports cited at 1e87ea34, 6287effa, ece4f6b6 and 2026-12-24/25; each item states its source. They are not all HEAD-verified.
- The audit added only docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md and .json and committed them on its assigned branch; no product/test/existing-doc edits.

### Evidence commit note

| Evidence | Commit / date | Provenance |
|---|---|---|
| Latest recorded local L4 PASSED | `6287effa`, 2026-12-25 (CP-358) | 6184 tests / 6014 pass / 0 fail / 170 skip / 707677 ms |
| Earlier L4 skip-classification log | `1e87ea34`, 2026-12-25 | 6120 / 5950 / 0 / 170 / 454253.989 ms; 170/170 skips classified |
| Installed Dev (CP-358, read-only deployment status) | `6287effa` | 20 commits behind HEAD `c6b88732`; Vanthor Dev 0.1.0 (301) |
| Installed Stable (CP-358) | `ece4f6b6` | 19 commits behind HEAD; same tree `417a08d9…` as Dev |
| Worktree inventory evidence | 2026-12-24 | 669 registered; ~94.4 GiB linked-worktree disk; wall 136,423 ms |
| Worktree hygiene apply evidence | 2026-12-25 | 741→242; 500 removed / 0 failures; 76.22 GiB reclaimed; no branch delete/force/network |
| Audit measurement this run | 2026-12-25 | `git worktree list --porcelain` = 260 registered (read-only) |
| CI baseline queue latency (pre local-first) | 2026-12-21→23 | 582 runs/605 jobs; p50 7 s, p95 957.6 s; after-48h NOT MEASURED |
| Installed signing facts | 2026-12-25 STEER doc | ad-hoc signature (`flags=0x2(adhoc)`), TeamIdentifier not set; codesign verify valid; no Developer ID/notarization |

*Read-only audit; both files are additive and committed on the assigned cluster-C branch only.*

