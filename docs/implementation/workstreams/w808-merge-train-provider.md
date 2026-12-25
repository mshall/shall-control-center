# W808 — real server-owned merge-train provider runtime (default provider wiring)

**Status:** BUILT · FIXTURE_TESTED — real temp git + real `node --test` CI on the composed
disposable worktree + real lifecycle runtime/queue (temp SQLite) + real w781 Local CI gate
evidence from the measured run + real composed-candidate owner review route + loopback test
IdP. **`createApp` now builds the default provider from a trusted server-side CI suite config**
(no test provider injected in the W808 app tests).
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/merge-train-production-provider` ·
**Base HEAD:** `3b1a9711` · **Worker:** `w808-merge-train-provider` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network,
synthetic temp git/loopback IdP/tests only, no full L4, no pins/R01 edits.

**Files changed:** `apps/local-runtime/src/mergeTrainProviderRuntime.js` (NEW provider module),
`apps/local-runtime/src/mergeTrainProviderRoutes.js` (NEW app.js extraction: provider setup
+ shared 16 KiB merge-train body reader + the new W808 review route registrar),
`apps/local-runtime/src/lifecycleIntegration.js`, `apps/local-runtime/src/app.js`;
app.js is **exactly 16459 physical lines** after the bounded extraction follow-up (same as
the 3b1a9711 base count: strict v7-p002 `<16500` gate and all exact-16459-line pins pass;
was 16519 with the first W808 commit);
new tests `apps/local-runtime/test/w808-merge-train-provider.test.js` (6) and
`apps/local-runtime/test/w808-merge-train-provider-app.test.js` (3); this document.
No other source file was edited; there is **no migration, no pins/R01 edit, no adapter/gate/
lifecycleRuntime edit**.

**Extraction follow-up:** `createMergeTrainProviderSetup(...)`, the shared
`readMergeTrainBody(c)` reader and `registerMergeTrainReviewRoute(app, { integration, actorFor,
errorFor })` live in `mergeTrainProviderRoutes.js`. app.js calls the setup at the original
composition point and the review registrar between the original W805 run and status route
literals (those two stay in app.js to preserve the exact 795-direct/850-effective route-table
pin). Behaviour, route order, 16 KiB body limits, central auth, actor source and error mapping
are unchanged. `v7-p002-queue-goals-extraction`, `v7-routing-team-extraction` and the W808 +
W805 suites pass after the extraction.

---

## 1. What became operational

W805 wired `POST /api/v1/v7/local-ci/merge-train/run` but `createApp` defaulted
`v7MergeTrainProvider = null` → 409 `merge_train/provider_unconfigured`. W808 adds the real
server-owned provider and builds it as the `createApp` default when the owner supplies
trusted server-side CI suite configuration:

| `createApp` input | Meaning |
|---|---|
| `v7MergeTrainCiConfig` (object) | trusted normalised CI suite config (tests / embedding applications) |
| `v7MergeTrainCiConfigPath` (string) | path to the trusted JSON config file |
| env `SHALL_V7_MERGE_TRAIN_CI_CONFIG` | path to the trusted JSON config file |

Resolution order: explicit `v7MergeTrainProvider` option (W805 test seam) wins; otherwise
config option → path option → env path. With a valid config, `createApp` calls
`createMergeTrainProviderRuntime({ getIntegrationDoc, lifecycle, evidenceStore, ciConfig, now })`.
Without any config the default provider stays `null` and the W805 fail-closed
`merge_train/provider_unconfigured` (`missingProducers: ['admission','ciRunner','gateInputFor']`)
is preserved. An invalid config creates **no** provider, does not crash `createApp`, and exposes
only the `v7MergeTrainCiConfigError` code (`merge_train/ci_config_unreadable` for file read /
JSON errors, `merge_train/ci_config_invalid` for schema/allowlist errors) on
the returned runtime object — never config content.
`createApp(...)` also returns `v7MergeTrainProvider` (the effective provider, `null` when
unconfigured), `v7MergeTrainCiConfig` (normalised digest config or `null`) and
`v7MergeTrainCiConfigError`.

**No configuration file ships with this change** — there is no implicit policy/CI config.
The actual config path is whatever the deployment sets: createApp option (tests) or the file
named by `v7MergeTrainCiConfigPath` / `SHALL_V7_MERGE_TRAIN_CI_CONFIG`.

### 1.1 Trusted CI suite config (strict allowlist)

```jsonc
{
  "schema": "shall.v7.mergeTrainCi.config.v1",
  "suiteId": "owner-merge-train-suite",          // short id
  "deviceId": "local-merge-train-device",          // short id (evidence deviceId)
  "timeoutMs": 120000,                             // default per-command timeout, 100..600000
  "maxOutputBytes": 65536,                          // 1024..1048576, bounded capture per command
  "commands": [
    { "id": "unit", "category": "test",
      "argv": ["node", "--test", "a.test.mjs", "b.test.mjs"] },
    { "id": "secret-scan", "category": "security",
      "argv": ["node", "checks/secret-scan.mjs"] },
    { "id": "arch-smoke", "category": "architecture",
      "argv": ["node", "checks/arch-smoke.mjs"], "timeoutMs": 20000 }
  ]
}
```

Validation (`normalizeMergeTrainCiConfig`) rejects, with `merge_train/ci_config_invalid`:
unknown top-level/command fields, wrong schema, duplicate command id / check, empty command
list, bad category, `sh`/`bash`/any other executable, `node -e` / `--eval` / `--require` /
`--print` / any Node flag outside `--test`, `--test-reporter=spec|tap`,
`--test-concurrency=1`, absolute / `..` / `.` / empty path segments, URL/non-path chars,
shell metacharacters (`;`, spaces, `$`, quotes …), control chars, argv length >64 / entry
>500 chars. `argv[0]` must be literal `node` or the exact `process.execPath`; spawning always
uses `process.execPath` with `shell:false`. File reads use a 256 KiB cap.

### 1.2 CI runner — `createMergeTrainCiRunner({ ciConfig, now })`

* cwd = the composed disposable worktree path from `ctx.workspacePath` (never the owner's
  target checkout); before running it re-verifies `git rev-parse HEAD` === `ctx.commitSha` and
  `HEAD^{tree}` === `ctx.treeHash` — a mismatched worktree is fail (`composed_worktree_does_not_match_commit_and_tree`).
* Each configured argv positional path must exist, resolve inside the canonical workspace and
  not escape through a symlink.
* Fresh sanitised env built from scratch: `PATH`, per-run temp `HOME`/`TMPDIR`, `LANG/LC_ALL`,
  `TZ=UTC`, `NO_COLOR`, `NODE_ENV=test`, git no-prompt/no-system flags. **No** inherited
  `SHALL_*`, proxy, token, `NODE_OPTIONS`, `NODE_PATH`, `NODE_TEST_CONTEXT` or credential env.
* Per-command hard timeout (`SIGKILL`), captured stdout/stderr bounded by `maxOutputBytes`
  (exceeding it kills the command and fails closed with `output_limit_exceeded`), no shell, no
  interpolation.
* Result (normalised by the existing `normalizeLocalMergeTrainCiResult`): `status pass|fail`,
  `suiteId`, `configDigest`, `architecture`, `os`, `runtimeVersions:{node}`, measured
  `startedAt`/`endedAt`/`durationMs`, `commands[]` with `{id,category,argv,expectedExitCode,
  startedAt,endedAt,durationMs,exitCode,signal,timedOut,outputLimitExceeded,stdoutBytes,
  stderrBytes,stdoutSha256,stderrSha256,outputDigest,pass,status,detail}`, `checks[]`
  (`{id,category,status,mandatory:true}`), `logDigest` (`sha256:` over the command manifest),
  `artifactHashes: {'merge-train-ci-log': logDigest}`.
* No network client module exists in the provider module; only local Node + git probes. The
  module has no `execSync|execFile` and only explicit `shell:false` spawns.

### 1.3 Composed-candidate owner review — `POST /api/v1/v7/local-ci/merge-train/review`

W805 tests had to fabricate a `reviews[]` entry for the composed commit from source-candidate
review data. W808 does **not** do that. It adds a genuine owner-only action bound to the exact
queue state being composed:

Strict 16 KiB JSON body (same reader as the run route): **exactly**
`{ repository, targetBranch, writerId, token, confirm:true, expectedQueueDigest, ttlMs? }`.
Unknown field → 400 `merge_train/invalid_body_field` (content-free, no echo). No reviewer,
command, policy, evidence or authorization field exists.

`reviewMergeTrain` (lifecycleIntegration) reuses the run route's verified owner actor
(`v7LcActor` → session principal), realpath + git-root repository validation, target-branch
normalisation, current writer-lease authority assertion (wrong/expired token → 409, details
stripped, token never echoed), and requires:

| Precondition | Failure |
|---|---|
| `confirm:true` | 400 `merge_train/confirmation_required` |
| `expectedQueueDigest` === current `integrationQueueDigest(doc.queue)` | 409 `merge_train/queue_changed_review_required` + current digest |
| owner Local CI policy exists | 409 `merge_train/policy_missing` |
| live target tip === `queue.baseSha` | 409 `merge_train/queue_base_stale` |
| at least one `queued` candidate | 409 `merge_train/no_queued_candidates` |
| every queued candidate has a lifecycle binding whose run is `ready_for_integration`, not stopped, with current `reviewState.lastResult.verdict === 'pass'` and `needsRereview !== true` | 409 `merge_train/composed_review_*` |
| candidate commit/tree really present in target repo | 409 `merge_train/composed_review_candidate_missing` |

Persisted additive doc field `doc.mergeTrainReviewAuthorizations[]` (bounded 25, live ones
kept; audit entry `merge_train_composed_review_approved`) records:

```jsonc
{ "schema": "shall.v7Lifecycle.mergeTrain.composedReview.v1",
  "authorizationId": "mtrev_<hex>", "actorUserId": "<verified owner id>", "role": "owner",
  "repository": "<canonical local path>", "targetBranch": "main",
  "baseSha": "<live target tip>", "queueDigest": "sha256:…",
  "policyId": "…", "policyVersion": 1, "policyDigest": "sha256:…",
  "approvedAt": "<iso>", "expiresAt": "<iso>",
  "candidateIds": ["<queued ids in queue.candidateOrder>"],
  "entries": [{ "candidateId": "…", "candidateSha": "…", "treeHash": "…", "candidateBaseSha": "…" }],
  "source": "owner-explicit-composed-candidate-review" }
```

This is the actual composed-candidate review path: an explicit, audited, authenticated owner
decision on the exact queued source commits/base/policy/queue digest. The default TTL is 30
minutes (max 24 h). Changing the policy (digest is bound) or the queue state invalidates it;
a new review is required. During a train the provider materialises the exact-composed-commit
gate requirement from this authorization (see §1.5) — it never copies a source-candidate
lifecycle review as if it covered the composed commit.

`GET .../merge-train/status` is extended additively with `providerInfo` (default provider:
`{schema,kind:'local-ci-composed-runner',configured:true,suiteId,configDigest,architecture,os,
commandCount,timeoutMs,maxOutputBytes,composedReviewRequired:true}`; injected W805 providers
return `null`) and `composedReview:{required:'owner-explicit-exact-queue-state',latest:{...}}`.

### 1.4 Admission — `admission(ctx)` (real persisted state only)

For a queued candidate (adapter passes the real lifecycle `run`, `binding`, `runId`):

| fact | source (server-side, persisted) |
|---|---|
| binding sanity | `binding.candidateId === candidate.id`, `run.integration.candidateId === candidate.id`, binding repo/target match |
| `branch` | `lifecycle/<candidateId>` (unique planner branch claim) |
| `treeHash` | real `git rev-parse <queue candidateSha>^{tree}` in the target repo; missing → null (admission_missing) |
| `reviewed` | `run.reviewState.lastResult.verdict === 'pass'` AND `needsRereview !== true` AND `run.review.identity` present — this is the lifecycle review of the SOURCE candidate artifacts, not a composed-commit claim |
| `eligible` | `run.status === 'ready_for_integration'` AND not stopped AND live non-revoked lifecycle authorization |
| `gateDecision` | `{decision:'pass', code:'owner_composed_candidate_review', authorizationId, queueDigest}` **only** when a live `findMergeTrainReviewAuthorization` matches current queue digest + queue base + current policy digest + candidate source commit/tree |

No review authorization → `gateDecision:null` (planner defers `gate_not_passed`). In addition
an optional trusted `provider.preflight(...)` hook makes the run fail with an explicit 409
**before the adapter does any CI/git work**: 409 `merge_train/composed_review_required`
(`details.missingProducers:['composed_candidate_owner_review']`, `requiredAction` route),
computed only when queued candidates exist (so a post-success replay with no queued
candidates still succeeds idempotently). `preflight` is optional: injected W805 providers
without it keep the old behaviour. It also checks the live target tip, so a target that moved
after review fails closed at preflight (not after running CI).

### 1.5 `gateInputFor(ctx)` — real w781 evidence from the measured run

The provider refuses (engine maps to gate-input-invalid isolation, no ref movement) unless:
`ctx.ciResult.status === 'pass'`, its `suiteId`/`configDigest` equal the trusted config,
architecture/os equal this host, commands/checks are complete with exitCode expected, not
timed out, output not exceeded, timestamps valid (`endedAt >= startedAt`) and `logDigest`
matches the artifact manifest. It then builds **one** `createLocalCIEvidence` record from the
actual measured facts:

* `evidenceId` = `merge-train-ci:<trainId>:<attempt>:<ciAttempt>:<hostArch>`; `commitSha` /
  `treeHash` / `baseSha` = exact composed ctx; `candidateId = mergeTrainId = ctx.trainId`;
  `branch = ctx.branch` (target branch); `repoId = ctx.repoId`; `suiteId = config.suiteId`;
  `deviceId = config.deviceId`; `os = process.platform`; `architecture` = host arch
  (`arm64` or `x86_64`; unsupported host fails the runner).
* `startedAt`/`endedAt` = the CI runner's measured server-clock timestamps; `checks[]` from the
  measured command results (ids/categories from the trusted config); `logDigest` =
  ciResult.logDigest; `artifactHashes = {'merge-train-ci-log': logDigest}`.
* `runtimeVersions:{node: process.version}`, `toolchainVersions:{}`,
  `lockfileHashes:{'git:tree': ctx.treeHash}`,
  `configHashes:{'merge-train:ci-config': configDigest, 'merge-train:policy': localCISha256(policy)}`;
  `policyId`/`policyVersion` from the owner Local CI store's current policy.
* `candidate` adds the same hashes/versions + `taskId=ctx.trainId` + `authorId=review.actorUserId`.
* `requirements`:
  * `reviews:[{id:'owner-composed-review:<authorizationId>:<commitSha>', reviewerId:review.actorUserId,
    role:review.role, state:'approved', commitSha:ctx.commitSha, at:review.approvedAt,
    source:'owner-composed-candidate-review', authorizationId}]` — only for a live review
    authorization covering the current queue digest, base, policy and the actual applied entry
    list in order and identity (`ctx.entries[].candidateId/sourceCommitSha/sourceTreeHash`);
    otherwise throws `merge_train/composed_review_missing` (no fallback).
  * `ownership:{ownerId:review.actorUserId, taskId:ctx.trainId, branch:ctx.branch, status:'active'}`.
  * `authorization:{authorizationId:'owner-composed-merge:<reviewId>:<trainId>:<commit prefix>',
    actorId:review.actorUserId, role:review.role, commitSha:ctx.commitSha, baseSha:ctx.baseSha,
    policyId, policyVersion, issuedAt:review.approvedAt, expiresAt:review.expiresAt}`.
  * `blockingFindings` = open findings of the source lifecycle runs for `ctx.entries` (if any).

The evidence set is passed in memory to the w781 gate via the existing
`runLocalMergeTrain` → `integrateLocalCICandidate` gate call; it is
not ingested into the durable w787 evidence store (no pre-compose store path; unchanged).
The gate remains governed always (`mergeTrainGate:'w781-governed-always'`).

**Policy note (single-owner local instance):** the reviewer/authorization actor is the
authenticated owner session. The w781 defaults `review.prohibitSelfApproval:true` and
`mergeAuthorization.prohibitSelfAuthorization:true` stay the defaults; a single-owner policy
must explicitly set `review.prohibitSelfApproval:false` and
`mergeAuthorization.prohibitSelfAuthorization:false` for the owner's explicit composed review
to satisfy the gate (exactly as the W805 app test already had to set the latter). With the
defaults the gate rejects (`reviews/self_approval`, `authorization/self_authorization`) —
fail-closed, no fabricated independent reviewer. `requiredArchitectures` must include only
architectures the local host really ran (evidence is never fabricated for another arch);
`requiredRuntimeVersions.node` must equal `process.version`.

### 1.6 Failure behaviour added (all before ref movement)

| Condition | Code |
|---|---|
| trusted CI config absent | default provider `null` → 409 `merge_train/provider_unconfigured` (W805 unchanged) |
| config file unreadable / invalid JSON / schema violation / non-node argv / eval flag / traversal/absolute/URL path / shell metachar / unknown field | no provider; `mergeTrainCiConfigError` = `merge_train/ci_config_invalid` (file: `…_unreadable`); no crash of createApp |
| policy absent | 409 `merge_train/policy_missing` `{missingProducers:['owner_policy']}` (also for the review route) |
| composed-candidate review absent / policy-or-queue-or-base changed | 409 `merge_train/composed_review_required` `{missingProducers:['composed_candidate_owner_review']}` |
| review body missing `confirm:true` / bad/absent digest / unknown field / wrong token | 400 `merge_train/confirmation_required` / `merge_train/expected_queue_digest_required` / 400 `merge_train/invalid_body_field` / 409 writer_unauthorized (details stripped) |
| CI command failed (e.g. a real `node --test` assertion failure) | route 200, candidate isolated `ci_failed`, queue `conflict` `combined_check_failed`, target unchanged for it, no delivery |
| CI timeout / output limit / missing configured path / wrong worktree HEAD/tree | runner result `fail` → candidate isolated (`ci_failed`), no ref movement |
| CI result malformed / not bound to config | `gateInputFor` throws → `gate_input_invalid` isolation, no ref movement |
| no review at gate time / changed entries | `gateInputFor` throws → `gate_input_invalid`, no ref movement |
| w781 gate reject (policy pins, missing checks, self-approval default …) | 200 isolated `gate_rejected`, queue conflict, target unchanged, no delivery |
| governed IMM-02 lifecycle delivery evidence gate | still 409 `merge_train/lifecycle_evidence_gate_precheck_unavailable` before any CI/ref work (see §3) |

### 1.7 Existing W805 contract untouched

`mergeTrainProvider` contract fields `admission`, `ciRunner`, `gateInputFor`, `policy`, plus
config passthrough are unchanged. W808 only adds optional `preflight(ctx)` / `describe()` on
the provider. The W805 tests that inject a provider through `createApp({ v7MergeTrainProvider })`
still take precedence over the default provider (all 11 pass unchanged). No request body field
was added to the run route; the only new route has the strict allowlist above and sits under
the same central `/api/v1/v7/local-ci/` owner-only auth branch (anon 401, non-owner 403,
CSRF/origin fences).

---

## 2. Tests (real temp git, real `node --test`, real lifecycle/queue, loopback IdP; no network)

### New — `apps/local-runtime/test/w808-merge-train-provider.test.js` (6)

1. CI config strict allowlist: valid config normalises + stable `configDigest`; rejects
   `sh`, `bash`, `node -e`, `--eval=1`, `--require`, `..`, absolute, URL, shell metachar,
   command `shell:true`, unknown top-level field, bad category, duplicate id, empty commands,
   wrong schema.
2. Config file: reads valid file (digest matches), invalid JSON / injected argv rejected.
3. Real runner on a real temp git repo: actual `node --test` for candidate content and an
   env-probe test prove sanitised env + composed-workspace cwd; measured command fields,
   stdout digests, `logDigest`, `artifactHashes`, runtime versions, timestamps; wrong
   `treeHash` → fail; missing configured path → fail.
4. Real failing `node --test` → deterministic fail; hung command → `timedOut:true` with
   `timeout`; output beyond `maxOutputBytes` → `outputLimitExceeded:true`, bounded, fail.
5. Static local-only check: no `node:http/https/net/dns/tls`, `fetch(`, `WebSocket`,
   `XMLHttpRequest`; no `execSync`/`execFile`; explicit `shell:false`; only `process.execPath`.
6. Pure composed-review coverage guard `findMergeTrainReviewAuthorization`: exact repository,
   target branch, base, queue digest, policy digest, candidate sha/tree, ordered entry list
   (subset/prefix allowed, reorder / source sha mismatch / unknown candidate rejected) and TTL.

### New — `apps/local-runtime/test/w808-merge-train-provider-app.test.js` (3)

1. **Full end-to-end through `createApp` with the default provider** (no
   `v7MergeTrainProvider` option): loopback IdP owner sign-in; status `configured:true`,
   `missingProducers:[]`, `providerInfo` + configDigest; owner-only 401/403; anon 401;
   enqueue two lifecycle runs; policy missing 409 (run + review); owner PUT policy; missing
   review 409 `merge_train/composed_review_required` no ref movement; review body injection
   rejected no echo; missing confirm; stale queue digest; wrong token details stripped;
   valid owner review 200 (actor = owner id, schema, queueDigest, base = live tip, entries =
   real candidate sha/tree); policy version change invalidates review (409) and restoring
   policy revalidates; **run 200 → two candidates merged, real composed CI ran once
   (`ciRuns:1`), `gateBindingDigest`, target advanced to composed commits with A/B content,
   clean tree, only one worktree, both lifecycle runs delivered at their composed integrated
   SHA, queue integrated**; replay 200 `idempotent:true`, `ciRuns:0`, same digest/ref;
   status shows `lastRun`, `providerInfo`, `composedReview.latest`, integrated queue; non-owner
   still 403.
2. **Real composed `node --test` failure**: candidate B's composed test asserts the wrong
   b.txt content (its lifecycle worker receipt still says pass — the real CI is what catches
   it). Run → `mergedCandidates:[A]`, `isolatedCandidates:[B]`, B `isolationReason:'ci_failed'`
   `stage:'ci'`, `train.ciRuns >= 2`; A delivered, B stays `ready_for_integration` with
   `delivery:null`; queue B `conflict`; target contains A's content but baseline b.txt.
3. **No config / invalid config / file config**: without config returned provider is `null`,
   status `configured:false`, missingProducers `['admission','ciRunner','gateInputFor']`,
   `providerInfo:null`; config with `['sh','-c','id']` creates no provider and sets
   `v7MergeTrainCiConfigError = merge_train/ci_config_invalid`; trusted config file via
   `v7MergeTrainCiConfigPath` creates the provider with configured status.

### Commands / results (worktree root, 2026-12-26)

```bash
node --test \
  apps/local-runtime/test/w808-merge-train-provider.test.js \
  apps/local-runtime/test/w808-merge-train-provider-app.test.js \
  apps/local-runtime/test/w805-merge-train-runtime.test.js \
  apps/local-runtime/test/w805-merge-train-routes-app.test.js \
  apps/local-runtime/test/integration-queue-merge-train-adapter.test.js \
  apps/local-runtime/test/w787-local-ci-merge-gate-wiring.test.js \
  apps/local-runtime/test/w787-local-ci-evidence-store.test.js \
  packages/shall-product/test/localMergeTrain.test.js \
  apps/local-runtime/test/local-merge-train-real-git.test.js \
  packages/shall-product/test/localCIEvidenceGate.test.js \
  apps/local-runtime/test/local-ci-merge-gate-real-git.test.js \
  packages/shall-product/test/integrationQueue.test.js \
  packages/shall-product/test/integrationQueueMergeGate.test.js
# 140 tests / 140 pass / 0 fail
#   (new 9 + w805 11 + adapter 17 + w787 17 + merge-train/gate 41 + gate/queue suites)
```

```bash
node --test \
  apps/local-runtime/test/w787-local-ci-routes-app.test.js \
  apps/local-runtime/test/w787-compute-heartbeat-http.test.js \
  apps/local-runtime/test/v7-p001-lifecycle.test.js \
  apps/local-runtime/test/imm02-lifecycle-evidence-gate-enforcement.test.js \
  apps/local-runtime/test/v7-p108-lifecycle-evidence-gate.test.js \
  apps/local-runtime/test/app.test.js
# 43 tests / 43 pass / 0 fail
```

Also: `node --check` on the three changed modules; `node scripts/secret-scan.mjs` → 0 findings;
`git diff --check` clean. No full L4 run was performed. Pins/R01 were not edited (app.js byte
count changed, so pin/R01-manifest tests are expected to need the integrator's usual refresh —
not done here by instruction).

---

## 3. What is still fail-closed / honest limits

1. **IMM-02 governed lifecycle delivery evidence precheck is still unavailable for composed
   commits.** `runLocalMergeTrain` still fails closed with 409
   `merge_train/lifecycle_evidence_gate_precheck_unavailable`
   (`missingProducers:['lifecycle_delivery_evidence_precheck_for_composed_commit']`) when
   `lifecycle.evidenceGatePolicy !== 'compat'` — unchanged code from W805. The W808 app tests
   therefore set `SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat` (orthogonal to the w781 Local
   CI gate, which stays governed/default). **With the default `governed` IMM-02 setting the
   route still refuses before any CI even with policy + review + CI config.**
   Why not done here: the lifecycle evidence gate is evaluated against a prospective *delivered*
   lifecycle doc; for a train it needs (a) the prospective per-run doc where
   `integration.candidateSha/baseSha` are the composed values, (b) delivery checks named
   `criterion:<runId>:<taskId>:<criterionId>` (the train CI produces trusted suite checks, not
   these per-run criterion names), (c) persisted IMM-02 gate options (bindingFacts
   dependencies/dataset + mandatory negative controls per criterion) which have **no app
   producer route** in this repo, and (d) the post-train pure queue state. A genuine precheck
   needs changes in `lifecycleRuntime`/evidence mapping/producer routes outside this wave's
   file scope, so it remains fail-closed. Do not treat the `compat` app test as governed
   delivery.
2. **Default provider requires trusted CI config.** No config → still `null` →
   `merge_train/provider_unconfigured`. This is deliberate: no implicit suite/commands.
3. **Review is plan/queue-state authorisation, not a line-by-line code review UI.** The owner
   explicitly approves the exact queued source commits/base/policy/queue digest via the route
   (the response lists the entries that were reviewed). There is no UI; the reviewer identity
   is the authenticated owner session. Default w781 policy `prohibitSelfApproval:true`
   rejects that as self-approval; a single-owner local deployment must explicitly allow
   `review.prohibitSelfApproval:false` (and `mergeAuthorization.prohibitSelfAuthorization:false`)
   in its owner policy. Independent reviewer identity production is not built.
4. **Architecture coverage is host-only.** Evidence is produced only for the real host arch
   (`arm64` / `x86_64`); the owner policy `requiredArchitectures` must name only that arch or
   the gate rejects (`evidence/architecture_missing`). Nothing is fabricated for other arch.
5. **Freshness vs long CI.** Evidence timestamps are the real measured server-clock
   start/end; the train passes the run's `now` (captured at run start) to the gate. The w781
   default `maxFutureSkewMs` is 60 s, so a CI run whose measured end exceeds run start + the
   owner's skew allowance is rejected `evidence/future_dated`. Owner policy can set the skew
   appropriately; tests use a tick clock and set `maxFutureSkewMs: 1h`.
6. **Evidence is in memory only for the gate** (not POSTed to the durable w787 evidence
   store; same limitation as W805 — no pre-compose ingest path). Reviews/authorizations are in
   the additive integration doc `mergeTrainReviewAuthorizations[]` (bounded 25) + audit; no
   migration.
7. **CI sandbox is config/argv/env allowlist + cwd containment, not an OS network sandbox.**
   The runner has no network code and executes only Node with workspace-relative paths;
   a configured test script is arbitrary local Node code the owner registered (as any CI
   test is) — it could attempt network at the OS level. Only owner-trusted config can
   register it; no request can supply commands. `no network` here means the provider itself
   makes no network call and the runner passes no proxy/credential/network-tool env.
8. **No full L4, no push/PR/fetch/gh, no UI, no scheduler, no pins/R01 refresh, no migration,
   no new durable gate-evidence producer store.** Crash window and other W805 limits (§3 of
   w805 doc) are unchanged.
9. **`mergeTrainStatus.composedReview.latest` is the last recorded authorization, not a
   liveness check** — check `expiresAt`/`queueDigest`/policy digest before reusing.

---

## 4. Operational matrix (what can execute end-to-end today)

| Configuration | Result |
|---|---|
| no CI config | 409 `merge_train/provider_unconfigured` (default provider `null`) |
| CI config + no owner policy | 409 `merge_train/policy_missing` before CI |
| CI config + policy + no composed owner review | 409 `merge_train/composed_review_required` before CI |
| CI config + policy + valid owner review + `SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat` + owner policy allows single-owner self review/auth + host arch/runtimes match | **real composed `node --test` CI → real w781 gate evidence → ref merge → lifecycle delivered** (W808 app test) |
| same but IMM-02 evidence gate governed (default) | 409 `merge_train/lifecycle_evidence_gate_precheck_unavailable` before CI — still fail-closed |
| CI config + policy + review + compat but required checks/arch/runtimes not satisfied | 200 isolated `gate_rejected` (finding codes), no ref movement, no delivery |

The production **wiring gap is closed for the provider** (default provider is created from real
server-side config); the route is operational end-to-end for the w781-governed train under the
explicit compat IMM-02 setting, but **not yet operational under default governed IMM-02
delivery**. This is reported honestly rather than setting a default compat flag.
