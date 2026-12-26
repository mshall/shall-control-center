# w855 — Device B local-model quality ledger (Round 245)

> **Status:** **BUILT_ON_DEVICE_B · TESTED_ON_DEVICE_B · NODE_CHECK_OK_ON_DEVICE_B · PURITY_STATIC_OK_ON_DEVICE_B · SECRET_SCAN_CLEAN_ON_DEVICE_B · BUNDLE_LOCALLY_VERIFIED · NOT_INTEGRATED · AWAITING_LEAD_W856_GATE**
>
> Task: `DEVICE-B-LOCAL-MODEL-QUALITY-LEDGER` · tree `tree-5b69afa374319480` · worker `w855-device-b-quality-ledger`
> Local coordination branch: `swarm/device-b-local-model-quality-ledger` at local base `70d9f591`.
> Product code is **only on Device B**; this directory is the only local coordination change.

## Result (one paragraph)

New pure module `packages/shall-product/src/localModelQualityLedger.js` and its new test file
`packages/shall-product/test/localModelQualityLedger.test.js` were added on Device B in an
independent worktree at exact `70d9f591`. `evaluateLocalModelQuality({ now, model, observations,
policy })` turns caller-supplied measured quality observations into a deeply frozen, fail-closed
per-model / per-task-class ledger: exact model-id + digest identity isolation, task-class
isolation, per-task-class risk tiers (low / standard / high), strict-only evidence by default,
integer-safe pass-rate threshold checks, explicit `minSamples`/`minPassRate`/`maxAgeMs`/
`qualificationTtlMs`/`requireStrict` policy, `now`-based freshness + qualification TTL,
duplicate-id dedupe with conflict → disputed, conflicting harness provenance → disputed, and
separate qualified / unqualified / insufficient_data / stale / disputed buckets. The w818 strict
oracle (0/16, four classes × 4 runs, 0 passes) qualifies nothing. `qualifiedTaskClasses` is
suitable for explicit passing into the unchanged `localModelConcurrencyPolicy`
(`model.qualifiedTaskClasses`); nothing is auto-applied. **60/60 new tests pass on Device B**
(277/277 across the ledger + concurrency policy + broker + pool controller suites), node
`--check` clean, static purity clean, secret scan 0 findings.

## Candidate commit (Device B)

| Field | Value |
|---|---|
| Commit | `684b53b12d84bd81d3d66a9d62b3112400ffe52f` |
| Tree | `da4e4c646aab0aab82e1d34094ebb600ca32c860` |
| Parent / base | `70d9f5915d8833230736845c516f2c4a5ade18ea` |
| Base tree | `49b36781546322d132d7f235de779a0b681b9285` |
| Message | `feat(ai): evidence-based local-model quality ledger with strict thresholds and staleness` |
| Committed at | `2026-12-26T11:44:56+04:00` |
| Committer | `vanthor-intel-worker <vanthor-intel-worker@local>` |
| Branch | `swarm/device-b-local-model-quality-ledger` |
| Device B worktree | `/Users/shall/vanthor/work/device-b-local-model-quality-ledger` |
| Device B bare repo | `/Users/shall/vanthor/repos/vanthor.git` |
| Files changed | 2 new files, +1,878 lines, 0 deletions |
| Worktree status after | clean |

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `packages/shall-product/src/localModelQualityLedger.js` | 850 | 34620 | `580229a96d569427f1b37e0347f743aead3acbc422e623e28453022edd6f5c82` |
| `packages/shall-product/test/localModelQualityLedger.test.js` | 1028 | 46270 | `22f23f698b7bcf63fc43a08aa89a17770201c838641a89a82e9013b12c24026a` |

No sibling module was edited; zero existing files changed. No local product edits.

## API contract

Exports from `localModelQualityLedger.js`:

- `evaluateLocalModelQuality({ now, model, observations, policy })` — the pure ledger evaluator.
- `resolveLocalModelQualityPolicy(overrides)` — validates overrides against the conservative
  default; unknown keys / bad ranges throw `LocalModelQualityLedgerError` code `invalid_policy`.
- `LocalModelQualityLedgerError` — `.code` is `invalid_input`, `invalid_clock` or `invalid_policy`.
- `LOCAL_MODEL_QUALITY_LEDGER_VERSION` (1), `LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT`
  (`shall-local-model-quality-ledger`), `LOCAL_MODEL_QUALITY_LEDGER_REPORT_VERSION` (1),
  `LOCAL_MODEL_QUALITY_LEDGER_POLICY_VERSION` (1).
- `LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES` — same closed vocabulary as the concurrency policy:
  `repo_summary`, `docs_prep`, `review_prep`, `structured_extraction`, `codegen`, `tool_driving`.
- `LOCAL_MODEL_QUALITY_LEDGER_TIERS` — `low`, `standard`, `high`.
- `LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS` — `{ repo_summary: low, docs_prep: low,
  review_prep: standard, structured_extraction: standard, codegen: high, tool_driving: high }`.
- `LOCAL_MODEL_QUALITY_LEDGER_STATUSES` — `qualified`, `unqualified`, `insufficient_data`,
  `stale`, `disputed`.
- `LOCAL_MODEL_QUALITY_LEDGER_REASON_CODES` — explicit bucket reason vocabulary.
- `LOCAL_MODEL_QUALITY_LEDGER_POLICY` — conservative frozen default policy.
- `LOCAL_MODEL_QUALITY_LEDGER_COMPOSITION` — explicit-only composition description.
- `DEVICE_B_W818_STRICT_QUALITY_EVIDENCE` and
  `DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS` — frozen w818 fixture (4 observations, 0/16).

Input:

```
{
  now,                     // finite epoch-ms number, injected; required
  model: { id, digest? | version? },   // target identity; digest optional
  observations: [{
    id?, modelId, modelDigest?, taskClass, tier?, passed, total,
    strict, baseline?, harnessVersion?, recordedAt, source?, notes?
  }],
  policy: { policyVersion?, minSamples, minPassRate, maxAgeMs,
            qualificationTtlMs, requireStrict }
}
```

- `observations` omitted ⇒ `[]` (everything `insufficient_data`); a non-array throws
  `invalid_input`. Top-level bad input/policy throws; malformed observations are rejected into
  `excludedObservations` with explicit reasons and never contribute.
- `total` must be an integer in 1..1,000,000,000; `passed` a non-negative safe integer ≤ total.
- `strict` must be a boolean; `harnessVersion` and/or `baseline` must be non-empty strings
  (provenance is mandatory); `recordedAt` must be a finite epoch-ms number.
- `tier` (when present) is the evidence tier; when omitted it defaults to the task class's own
  risk tier. Evidence below the task-class risk tier is inadmissible (no auto-upgrade).
- `model.digest` is canonical; `model.version` is accepted as an alias. If both disagree the
  call throws `invalid_input`.

`policy` default (frozen, conservative): `minSamples: 16`, `minPassRate: 0.9`,
`maxAgeMs: 7 days`, `qualificationTtlMs: 24 hours`, `requireStrict: true`, `policyVersion: 1`.
`minPassRate` must be in `(0,1]`; thresholds are applied at integer parts-per-million
(`minPassRatePpm = Math.round(minPassRate * 1_000_000)`).

Output (deeply frozen, JSON-serialisable, input-order independent):

- `format`, `version`, `now`, `model: { id, digest }`
- `advisoryOnly: true`, `sideEffects: false`, `performsModelCalls: false`, `readsClock: false`,
  `mutatesInputs: false`
- `policy` — resolved policy
- `qualifiedTaskClasses` — qualified classes **for the selected model only**
- `qualifiedQualityTiers` — risk tiers of those qualified classes (`low` / `standard` / `high`)
- `classes` — six per-task-class buckets for the selected model:
  `taskClass`, `riskTier`, `status`, `qualified`, `reasonCodes`, `passed`, `total`, `passRate`,
  `passRatePpm`, `minPassRatePpm`, `meetsMinPassRate`, `minSamples`, `requiredSamplesMet`,
  `observationCount`, `staleObservationCount`, `nonStrictExcludedCount`,
  `tierIneligibleObservationCount`, `oldestRecordedAt`, `newestRecordedAt`,
  `oldestCountedRecordedAt`, `newestCountedRecordedAt`, `harnessVersions`, `baselines`,
  `countedObservationIds`, `conflictingDuplicateIds`
- `ledger` — every observed identity (modelId + digest) with its own six classes and
  `selected: true|false`; non-selected identities never merge into the selected one
- `byStatus` — `{ qualified, unqualified, insufficient_data, stale, disputed }` → class arrays
- `summary` — status counts plus aggregated `observationCount`, `passed`, `total`, `passRatePpm`,
  `passRate` over the selected model's classes
- `counts` — observationsProvided / observationsAccepted / observationsExcluded /
  duplicatesDeduped / duplicateIdConflicts / identities / excludedByReason
- `excludedObservations` — canonically sorted `{ reason, id, modelId, taskClass }` rows
- `composition` — `{ consumerModule: 'localModelConcurrencyPolicy.planLocalModelConcurrency',
  consumerField: 'model.qualifiedTaskClasses', appliesAutomatically: false,
  callerMustPassExplicitly: true, scope: ... }`

## Semantics (fail closed)

1. **Identity isolation.** Evidence counts only for the exact `(modelId, modelDigest)` identity.
   A missing digest only matches a missing digest. A changed model id or a different digest
   resets qualification (the other identity stays isolated in `ledger` with `selected: false`).
2. **Task-class isolation.** An observation qualifies only its own `taskClass`. docs_prep
   success never qualifies codegen, structured_extraction, tool_driving or anything else.
3. **Risk tiers.** `repo_summary`/`docs_prep` are low, `review_prep`/`structured_extraction`
   standard, `codegen`/`tool_driving` high. Observations below the class risk tier are
   inadmissible (`evidence_tier_below_task_class_risk`) — a low-tier codegen result cannot
   qualify high-risk codegen.
4. **Strict-only by default.** With `requireStrict: true` non-strict observations never qualify
   and never add samples (`strict_evidence_required` if no strict evidence). Setting
   `requireStrict: false` is an explicit caller opt-in that admits non-strict evidence.
5. **Integer thresholds.** `passRatePpm = floor(passed * 1_000_000 / total)` (BigInt division);
   the threshold test is `passed * 1_000_000 >= total * minPassRatePpm` with BigInt. Exact
   boundaries (3/4 at 0.75, 8/10 at 0.8) pass; 7/9 at 0.8 fails at 777,777 ppm.
6. **Aggregation.** `passed` / `total` are summed over admissible observations only;
   `observationCount`, `oldest/newest recordedAt`, `countedObservationIds` describe them.
   `total < minSamples` ⇒ `insufficient_data` (`insufficient_samples`), never qualified.
   Below `minPassRate` ⇒ `unqualified` (`pass_rate_below_threshold`).
7. **Freshness / TTL.** An observation with `now - recordedAt > maxAgeMs` or
   `recordedAt > now` is stale and excluded. A qualification expires when the newest counted
   observation is older than `qualificationTtlMs` (`stale` / `qualification_ttl_exceeded`).
   Boundaries are inclusive: age == maxAgeMs and age == qualificationTtlMs are fresh.
8. **Duplicates.** Same non-null observation `id` + identical content counts once
   (`duplicatesDeduped`, never double-counted). Same id with conflicting content rejects every
   copy and marks every affected bucket `disputed` (`conflicting_duplicate_observation_id`).
   Anonymous observations (no id) count individually.
9. **Harness provenance.** The provenance pair `(harnessVersion, baseline)` must be a single
   pair per bucket. More than one pair in admissible evidence ⇒ `disputed`
   (`conflicting_harness_versions`); evidence is never merged across harnesses. At least one of
   `harnessVersion` or `baseline` is required on every observation.
10. **Status precedence** per class: disputed integrity conflict → insufficient_data
    (no observations) → stale (all observations stale/future) → insufficient_data
    (no admissible strict / risk-tier evidence) → disputed (harness conflict) → stale
    (qualification TTL exceeded) → insufficient_data (below minSamples) → qualified /
    unqualified by the integer pass-rate threshold.
11. **Purity / immutability.** Zero imports (no fs, net, os, child_process, clock, randomness,
    timers, environment, model calls). `now` is explicit. Inputs are never mutated; the whole
    report is deeply frozen; observation order does not change the JSON.

### w818 fixture (0/16 strict)

`DEVICE_B_W818_STRICT_QUALITY_EVIDENCE` is read from
`reports/evidence/device-b-local-ai-r235/run-summary.json` (`generatedAt
2026-12-26T00:53:29.424Z`, `run.worker w818-device-b-local-ai`, `run.config.model qwen2.5:0.5b`,
`api.modelDigest 6467…2216fc`, `quality.*.strictPass 0`, `quality.*.runs 4`):
`strictPasses: 0`, `strictTotal: 16`, per-class runs 4 for repo_summary (T1),
structured_extraction (T2), review_prep (T3), codegen (T4). The fixture labels
`harnessVersion: 'w818-strict-oracle-v1'` and `baseline: 'device-b-local-ai-r235'` for the
ledger; the numeric measurements and timestamps are from run-summary.json. With explicit
`minSamples: 4` the four classes are `unqualified` (0/4 each, passRatePpm 0; summary 0/16,
passRate 0) and `qualifiedTaskClasses: []`; under the default 16-sample policy each is
`insufficient_data` (also never qualified).

## Tests on Device B

Command: `/usr/local/bin/node --test packages/shall-product/test/localModelQualityLedger.test.js`
(Node v24.15.0, Device B `/usr/local/bin/node`).

| Suite | tests | pass | fail | duration ms | wall ms |
|---|---:|---:|---:|---:|---:|
| `localModelQualityLedger.test.js` (new) | 60 | 60 | 0 | 147.591429 | 267 |
| ledger + concurrency policy + broker + pool controller | 277 | 277 | 0 | 191.083559 | 316 |

`node --check` exit 0 for both new files; purity test exit 0; `scripts/secret-scan.mjs` exit 0:
`secret scan passed: 3851 tracked text files, 0 findings (current tree only)`.

Coverage includes: format/boundaries/composition; frozen vocabularies + risk tiers; default
policy; policy validation; top-level invalid input; version alias; w818 fixture 0/16
unqualified (and default-minSamples insufficient); single 0/16 unqualified; exact pass-rate
boundary; below threshold; integer ppm boundary and floor; minSamples boundary/below; multiple
observation aggregation; one low observation; minPassRate 1.0; non-strict exclusion and explicit
opt-in; maxAgeMs boundary; TTL boundary/newest-counted rule; future-dated evidence; duplicate
identical ids; duplicate conflict (incl. beside valid evidence, and across task classes);
anonymous observations; cross-model contamination; model-id change resets; digest mismatch;
digest-less identity; ledger isolation; taskClass isolation; risk tiers; low-tier codegen
rejected; high-risk requires standard+; high-tier docs_prep doesn't upgrade codegen; conflicting
harness versions; same-harness aggregation; conflicting baselines; baseline-only provenance;
19 malformed-observation reasons; unknown task class; malformed + valid in same bucket; missing
/ empty observations; no mutation + deep freeze; observation reorder determinism; repeated-call
determinism; excluded sort determinism; explicit concurrency-planner integration (allowed
docs_prep vs deferred codegen; `model_qualification_unknown` without passing the array);
evaluation alone does not change planner behaviour; static purity guard.

Full test names are in `test-stdout.txt`; all-suite output in `all-suites-stdout.txt`.

## Transfer and return bundle

- SSH alias `vanthor-intel-worker`, `BatchMode=yes`, `StrictHostKeyChecking=yes`,
  `ClearAllForwardings=yes`, `ForwardX11=no`; no sudo, no router/Kiorly, no downloads or
  installs, no origin fetch, no push; writes only under `~/vanthor/`; `~/vanthor/ai` untouched.
- Local coordination worktree:
  `/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-855-device-b-quality-ledger`
  branch `swarm/device-b-local-model-quality-ledger` at HEAD
  `70d9f5915d8833230736845c516f2c4a5ade18ea` (tree
  `49b36781546322d132d7f235de779a0b681b9285`), clean before any evidence.
- Incoming incremental bundle (local staging `/tmp/w855/w855-437ac705-local.bundle`, **not**
  committed): 4,940,481 bytes, SHA-256
  `2881af9167107a1aeda3b8182c3bae241b8692255764aa05aac07c744b780b1f`, range
  `437ac70538c09d1d4de0fd290a07c91e93305117..70d9f591…`, 11 commits, requires `437ac705…`.
  **Prereq choice:** `437ac705…` was the closest ancestor of local HEAD present on Device B
  (present as refs/vanthor-ci object / detached worktree). All 11 commits in the range were
  confirmed missing on B before fetch; `aab75abd` and the newer Device B sibling tips were
  older/other.
- scp (one attempt) → `/Users/shall/vanthor/repos/w855-437ac705-local.bundle`; remote SHA-256
  matched; `git bundle verify` okay on B. Then
  `git -C ~/vanthor/repos/vanthor.git fetch ~/vanthor/repos/w855-437ac705-local.bundle
  refs/heads/swarm/device-b-local-model-quality-ledger:refs/heads/swarm/device-b-local-model-quality-ledger`
  (new branch, no force, no origin fetch) and
  `git worktree add ~/vanthor/work/device-b-local-model-quality-ledger
  swarm/device-b-local-model-quality-ledger` created a new independent worktree at exact
  `70d9f591`. Existing 14 worktrees left untouched; one new worktree added.
- Return bundle: `device-b-local-model-quality-ledger.bundle` in this directory (from Device B
  `/Users/shall/vanthor/repos/w855-device-b-local-model-quality-ledger.bundle`):
  **18,946 bytes**, SHA-256
  `21461537e7f2560f6f1f8456583d9a9ac884023dd6f9a9a4419f89cf9fbe6727`, head
  `684b53b12d84bd81d3d66a9d62b3112400ffe52f refs/heads/swarm/device-b-local-model-quality-ledger`,
  requires `70d9f591…`. Verified on B and locally (`git bundle verify` okay).
- Local verification of returned bundle: fetched base `70d9f591` and the candidate into a
  temporary local bare repo, confirmed candidate tree `da4e4c64…`, parent `70d9f591…`,
  name-status only the two new files, diffstat +1,878, committed file SHA-256 matches, sibling
  files unchanged. Local git 2.54 abbreviates `index` lines differently (8 vs 9 digits); with
  `core.abbrev=9` the diff SHA-256 matches `diff.patch`
  (`73ad29909978eec10ff5920cd7545acfe5e4793b6c27d3e134fd55ee87b85536`). See `local-verify.txt`.
- No local product files were changed. This evidence directory is the only local change.

## Evidence index (this directory)

| File | What it is |
|---|---|
| `README.md` | this report |
| `evidence.json` | machine-readable evidence summary |
| `manifest.json` | sha256 inventory of every file here except itself |
| `device-b-local-model-quality-ledger.bundle` | returned bundle (commit 684b53b1…) |
| `diff.patch` | committed diff (2 new files, 1,878 insertions) |
| `test-stdout.txt`, `test-stderr.txt`, `test-exit.txt`, `test-wall-ms.txt` | new suite results on B |
| `all-suites-stdout.txt`, `all-suites-stderr.txt`, `all-suites-exit.txt`, `all-suites-wall-ms.txt` | four relevant suites on B |
| `node-check.txt` | `node --check` for source and test (both exit 0) |
| `purity-check.txt`, `purity-check-stderr.txt`, `purity-check-exit.txt` | purity test run output |
| `purity-static.json` | static scan JSON (imports, forbidden patterns, boundaries) |
| `secret-scan.txt`, `secret-scan-stderr.txt`, `secret-scan-exit.txt` | repo secret scan |
| `commit.txt`, `commit-show.txt` | commit facts and show summary |
| `remote-state-before.txt`, `remote-state-after.txt` | Device B before/after refs + worktrees |
| `local-state-before.txt` | local worktree/branch/HEAD verification |
| `base-transfer.txt`, `transfer-install.txt` | local→B bundle, fetch, worktree creation narrative |
| `incoming-bundle-sha256.txt`, `incoming-bundle-verify.txt`, `incoming-bundle-heads.txt` | incoming bundle hashes / heads / verify |
| `return-bundle-sha256.txt`, `return-bundle-heads.txt`, `return-bundle-verify.txt`, `return-bundle-bytes.txt` | return bundle hashes / heads / verify |
| `local-verify.txt` | local returned-bundle verification transcript |
| `wall-timing.txt` | raw timing lines |

## Limitations and non-claims

- **Not integrated** — no merge, rebase, push, PR, gh, origin fetch, or integration branch
  change; Lead/w856 gate decides. All product code lives only on Device B commit `684b53b1…`.
- Advisory only; `sideEffects: false`, `advisoryOnly: true`, `performsModelCalls: false`,
  `readsClock: false`, `mutatesInputs: false`. The module never calls a model, reads ambient
  state, writes files, or calls the concurrency planner. The caller must explicitly pass
  `report.qualifiedTaskClasses` (as `model.qualifiedTaskClasses`) to
  `localModelConcurrencyPolicy.planLocalModelConcurrency`.
- Evidence is caller-supplied and not independently verified here. The w818 fixture is a static
  recorded measurement, not a live measurement, and grants no qualification (0/16 strict).
- No speedup, throughput, latency, cost, improvement or expected-quality claim is derived.
- `minPassRate` thresholds are quantised to integer ppm (round); a caller needing finer
  precision should express it via `passed`/`total` values. `total` per observation is capped
  at 1e9; thresholds use BigInt for the pass-rate comparison.
- A digest-less target only accepts digest-less evidence by construction (fail closed).
  Conflicting harness/baseline provenance is `disputed`, not separated or averaged. A class
  with conflicting duplicate ids is `disputed`. Unknown task classes, malformed records and
  observations without harness provenance are excluded rather than guessed.
- `qualifiedQualityTiers` is derived from qualified classes' risk tiers for convenience;
  passing it to the planner is optional and caller-owned.
- No `package.json` `sideEffects` field was added: new files only, and no existing file was
  modified. The module declares `sideEffects: false` in its report and header boundary.

## Next gate

Lead / w856: inspect the diff and the returned bundle; integrate only if accepted. The next
consumer should keep all sibling modules unchanged and explicitly feed
`evaluateLocalModelQuality(...).qualifiedTaskClasses` into the existing planner's
`model.qualifiedTaskClasses` gate (and decide for itself whether to use
`qualifiedQualityTiers`).
