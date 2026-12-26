# W869 — Runtime storage-admission enforcement for local AI model installs

**Status:** BUILT + TESTED LOCALLY (unmerged) · **Task:** P0 `STORAGE-ADMISSION-RUNTIME-ENFORCEMENT` ·
**Tree:** `tree-5b69afa374319480` · **Worker:** `w869-storage-enforcement` ·
**Branch:** `swarm/storage-admission-runtime-enforcement` · **Base HEAD:** `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` (verified) ·
**As of:** 2026-12-26 14:56 GST (10:56 UTC) · Node v24.15.0 · darwin arm64.
**Mode:** local-only — no push/PR/fetch/origin/gh, no Kiorly, zero spend/credentials/external network;
synthetic tests/temp dirs only; no full L4; no pins/R01 edits; enforcement never deletes, moves, evicts or cleans up.

## 1. Answer first

Storage admission is now **mandatory and default-on** for the two runtime routes that can write
local model storage. It uses the same authoritative policy file, the same real `fs.statfsSync`
snapshot, the same measured inventory (explicit trusted seam or fresh bounded scanner) and the
same `evaluateAdmission()` core as the read-only storage admission API. A refused install returns
a fixed `409`/`503` `{ error, code, details }`, **spawns nothing, creates no job, writes no storage**,
and records one bounded owner-visible refusal audit row.

| Route | Before W869 | After W869 (real Device A, 2026-12-26 10:56 UTC) |
|---|---|---|
| `POST /api/v1/settings/models/install` `{name:"qwen2.5:0.5b"}` | `202` `{jobId, name, status:"running", command:"ollama pull qwen2.5:0.5b"}`, `ollama pull` spawned regardless of storage | **`409` `storage_admission/blocked`, reasons `["category-cap"]`**; estimate `550,502,400` B (catalog disk requirement); measured `local-ai-models` `37,431,065,875` B > cap `32,212,254,720` B (over by `5,218,811,155` B); no `jobId`, spawns **0**, model rows **0** |
| `POST /api/v1/models/install` `{identifier:"w353/model-fixture"}` | `202` `{jobId, command:"ollama pull hf.co/w353/model-fixture"}`, spawned regardless of storage | **`409` `storage_admission/blocked`, reasons `["category-cap"]`**; no size known → documented policy-headroom reserve `16,106,127,360` B (`cap - reserved`); no `jobId`, spawns **0** |
| Either route with a healthy injected fixture (measured usage within cap, 500 GiB free of 1 TiB) | `202` and one spawn | unchanged `202` body shape and one spawn (existing contracts preserved; see new tests) |

Real-check evidence: `reports/evidence/w869-storage-runtime-enforcement/real-default-readonly-check-a.json`
(produced by `real-default-check.mjs` in the same directory; run from the worktree root).
It runs real `createApp()` with **zero `storageAdmission*` options**; only the two spawn seams are
fake guards, and they recorded **0 calls**. No download was started, no job was created, no model
file was written; the only writes were two refusal audit rows in a temp SQLite DB.

## 2. What changed

| File | Change |
|---|---|
| `apps/local-runtime/src/storageRuntimeAdmission.js` (new, 629 lines) | Pure estimate resolver; `createStorageRuntimeAdmission()` gate; fixed refusal body builder; bounded refusal-audit payload builder; process-local install admission coordinator. Imports the existing `storageBudget.js` core, `storageInventoryScanner.js` and the shipped default policy path / snapshot reader from `storageAdmissionApi.js`. |
| `apps/local-runtime/src/app.js` (26+/26−, **still exactly 14,737 lines**, 916,402 B, sha256 `d064b2e7934cc95faafa6fbdd45d9de604144d3bb5a2afcc6a7cf25539be75b5`) | Same-line additive wiring: imports, one trusted `legacyModelInstallerSpawn` createApp seam, gate/coordinator/audit helper on the existing `installJobs` line, and the two existing install routes gated before any job allocation or spawn. Route line numbers are unchanged (9642 and 9700). No other route changed. |
| `apps/local-runtime/test/w869-storage-runtime-enforcement.test.js` (new, 11 tests) | New coverage: estimate policy, allowed/blocked decisions, category-cap/pressure/min-free-floor, unmeasured/scanner/config/snapshot fail-closed, real bounded scanner over a synthetic temp root, both real routes blocked with zero spawn/job/file change, allowed 202 recovery, validation precedence, in-flight concurrency accounting, boundary-gate precedence, auth precedence through the real loopback test IdP. |
| `apps/local-runtime/test/v65-models-marketplace.test.js` | Added trusted deterministic `storageAdmissionSnapshot` + `storageAdmissionInventory` fixture (shipped policy stays authoritative) to `bootModels()` and the auth harness; no assertion changed. |
| `apps/local-runtime/test/v65-models-live-e2e.test.js` | Same fixture injected into the opt-in live E2E `createApp` call (test remains skipped unless opt-in env is set). |
| `apps/local-runtime/test/v7-boundary-curated-knowledge.test.js` | Same fixture in its harness `createApp`; no assertion changed. |
| `apps/local-runtime/test/v7-boundary-sink-remaining.test.js` | Same fixture in its harness `createApp`; no assertion changed. |
| `apps/local-runtime/test/v7-boundary-independent-validation.test.js` | Same fixture in `withSinkValidationHarness`; no assertion changed. |
| `reports/evidence/w869-storage-runtime-enforcement/` | Real-check script + JSON, final test outputs, pin-sweep output, this README summary (see §7). |
| this document | Implementation + semantics + evidence + residual. |

No change to `modelMarketplace.js`, `storageAdmissionApi.js`, `storageInventoryScanner.js`,
`storageBudget.js`, the shipped policy, UI/client code, pins, R01 or any other owner's files.

## 3. Request estimates (honest, never presented as exact)

| Install source | Estimate passed to `evaluateAdmission()` | `request.estimateBasis` | Notes |
|---|---|---|---|
| Curated marketplace model (server-side `MODEL_MARKETPLACE_CATALOG` entry) | `entry.requirements.diskBytes` = rounded catalog download size + 128 MiB partial blobs/manifest headroom; defensively never below `sizeEstimateBytes` | `catalog-approximate-disk-requirement` | `estimateApproximate:true`, `catalogSizeEstimateBytes` reported. Not registry metadata; may drift when Ollama updates a tag. 525 MiB for `qwen2.5:0.5b`, 1,114 MiB for `qwen2.5:1.5b`, 4,238 MiB for `mistral:7b`. |
| Legacy HuggingFace identifier (no model size is known to the runtime) | `max(0, category.capBytes − category.reservedBytes)` — the policy's entire unreserved category headroom | `policy-unreserved-headroom-reserve` | `unknownSizeFallback:true`, `estimateApproximate:true`. For shipped `local-ai-models`: 30 GiB − 15 GiB = **15 GiB**. Requiring `used + (cap − reserved) ≤ cap` means the unknown-size pull is admitted only while measured usage is at or below the category's reserved baseline (and pressure/floor still allow). It is a headroom requirement, **not an upper bound** on the download. |

Request data never supplies or influences an estimate, policy, device, path, root or inventory.
`inFlightAdmittedBytes` is server-computed from `installJobs` that are still `running` in this
process; `evaluatedBytes = min(MAX_SAFE_INTEGER, estimateBytes + inFlightAdmittedBytes)`.

## 4. Decisions, status codes and response contract

| Outcome | HTTP | `code` | `details.reasons` |
|---|---:|---|---|
| `evaluateAdmission().allowed === true` | (install proceeds) | — | `[]` |
| Policy denial (measured usage) | `409` | `storage_admission/blocked` | `category-cap`, `pressure-warn`/`pressure-critical`/`pressure-emergency`, `min-free-floor` (as returned by the core; e.g. an already over-cap category with even a zero-byte request still yields `category-cap`) |
| Usage not measured: no inventory and scan disabled, missing root, truncated scan, scanner error, explicit record with `measured:false`, inventory reader throws | `503` | `storage_admission/usage_unmeasured` | starts with `category-usage-unmeasured`, then the core's fail-closed `invalid-category-usage`; `usage.measured:false`, `usage.categoryUsedBytes:null`, `inventory.source` is `none` / `scanner` / `scanner-failed` / `supplied` |
| Policy missing/invalid, unknown device, policy lacks `local-ai-models`, no server-side catalog estimate for a marketplace request, policy reader throws | `503` | `storage_admission/config_unavailable` | `config-unavailable` (or `estimate-unavailable`) |
| Snapshot read/validation failed | `503` | `storage_admission/snapshot_unavailable` | `snapshot-unavailable` |
| Unexpected evaluation failure | `503` | `storage_admission/internal_error` | `evaluation-failed` (defensive path) |

Refusal body is fixed: `{ "error": "<human message>", "code": "storage_admission/…", "details": { … } }`.
`details` is the decision object (`schema:"shall.storageRuntimeAdmission.v1"`, `enforced:true`,
`allowed:false`, `decision:"blocked"`, `status`, `code`, `message`, `route`, `source`, `model`
bounded to 200 chars, `category:"local-ai-models"`, `checkedAt`, `reasons`, `request`, `usage`,
`limits`, `snapshot`, `inventory`, `evaluation`). Every decision (allowed or blocked) carries
`reservation:false`, `applied:false`, `sideEffects:false`, `deletionPerformed:false`,
`cleanupOffered:false` and `readOnlyCheck:true`: it is a preflight gate, not a reservation.
Messages and details never echo raw exception text, file paths, roots, policy notes or secrets.

Representative blocked response (exact excerpt from the real Device A check):

```json
{
  "error": "Model install blocked by storage admission (category-cap). Nothing was downloaded or started.",
  "code": "storage_admission/blocked",
  "details": {
    "schema": "shall.storageRuntimeAdmission.v1",
    "allowed": false, "decision": "blocked", "status": 409, "enforced": true,
    "reservation": false, "applied": false, "sideEffects": false, "deletionPerformed": false,
    "route": "POST /api/v1/settings/models/install", "source": "marketplace", "model": "qwen2.5:0.5b",
    "category": "local-ai-models", "reasons": ["category-cap"],
    "request": { "estimateBytes": 550502400, "estimateBasis": "catalog-approximate-disk-requirement",
                 "estimateApproximate": true, "unknownSizeFallback": false,
                 "inFlightAdmittedBytes": 0, "evaluatedBytes": 550502400 },
    "usage": { "measured": true, "categoryUsedBytes": 37431065875, "remainingToCapBytes": 0,
               "overCapBytes": 5218811155, "reservedBytes": 16106127360 },
    "limits": { "capBytes": 32212254720, "reservedBytes": 16106127360, "minFreeBytes": 85899345920,
                "admissionBlockAtOrAbove": "warn" },
    "snapshot": { "pressure": "ok", "freeBytes": 158278782976, "totalBytes": 994610155520 },
    "inventory": { "source": "scanner", "measured": true, "name": "storageInventoryScanner",
                   "version": 1, "durationMs": 186, "truncated": true, "categoriesMeasured": 3 },
    "evaluation": { "allowed": false, "reasons": ["category-cap"], "requestedBytes": 550502400,
                    "projectedCategoryBytes": 37981568275, "pressure": "ok" }
  }
}
```

## 5. Exact runtime call paths

Shared setup in `createApp()` (line 9523, same-line additive):

```
modelInstallStorageAdmission = createStorageRuntimeAdmission({ policy: storageAdmissionPolicy,
  policyPath: storageAdmissionPolicyPath, snapshot: storageAdmissionSnapshot, inventory:
  storageAdmissionInventory, deviceId: storageAdmissionDeviceId, scan: storageAdmissionScan,
  volumePath: storageAdmissionVolumePath ?? runtimeDataDir, now: v7NowFn })
modelInstallAdmission = createModelInstallAdmissionCoordinator({ installJobs, preflightModelInstall })
```

These are the **same trusted server-owned `storageAdmission*` seams** the read-only route uses;
production defaults are the shipped policy file, real `fs.statfsSync(runtimeDataDir)` and the
bounded read-only scanner (fresh per preflight — the API route's 15 s TTL cache is not reused by
enforcement, so a stale cached undercount cannot admit a download). No opt-out env flag exists.
The new `createApp({ legacyModelInstallerSpawn })` is a trusted test/embedding seam for the legacy
route only; when absent the legacy route calls the module `spawn(OLLAMA_BIN, ['pull', …])` exactly
as before (the existing static source-contract assertion still passes).

**Legacy HuggingFace — `POST /api/v1/models/install` (`app.js:9642`)**

1. JSON body → `identifier` → existing `publisher/repo` 400 validation.
2. Existing running-job duplicate 409 (unchanged).
3. Existing `v7SinkGate` boundary/egress gate when the facade is on (unchanged; denial still
   returns `v7SinkBlocked`, no storage work, no storage refusal audit row).
4. `modelInstallAdmission.admitAndStart({route, source:'huggingface', model:'hf.co/<id>'}, start)`:
   inside one serialized slot → `preflightModelInstall()` → **if blocked, return `{blocked}` and
   `start` never runs**; if allowed → duplicate re-check → allocate the `inst_*` job →
   `spawn(OLLAMA_BIN, ['pull', 'hf.co/<identifier>'], …)` through `legacyModelInstallerSpawn` or
   the module spawn → existing stdout/stderr progress & close handlers → `{job, response}`.
5. Coordinator records the job's estimate only when `job.status === 'running'`.
6. Route: blocked → `recordModelInstallAdmissionRefusal(c, decision)` then
   `c.json(buildModelInstallRefusalBody(decision), decision.status)`;
   otherwise existing `409 install already running…` or `202 {jobId, command}`. Response shape
   for successful installs is unchanged.

**Curated marketplace — `POST /api/v1/settings/models/install` (`app.js:9700`)**

1. JSON body; existing `v7SinkGate` boundary/egress gate when the facade is on (unchanged).
2. Resolve the requested name against the server-side `MODEL_MARKETPLACE_CATALOG`. If not
   allowlisted, call `modelMarketplace.installModel()` exactly as before: it throws the existing
   `400 models/not-allowlisted` before creating any job or spawning, so storage admission is not
   consulted and blocked storage never masks that validation contract.
3. For an allowlisted entry: `modelInstallAdmission.admitAndStart({route, source:'marketplace',
   model: catalogEntry.name, catalogEntry}, () => ({job: modelMarketplace.installModel(requestedRaw)}))`
   → preflight with the catalog estimate/in-flight accounting → **blocked: `installModel` is never
   called**; allowed: existing `installModel` allowlist/duplicate checks, job allocation and
   `spawnImpl(ollamaBin, ['pull', name], …)` → existing progress/close handlers.
4. Route: blocked → refusal audit + fixed body/status; otherwise existing
   `202 {jobId, name, status, command}` / `400 models/install-failed` / `409 models/install-running`
   contracts unchanged.

**Not gated (verified they do not write model storage):** `GET /api/v1/settings/models`,
`POST /api/v1/settings/models/sync`, `POST /api/v1/models/sync-local` only read Ollama's installed
list and upsert SQLite `models` rows; `GET /api/v1/models/install/:jobId` only polls in-memory
jobs; `/api/v1/runtime/ollama/load|unload`, `/api/v1/runtime/ollama/remove`, model discovery,
chat/inference and `GET /api/v1/v7/storage/admission` are unchanged. The only `ollama pull` spawn
sites in `apps/local-runtime/src` are the two routes above.

**Refusal audit:** blocked attempts insert one `audit_events` row (`action =
'storage_admission.model_install_blocked'`, id `sadmit_…`, `user_id` = verified session principal
or bootstrap owner, `project_id` null) with `buildModelInstallRefusalAuditPayload(decision)`:
schema, code, bounded route/source/model labels, category, ≤8 reason codes, estimate/evaluated/
in-flight byte counts, usage measured flag/bytes, cap/minFree/pressure and checkedAt. No paths,
raw errors, prompts or request bodies; length bounded (< 2 KB in tests). It is best-effort: a
failed audit insert can never convert a refusal into an allow. Allowed admissions write no audit
row and add no field to the job/poll/settings payloads.

## 6. Concurrency, race and residual (honest)

- **No reservation promise.** Preflight evaluates projected growth against a measured
  point-in-time snapshot/inventory. It does not reserve bytes in the filesystem, does not write a
  lock file and reports `reservation:false` everywhere.
- **Preflight → download-completion race remains.** A real `ollama pull` runs asynchronously in
  the background and can consume more than the estimate (catalog sizes are rounded and can drift;
  the legacy fallback is a headroom reserve, not a size). There is no post-completion re-scan,
  automatic rollback, cancellation or eviction; the job still completes as `done` from the
  existing handler. Concurrent writers outside this process (manual CLI, another app instance,
  OS caches) are not seen between measurements.
- **In-process concurrency is reduced, not eliminated across processes.** `admitAndStart`
  serializes preflight + job allocation/spawn through a promise chain, and the next preflight
  adds estimates of in-flight `running` jobs for `local-ai-models`. Estimates stop counting as
  soon as the job leaves `running` (done/failed); the map is process-local, advisory, and lost on
  restart. Two separate app processes/workers do not share it; Test 9 demonstrates the in-process
  case (29,506 MiB used + 525 MiB in-flight + 1,114 MiB request > 30 GiB cap blocked; allowed after
  the first job closes).
- **Measurement freshness.** Enforcement scans fresh on every preflight (bounded 200 ms default
  cooperative budget; ~186–201 ms observed on this host). Snapshot is read before the scan and
  the download starts later; disk free/used can move in between. A category whose scan does not
  complete within bounds is unmeasured and fails closed with 503 `usage_unmeasured` rather than
  using a partial undercount. Logical regular-file sizes only (no hardlink/overlap de-dup, no
  content reads, symlinks skipped).
- **Boundary/egress order.** Storage preflight runs after the existing sink/egress gate. For a
  boundary-allowed but storage-blocked request, an egress approval may already have been consumed
  and a boundary allow audit row written before the 409/503 refusal. No job or spawn happens; the
  owner can re-approve once storage headroom exists. Deny rules and auth always return before
  storage (tested).
- **Callers outside the runtime routes.** Manual `ollama pull`, other CLIs/apps, container
  tooling, or a future direct call to `createModelMarketplace().installModel()` that bypasses
  `app.js` are not gated. The marketplace's `installModel` is only called from the gated route
  today; embedding it elsewhere must run `createStorageRuntimeAdmission().preflightModelInstall`.
  Device B/remote policy is not probed (no network); this wave enforces only the local runtime's
  `local-ai-models` category on the default local device.
- **Truncated/unmeasured categories other than `local-ai-models`** do not block an install when
  `local-ai-models` itself was measured; only the model category's usage enters
  `evaluateAdmission`. Device-wide pressure/free-space rules still use the real snapshot.
- **Audit rows** are unbounded over time like existing `audit_events` (one bounded row per blocked
  attempt; no new cleanup). Allowed installs are not audited here (the existing boundary sink may
  audit its own decision).
- **No pins/R01 edits.** `app.js` stayed at its exact 14,737-line budget so line-count pin tests
  pass, but its bytes/sha changed, so byte/digest pin tests that pin the old `app.js` sha still
  fail until the pin owner refreshes them (list in §8). Help/source-identity pins compare the same
  `app.js` sha and fail for the same reason. No pin, R01, ledger or evidence-pin file was edited.

## 7. Verification (local, this worktree, Node v24.15.0)

| Run | Result |
|---|---|
| `node --test apps/local-runtime/test/w869-storage-runtime-enforcement.test.js` (new, 11) | **11 / 11 pass**, 0 fail, 0 skipped (`new-w869-tests.txt`) |
| marketplace + all three boundary suites (13 + 15 + 22 = 50) | **50 / 50 pass** (`focused-marketplace-boundary-tests.txt`) — includes the unchanged static source contract for the legacy `hf.co` `spawn(OLLAMA_BIN, …)` call, W353-D1 curated boundary, W353 sink families, S6 egress chain |
| storage batch: `w845-storage-admission-api`, `w847-storage-admission-ui`, `w853-storage-inventory-api`, `w853-storage-inventory-scanner`, `w860-budget-token-audit-fixes`, `w861-scanner-storage-audit-fixes`, `w864-audit-postfix-recheck` | **64 / 64 pass** (`focused-storage-tests.txt`) |
| model/settings batch: `w857-new-surfaces-adversarial-audit`, `v5-model-evolution-api`, `v6-model-routing`, `v62-settings-registry`, `v63-installer`, `v64-model-release`, `v65-rtl-settings-ui`, `v65-settings-registry`, `v65-settings-ux`, `v65-sidebar-model`, `v65-sidebar-ui`, `v7-model-runtime-boundary` | **117 / 117 pass** (`focused-model-settings-tests.txt`) |
| `v65-models-live-e2e.test.js` (opt-in Chromium) | **skipped** by its opt-in gate (`opt-in-live-e2e-skip.txt`); fixture seams added but live E2E not run in this wave |
| representative `app.js` line-budget pin tests (`v7-offline-outbox-http-disk(-validation)`, `v7-schedule-run-now-approval`, `v10-c4-recovery-diagnostics`, `v7-p010-release-provenance-route`) | **40 / 40 pass**, including exact-line assertions (14,737) |
| all 40 test files mentioning `14737`/`14738` (pin sweep) | **354 pass / 8 fail** — every failure is an `apps/local-runtime/src/app.js` **byte/sha256** pin expecting the pre-W869 sha `f2b73cd7…` (unrelated Help identity pins compare the same app.js sha). No line-count, route-count or behaviour assertion failed. Full output `app-line-pin-sweep.txt`; pins intentionally not edited. |
| `git diff --check` | clean (exit 0) |
| `node scripts/secret-scan.mjs` | passed: 0 findings (run on final tree after staging; see §9) |
| Real default read-only check on Device A | both routes `409 storage_admission/blocked` `["category-cap"]`; spawns **0**, model rows **0**, refusal audit rows **2**; `/api/v1/v7/storage/admission` HTTP 200 `readOnly:true`, `pressure:"ok"`, measured `local-ai-models` `37,431,065,875` B vs cap `32,212,254,720` B (`overCapBytes 5,218,811,155`), scanner `durationMs:200`, `truncated:true`, `truncatedCategories:["ci","caches","app-backups"]`, `categoriesMeasured:3`; dry-run preview `?category=local-ai-models&bytes=550502400` → `allowed:false, reasons:["category-cap"]`. Evidence: `real-default-readonly-check-a.json`. |

Before/after test evidence: before fixture injection (i.e. against the real host with the new
default gate), the three marketplace tests that previously assumed a host-independent install
failed with the same real `409 category-cap` body shown in §1 — proving default enforcement is
on and uses the real scanner. With the trusted deterministic snapshot/inventory fixture (shipped
policy unchanged) all 13 pass again; all blocked/allowed behaviours are pinned by the new tests.

## 8. Needed pin refresh (not done here — no pins/R01 edits)

All 8 failures in `app-line-pin-sweep.txt` are byte/digest pins on `apps/local-runtime/src/app.js`
comparing the old sha `f2b73cd7…` with the new sha `d064b2e7…`:
`v10-help-pwr-v145-independent` (2), `v10-r05-additional-fault-evidence`,
`v10-r05-evidence-chain-validation`, `v10-r05-watchdog-quota-validation`,
`v7-p010-release-runtime-build-observation-validation`,
`v7-p108-project-graph-route-wired-validation` (W554/W543 base digest, 3 assertions).
Line-budget assertions still pass (app.js 14,737 lines, 916,402 B). Pin/R01 owner to refresh.

## 9. Files, commit, residual summary

- Source: `apps/local-runtime/src/storageRuntimeAdmission.js` (new), `apps/local-runtime/src/app.js`.
- Tests: `apps/local-runtime/test/w869-storage-runtime-enforcement.test.js` (new) + the five
  existing test files listed in §2 (fixture injection only).
- Docs/evidence: this file; `reports/evidence/w869-storage-runtime-enforcement/` (`real-default-check.mjs`,
  `real-default-readonly-check-a.json`, `new-w869-tests.txt`, `focused-marketplace-boundary-tests.txt`,
  `focused-storage-tests.txt`, `focused-model-settings-tests.txt`, `opt-in-live-e2e-skip.txt`,
  `app-line-pin-sweep.txt`, `secret-scan.txt`, `diff-check.txt`, `README.md`).
- **Default-on:** yes for both install routes; no env/flag opt-out; server-owned seams only for
  deterministic tests/embedding.
- **Commit:** `4e0a6de66c2aecefbac43c3320c1394a64a5e376` — `feat(storage): enforce runtime storage admission for model installs (w869)`,
  local branch `swarm/storage-admission-runtime-enforcement` only (no push/PR/fetch). The branch tip
  after this commit adds only this SHA note to the doc/evidence README; parent report carries both SHAs.

**Residual in one line:** preflight is real, mandatory, read-only and fail-closed, but it is not a
reservation and cannot stop a download that grows beyond its estimate, cannot re-scan after
completion, does not lock across processes, and does not cover manual CLI or non-runtime callers.
