# W889 — P0 Wave A G2: persisted trusted local-AI qualification evidence + observation pipeline behind the W876 G1 gate

> **Status:** BUILT + FIXTURE_TESTED (temp data dirs/files + in-memory SQLite + in-process Ollama-shaped fetch stub + synthetic trusted telemetry only; **no live model call, no network, no Kiorly, no credentials, no spend**). Committed local only, **not merged**, no full L4. · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w889-g2-quality-evidence` · **Branch:** `swarm/g2-quality-evidence-pipeline` · **Worktree:** `.worktrees/worker-889-g2-quality-evidence`
> **Verified base HEAD:** `69e0c7fa427f26a31294ba7f4ae58cd2f6a43bfe` (includes W876 G1, W873/W870/W887) · **As of:** 2026-12-26 18:26 GST (14:26 UTC) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w889-g2-quality-evidence/README.md`](../../../reports/evidence/w889-g2-quality-evidence/README.md) · [`summary.json`](../../../reports/evidence/w889-g2-quality-evidence/summary.json) · [`raw/`](../../../reports/evidence/w889-g2-quality-evidence/raw/)
> **Scope:** LOCAL-ONLY. No push/PR/fetch/origin/`gh`; no Kiorly contact/data/process inspection; zero spend/credentials/external network; no real model calls; temp DB/files; no full L4; no pins/R01/allowlist edits; `packages/shall-product/src/localModelQualityLedger.js`, `localAIRuntimeAdmission.js`, `goalPromptWorker.js`, w890 scripts/evidence, v3-client/style untouched.
> **Labels:** **BUILT + FIXTURE_TESTED**; not claimed: live/operational qualification, real repeated gpt-oss:20b sampling (w890 owns that), real Kiorly/CI telemetry, full L4, pins/R01 refresh.

## 1. Answer first

**G2 is now a real server-owned observation → ledger → trusted evidence → gate pipeline, and it remains fail-closed by default.**

| Layer | State at this tip | Evidence |
|---|---|---|
| Observation store | **Wired (new module):** `<dataDir>/local-ai/qualification-ledger.v1.json` holds strict model metadata + strict measured observations. Bounded 1 MiB / 2048 observations / 64 models; atomic `0600` writes (same-dir temp + `fchmod` + `fsync` + `rename` + dir fsync), lock file, no symlink following, real-dir confinement, owner-only. Identical repeats idempotent; conflicting ids/metadata rejected. | `W889-G2 thresholds`, `cumulative ledger`, `canonical tampering` tests |
| Evaluation | **Wired through the existing pure W855 ledger** (`evaluateLocalModelQuality`) with its unchanged default policy: `minSamples 16`, `minPassRate 0.90`, `maxAgeMs 7d`, `qualificationTtlMs 24h`, `requireStrict true`. No threshold/class/tier logic reimplemented. 15 samples = `insufficient_data`; 16 at 15/16 = qualified exact class only; 14/16 = unqualified; >7d = stale; >24h = stale TTL; low-tier codegen = inadmissible. | `W889-G2 thresholds`, `freshness`, `digest mismatch and different risk tier` |
| Evidence envelope | **Built only from a qualified ledger evaluation** with W876's canonical validator (`normalizeLocalAIQualityEvidence`) + canonical rules: schema `shall.localAIQualityEvidence.v1`, `trusted:true`, `issuer:"owner-local-qualification"`, fresh `recordedAt`, exact model id/digest/`weightsBytes`/`contextTokensPerSlot`/`measuredParallelism` (when supplied), `qualifiedTaskClasses`, and `qualifiedQualityTiers` exactly the ledger risk tiers of those classes. No hand-inflation to a higher tier. | `W889-G2 thresholds`, `digest mismatch and different risk tier` |
| Canonical load at app init | **Wired in `app.js`.** With no explicit `localAIQualityEvidence` app option, `createApp` loads `<effectiveDataDir>/local-ai/quality-evidence.v1.json` (or the server-owned `VANTHOR_LOCAL_AI_QUALITY_EVIDENCE` absolute path). Explicit app option keeps W876 object/path semantics for fixtures/operators. Absent/invalid/untrusted/stale => no model qualified => blocked `model_qualification_unknown`. Loaded once; no HTTP mutation/reload route. | `W889-G2 E2E` (allowed + 7 fail-closed cases), W876 A1/A8 |
| Runtime freshness | **Wired:** canonical entries carry `expiresAt` from the ledger (`newest counted recordedAt + qualificationTtlMs`, conservative min across qualified classes). `qualitySource({now, model})` returns `null` once the injected clock passes `expiresAt`, so a long-running process also fails closed on expiry. Explicit W876 fixtures have no `expiresAt` and keep existing semantics. | `W889-G2 freshness` (admission allowed at T0, blocked at T0+24h+) |
| Owner-only read-only status | **Wired:** `GET /api/v1/v7/local-ai/quality` (GET only; central app auth + handler owner recheck; `cache-control: no-store`; no query/request-selected path/clock/threshold; never mutates). Read-only projection also exposed as `runtime.v7LocalAIQualificationStatus` getter; `runtime.v7LocalAIQuality` keeps W876 fields and gains additive `source/path/status/present/issuer/recordedAt/ledgerUsed`. | `W889-G2 E2E` status assertions + `owner-only status handler` |
| Server-side CLI | **Wired:** `scripts/local/build-local-ai-quality-evidence.mjs`; **dry-run default** (writes nothing, not even dataDir), `--write` explicit; accepts normalized bundle, observation array, or w870 r249 raw run JSON; writes ledger observations; writes evidence **only if** ledger evaluation qualifies. Reports `insufficient_data` / `unqualified` / `stale` honestly. | `W889-G2 CLI dry-run/write`, `w870 r249 ... never auto-qualifies` |
| w870 single-sample gpt-oss:20b | **Never auto-qualifies.** Raw r249 adapter maps each executed task to ONE strict sample (`total:1`, `passed:1` only for verdict `pass`), never its sub-check count. 11 tasks → max class count 4 (`codegen`) < 16; actual conversion/evaluation is `insufficient_data`; no evidence file written. | `W889-G2 w870 r249 ...` test on committed `runs/gpt-oss-20b.json` |

**No real qualification evidence is committed or auto-written by this slice.** The repo still has no production `quality-evidence.v1.json`; w870 remains n=1 per task; w890 owns actual repeated gpt-oss:20b sampling in its own scripts/evidence scope.

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/localAIQualificationStore.js` | **NEW** (~1491 lines). Strict model/observation normalization, bounded confined atomic ledger store, pure merge/evaluate/evidence builder, canonical trusted loader + env path validation, dynamic status projection, owner-only GET handler/route, r249 raw adapter. Reuses W876 `normalizeLocalAIQualityEvidence`/`loadLocalAIQualityEvidence` and W855 `evaluateLocalModelQuality`/policy. |
| `apps/local-runtime/src/localAIAppInjection.js` | **MODIFIED** (+23/−7). `qualitySource` receives the coordinator tick `now` and fails closed past canonical `entry.expiresAt`; `quality` diagnostics propagate additive loader fields (`source/path/status/present/issuer/recordedAt/ledgerUsed`). Explicit fixtures unchanged. |
| `apps/local-runtime/src/app.js` | **MODIFIED** (+17/−1; 14962 → 14979 lines). Import store; resolve quality evidence at boot (explicit option vs canonical file); pass resolved loader to `createLocalAIRuntimeInjection`; register owner-only GET status route; expose `v7LocalAIQualificationStatus` getter. No pin edits. |
| `apps/local-runtime/test/w889-g2-quality-evidence.test.js` | **NEW** (10 tests): thresholds, cumulative ledger + old-evidence invalidation, freshness/TTL/dynamic expiry, digest/tier mismatch, canonical tampering/permissions/symlink/oversize/env escapes, real w870 raw run never auto-qualifies, CLI dry-run/write, E2E allowed governed run + status, E2E fail-closed cases, owner-only handler auth. |
| `scripts/local/build-local-ai-quality-evidence.mjs` | **NEW** server-side CLI/helper (dry-run default, `--write` explicit, bounded input reads, JSON report). |
| this doc + `reports/evidence/w889-g2-quality-evidence/` | **NEW** workstream record + raw test logs + machine-readable summary. |

**Untouched:** `packages/shall-product/src/localModelQualityLedger.js` (no change needed), `localAIRuntimeAdmission.js`, `goalPromptWorker.js`, W870 raw evidence, w890 scope, v3-client/style, pins, R01, migrations, provider/cloud paths.

## 3. Qualification contract

### 3.1 Canonical persisted evidence

Default path (server-owned, fixed filename; never request-derived):

```
<effectiveDataDir>/local-ai/quality-evidence.v1.json
```

Optional server-owned process env override: `VANTHOR_LOCAL_AI_QUALITY_EVIDENCE` must be an absolute, normalized path (no `.`/`..` segments), safe basename, parent directory owned by runtime user; the final file must be a regular `0600` file owned by runtime user, not a symlink, confined to its real parent directory, ≤ 256 KiB. Relative/traversal/missing/wrong-mode/symlink paths fail closed. The env var is not read from any HTTP request.

Canonical envelope example (written by the CLI/helper only after a qualified ledger evaluation):

```json
{
  "schema": "shall.localAIQualityEvidence.v1",
  "trusted": true,
  "issuer": "owner-local-qualification",
  "recordedAt": "2026-12-26T15:00:00.000Z",
  "models": [
    {
      "id": "gpt-oss:20b",
      "digest": "<64-hex sha256>",
      "weightsBytes": 13793441566,
      "contextTokensPerSlot": 4096,
      "qualifiedTaskClasses": ["repo_summary"],
      "qualifiedQualityTiers": ["low"],
      "evidenceRef": "local-ai/qualification-ledger.v1.json"
    }
  ]
}
```

(`measuredParallelism` is included only when supplied in model metadata; it is validated by W876's canonical validator — integer 1..4 or the known object shape.)

Canonical load rules (all must hold; otherwise `configured:true, trusted:false, models: empty, error.code`):

1. **File security:** `<dataDir>/local-ai` (or env parent) must be a real directory, not a symlink, owned by runtime user, not group/other writable; dataDir confinement re-verified by `realpath`; evidence file `lstat` + `O_NOFOLLOW` open + `fstat` inode/dev recheck; regular file; exact mode `0600`; owner matches; size ≤ `256 KiB`; bounded read (never trusts stat size alone); JSON parse.
2. **W876 canonical validation:** `normalizeLocalAIQualityEvidence(raw)` — schema exact, `trusted === true` exactly, no unknown fields, unique model ids, 64-hex digest (optional `sha256:` prefix), positive safe-integer `weightsBytes`/`contextTokensPerSlot`, validated `measuredParallelism`, non-empty unique closed-vocabulary classes/tiers, bounded optional strings.
3. **Canonical trust:** `issuer === "owner-local-qualification"`; `recordedAt` required (ISO timestamp or positive epoch-ms integer), not in the future beyond 60 s clock skew, age ≤ ledger `qualificationTtlMs` (24 h). Model-level `recordedAt`, if supplied, has the same checks. So a valid file older than 24 h fails closed (`local_ai_quality/expired`). The 7-day `maxAgeMs` is the ledger's observation freshness rule; qualification itself expires after 24 h per the unchanged ledger policy.
4. **No tier inflation:** `qualifiedQualityTiers` must be exactly the risk tiers of `qualifiedTaskClasses` (e.g. `repo_summary`/`docs_prep` → `low`; `review_prep`/`structured_extraction` → `standard`; `codegen`/`tool_driving` → `high`). A hand-edited higher tier fails (`tier_mismatch`).
5. **Ledger authority when present:** if `<dataDir>/local-ai/qualification-ledger.v1.json` exists, each envelope model must have matching model metadata and a fresh ledger evaluation at load `now` must produce exactly the same qualified classes/tiers; per-model `expiresAt` is computed as the minimum over qualified classes of `newestCountedRecordedAt + qualificationTtlMs`. A digest/weights/tier/class change, or a ledger that no longer qualifies the class, fails closed (`ledger_mismatch`). If the ledger is missing, an owner-provisioned envelope (rules 1–4) is accepted and expires from its `recordedAt + 24 h`; this is the operator/owner-provisioned path, not the normal CLI path.
6. **No auto:** absent evidence returns `configured:false, trusted:false`; invalid/untrusted returns `configured:true, trusted:false`; both qualify nothing. No model id, score table, raw observation file in the repo, env model name or request field can qualify a model.

Explicit `createApp({ localAIQualityEvidence })` object/path remains the W876 seam for tests/operators and keeps W876's loader semantics (including `w876-test-fixture` issuers / no recordedAt); it is **not** the canonical persisted registry and is only used when the app option is explicitly supplied. Existing W876 tests pass unchanged.

**Reload:** evidence is loaded once at app init; the observation store/evidence is changed only by explicit server-side CLI/helper writes. There is no HTTP mutation or reload endpoint. An owner restarts the server (or constructs a new app) to load newly written evidence. Status GET re-evaluates read-only at the current injected clock so stale/TTL/ledger drift is visible.

### 3.2 Observation ledger

Path: `<dataDir>/local-ai/qualification-ledger.v1.json` (0600, bounded 1 MiB, max 2048 observations / 64 models). Schema:

```json
{
  "schema": "shall.localAIQualificationLedger.v1",
  "models": [
    { "id": "gpt-oss:20b", "digest": "<64-hex>", "weightsBytes": 13793441566, "contextTokensPerSlot": 4096 }
  ],
  "observations": [
    {
      "id": "w890-r1-codegen-01",
      "modelId": "gpt-oss:20b",
      "modelDigest": "<64-hex, exact>",
      "taskClass": "codegen",
      "tier": "high",
      "passed": 1,
      "total": 1,
      "strict": true,
      "harnessVersion": "w890-strict-oracle-v1",
      "baseline": "w890-gpt-oss-20b-r1",
      "recordedAt": "2026-12-26T14:55:00.000Z",
      "source": "reports/evidence/w890-.../run-01#codegen",
      "notes": "bounded free text"
    }
  ]
}
```

- `models` metadata is strictly validated through the W876 model validator (id/digest/weightsBytes/contextTokensPerSlot/measuredParallelism only). Metadata may be supplied later, but evidence generation requires metadata for every qualified model (`model_metadata_missing`).
- Each observation requires a safe bounded `id`, exact `modelId` + `modelDigest` (64-hex, matches model metadata digest when metadata exists), `taskClass` in the closed six-class vocabulary, optional `tier` in `low/standard/high` (omitted = task-class risk tier in the ledger), non-negative `passed ≤ total` integers (`total` 1..1e9), boolean `strict`, at least one of bounded `harnessVersion`/`baseline`, strict `recordedAt` (ISO-8601 or positive epoch-ms; normalized to epoch-ms in storage), bounded required `source` (or `reference` alias) string, optional bounded `notes`. Unknown fields, malformed values, control characters and oversized strings are rejected.
- `passed`/`total` are **samples**, not sub-checks. For a per-run per-class aggregate, supply `passed = strict passes`, `total = runs`; for one sample per record, `passed ∈ {0,1}, total = 1`. `requireStrict:true` means only `strict:true` records count on the default policy.
- Duplicate `id`: identical normalized record is idempotent; a different record with the same id is rejected (`conflict`). Model metadata for the same id must be identical. Different digests for one model id cannot both qualify (`conflict`).
- Ledger append: explicit `appendLocalAIQualificationObservations({dataDir, models, observations})` or `ingestLocalAIQualificationObservations({dataDir, models, observations, now})` under an exclusive lock (`<...>.lock`, 3 s wait, stale >30 s cleaned). Atomic `0600` writes; no temp files remain; group/other-writable qualification dir rejected; existing symlink target rejected; corrupt/unsafe ledger fails closed and is not overwritten.

### 3.3 Evaluation → evidence construction

`evaluateLocalAIQualification({now, models, observations, policy?})` calls `evaluateLocalModelQuality({now, model:{id,digest}, observations, policy})` once per identity. Policies/thresholds are not accepted from CLI/HTTP; default used. Result contains per-model `qualifiedTaskClasses`, `qualifiedQualityTiers`, compact 6-class bucket reports (`status`, `passed`, `total`, `passRate`, `observationCount`, `reasonCodes`, `newestCountedRecordedAt`, `ageMs`), `observed` summary, `expiresAt`, and the original frozen ledger report. Observation-only identities (no metadata) are reported with `metadataPresent:false` and cannot enter evidence.

`buildLocalAIQualityEvidenceFromEvaluation(evaluation,{now})` returns `null` when no class qualifies; otherwise builds the envelope above and re-validates it with the canonical rules before returning. `ingestLocalAIQualificationObservations` evaluates and builds **before any write**, writes the ledger, and writes evidence only when the envelope is non-null. Old evidence left on disk after a later non-qualifying ledger append is rejected by the canonical loader's ledger re-evaluation (`ledger_mismatch`) — fail closed.

## 4. Status endpoint and diagnostics

`GET /api/v1/v7/local-ai/quality` — no other method registered (non-GET 404); signed-out 401 / signed-in non-owner 403 when auth is enabled (central gate + handler `isOwner` recheck; legacy local mode implicit owner, supplied non-owner context still 403); `cache-control: no-store`; no query/body/params parsed; no writes, no DB changes, no file mutations, no clock/path selection; raw internal error strings never echoed (500 fixed body).

Response schema `shall.localAIQualificationStatus.v1`:

| Field | Meaning |
|---|---|
| `readOnly`, `sideEffects:false`, `mutatesEvidence:false` | status is projection only |
| `asOf`, `asOfIso`, `mode` | injected clock / governed-or-off |
| `configured`, `source` (`canonical`/`env`/`explicit`/`none`), `path` (relative canonical or env basename), `trusted`, `valid`, `status` (`qualified`/`not_configured`/`invalid`/`expired`) | effective source and trust verdict |
| `reason`, `error` | bounded code/message when not trusted (never raw fs stack/path details) |
| `issuer`, `recordedAt`, `ageMs`, `ledgerUsed` | canonical evidence provenance/age |
| `models[]` | exact `id`/`modelId`, full `digest`, `digestPrefix` (12 hex), `weightsBytes`, `contextTokensPerSlot`, `measuredParallelism`, `qualifiedTaskClasses`, `qualifiedQualityTiers`, `evidenceRecordedAt`, `expiresAt`, `ageMs`, per-class compact report, `observed` summary |
| `observed` | aggregate available/total/passed/passRate/observationCount/newest/oldest/age from fresh read-only ledger evaluation (nulls if no ledger/evaluation) |
| `ledger` | path, exists, storedObservationCount, modelCount |
| `policy` | default ledger thresholds/TTLs (for transparency) |
| `whyNotQualified[]` | per-model/class status/passed/total/passRate/reasonCodes, plus top-level code/detail when untrusted/not configured |

`runtime.v7LocalAIQuality` (W876 diagnostics object) keeps `configured/trusted/modelIds/error` and adds `source/path/status/present/issuer/recordedAt/ledgerUsed` when supplied. `runtime.v7LocalAIQualificationStatus` is a getter returning the same fresh read-only projection.

## 5. CLI / helper contract

**`scripts/local/build-local-ai-quality-evidence.mjs`**

```bash
# Dry-run (default; creates/modifies nothing, not even dataDir):
node scripts/local/build-local-ai-quality-evidence.mjs --input bundle.json --now 1798297200000

# Explicit server-side write (ledger always; evidence ONLY if qualified):
node scripts/local/build-local-ai-quality-evidence.mjs --input bundle.json --data-dir <dataDir> --now 1798297200000 --write

# Actual w870 raw r249 run: reports insufficient_data, writes no evidence:
node scripts/local/build-local-ai-quality-evidence.mjs --input reports/evidence/local-model-qualification-r249/runs/gpt-oss-20b.json --now 1798298000000
```

- `--input <file>` repeatable, ≤4 MiB each, auto-detects: normalized bundle (`shall.localAIQualificationInput.v1` with `models` + `observations`), plain observation array, or w870 r249 raw run JSON (`shall.local-model-qualification-r249.v1`). Unknown schemas/arguments/fields fail with exit 1 and JSON error on stderr.
- `--data-dir <dir>` optional in dry-run (if supplied, existing ledger is included read-only in the simulated ingest); required for `--write` (or server env `SHALL_DATA_DIR` / `VANTHOR_DATA_DIR`).
- `--now <ISO|epoch-ms>` optional injected evaluation clock (default real clock) for deterministic operator checks/tests.
- `--write` explicit: appends observations to bounded ledger; evaluates all stored + new observations; writes evidence file (0600 atomic) only when at least one model/class qualifies. Without `--write`: **no file or directory is created**.
- Exit 0 = evaluation completed (inspect `qualifies`, `status`, `evidenceWritten`, `evidence` in JSON); exit 1 = usage/validation/IO/lock/conflict error. Status values: `qualified` if envelope exists, else `disputed` > `unqualified` > `stale` > `insufficient_data` precedence.
- Report includes `mode`, `asOf`, `inputs`, `status`, `qualifies`, `evidenceWritten`, `wouldWriteEvidence`, `ledgerWritten`, `ledgerPath`, `evidencePath`, `ledger` counts, prospective/written `evidence` envelope (or null), compact `evaluation` (per-class status/passed/total/passRate/reasonCodes), notes. No raw observation text/logs/prompts are embedded in evidence.

### 5.1 w870 r249 raw adapter mapping

Each executed r249 task becomes exactly one strict sample: `passed = verdict === 'pass' ? 1 : 0`, `total = 1`, `strict: true`; `recordedAt` = task `endedAt` (fallback run `endedAt`), `source` = `r249-run:<model>:<run endedAt>:task=<type>`, `harnessVersion` includes harness name/version/think/ctx, baseline `local-model-qualification-r249`. Not-run tasks are skipped; unsupported executed task types fail closed. No exact `weightsBytes` is present in r249 run JSON, so adapter returns `models: []` (metadata must be supplied in a normalized bundle before evidence can ever be written).

| r249 task type | Ledger task class |
|---|---|
| `repo_understanding` | `repo_summary` |
| `documentation`, `context_compression` | `docs_prep` |
| `independent_review` | `review_prep` |
| `structured_json`, `arabic_mixed_extraction` | `structured_extraction` |
| `code_generation`, `refactoring`, `debugging`, `test_generation` | `codegen` |
| `tool_calling` | `tool_driving` |

Real w870 `gpt-oss:20b` run: 11 executed pass tasks → 11 samples (sum passed 11); class totals `{repo_summary:1, docs_prep:2, review_prep:1, structured_extraction:2, codegen:4, tool_driving:1}` — every class < 16 → `insufficient_data`, no evidence. Sub-check counts (e.g. 64/64 checks) are never used as sample counts.

Future w890 repeated runs: emit a normalized bundle per run (or aggregate per class: `passed` strict passes, `total` samples, same harnessVersion/baseline provenance, exact model digest/weights/context metadata) and invoke the CLI; do not assume any w890 output shape exists in this worktree yet.

## 6. Default / fail-closed matrix

| Situation | `v7LocalAIQuality` / status | Local chat/run |
|---|---|---|
| Fresh canonical evidence + ledger qualifies exact class/tier + healthy telemetry | `trusted:true`, `source:'canonical'` (or `'env'`), `status:'qualified'` | allowed governed run (E2E verified with trusted fixture) |
| No evidence / no canonical file | `configured:false, trusted:false`, `status:'not_configured'` | blocked `model_qualification_unknown` |
| Evidence wrong issuer / `trusted:false` / invalid schema/fields | `configured:true, trusted:false`, fixed error code | blocked, no model call/usage |
| Evidence symlink, wrong mode, outside confinement, >256 KiB, malformed JSON | `configured:true, trusted:false` (`symlink`/`permissions`/`outside_confinement`/`too_large`/`invalid_json`) | blocked |
| Evidence expired (>24h) or future-dated | `trusted:false` (`expired`/`future_dated`); status `expired`/`invalid` | blocked |
| Evidence tier inflated / classes differ from ledger / digest or weights tampered | `trusted:false` (`tier_mismatch`/`ledger_mismatch`) | blocked |
| Ledger later drops below threshold/class unqualified | old evidence rejected at load (`ledger_mismatch`); status shows observed pass rate/reasons | blocked |
| Explicit W876 fixture option (tests/operators) | W876 semantics; `source:'explicit'`, `path:null` | W876 unchanged (fixture allowed path) |
| `localAIAdmissionMode:'off'` | gate inert | legacy path unchanged |

## 7. Tests / evidence (local, offline)

| Raw log | Command | Result |
|---|---|---|
| `raw/w889-g2-tests.txt` | `node --test apps/local-runtime/test/w889-g2-quality-evidence.test.js` | **10 tests, 10 pass, 0 fail, exit 0** |
| `raw/regression-w876-w887-w873-w872-w870-ledger.txt` | `node --test` W876 G1 + W887 G1 + W873 coordinator + W873 worker + W872 token capture + W870 qualification + W876 brand followups + pure W855 ledger test | **131 tests, 131 pass, 0 fail, exit 0** |
| `raw/secret-scan.txt` | `node scripts/secret-scan.mjs` (after staging new files; see README) | see evidence |
| `raw/diff-check.txt` | `git diff --cached --check` | see evidence |

New suite coverage summary: thresholds/isolation (15 insufficient, 15/16 qualifies only `repo_summary` low, 14/16 unqualified); cumulative ledger/idempotence/conflict/old-evidence invalidation; freshness 8d stale, 25h TTL stale, reload expiry, runtime tick expiry; digest mismatch/low-tier codegen/tier inflation/requiredTier high blocked; canonical tamper (trusted/issuer/recordedAt/tier/digest/weights/extra field), wrong mode, symlink evidence, oversize, symlinked dir, env path relative/traversal/dot/symlink/wrong mode/missing/valid external; real w870 raw run conversion + CLI dry-run insufficient; CLI dry-run no writes, `--write` 15 no evidence, cumulative +1 → 16 qualifies evidence 0600, invalid args; E2E real `createApp` with canonical file at dataDir + trusted telemetry allows governed local chat, one fetch, usage row, lease completed, status GET 200 fields/passRate/age, query ignored, POST 404; E2E fail-closed absent/untrusted issuer/untrusted marker/symlink/oversize/wrong mode/expired all blocked no fetch/no usage; status handler 401/403/200/405, no-store, no raw internal error echo.

## 8. Residuals / what this slice does NOT prove

- **No real repeated qualification sampling / no production evidence.** Actual repeated gpt-oss:20b runs belong to w890 (scripts/evidence scope). This slice only proves the pipeline with synthetic 16-sample fixtures and the committed w870 single-sample run (not qualified). No production `quality-evidence.v1.json` is written to the repo or user data dir.
- **No live model / no operational claim.** E2E is fixture-tested with in-memory SQLite, in-process Ollama-shaped fetch stub and synthetic telemetry. On the real arm64 host, device-a policy still defers `defer_unknown_telemetry` (`missing_telemetry:kiorly`) unless an authorised telemetry source is supplied; that W876 residual is unchanged.
- **Evidence binds model id+digest but the runtime does not probe the installed Ollama digest at admission time.** W873/W876's gate trusts the server-owned evidence descriptor; w890/operator must supply the exact installed digest and weights/context metadata measured from Ollama. A wrong digest in evidence will not match ledger observations and a tampered envelope is rejected, but live model-file digest re-verification is not added here (out of scope/no model calls).
- **Qualification TTL is 24 h** (unchanged ledger default), shorter than the 7-day observation `maxAgeMs`. A model expires when the newest counted observation in any qualified class is >24 h old; `expiresAt` is the conservative minimum across qualified classes. Re-running qualified samples refreshes it; status shows age/TTL. This is deliberate fail-closed behavior, not a defect.
- **Owner-provisioned envelope without a ledger**: if the observation ledger is deleted/absent, a 0600 canonical envelope with correct issuer/recordedAt/tiers is trusted for 24 h from `recordedAt`; ledger-backed operation is the normal CLI path. No cryptographic signing exists beyond server-owned file ownership/mode/issuer/envelope validation and ledger re-evaluation; an attacker with the owner's UID/file access can already write the data dir (same trust boundary as the server data dir).
- **Env path confinement root** is the resolved real parent directory; ancestor symlinks such as macOS `/var` → `/private/var` are resolved by `realpath` before confinement. Final file symlink is always rejected; canonical `<dataDir>/local-ai` itself must not be a symlink. Env is server-owned process configuration, never request-derived.
- **Loaded once at app init; no hot reload.** CLI writes require an owner restart/new app to load updated evidence. Status GET is live read-only projection (reloads/validates at injected clock) but does not mutate the running gate's loaded evidence; expiry is separately enforced on runtime ticks. No owner-authenticated write/reload HTTP route was added (read-only by decision).
- **App.js line budget / pin drift.** `app.js` changed 14962 → 14979 lines (+17). Existing Round-250 app.js line-budget pin tests (e.g. `v7-schedule-grid-approval`, `v7-p007-readiness-history`) were already flagged as drifted by W876 and are not refreshed here (pins out of scope); W876/W887/W873/W872/W870/ledger suites pass.
- **Single-writer lock is advisory in the data dir** (`.lock` O_EXCL, 3 s wait, stale 30 s). It serializes cooperative CLI/helper writers; an external process ignoring the lock can still race writes (atomic rename prevents torn reads, not lost updates by non-cooperating writer). Reads are bounded and fail closed on invalid/corrupt files.
- **No full L4, no push/PR/fetch/origin/gh, no pins/R01/allowlist edits, no v3-client/style edits, no Kiorly.** W890's real repeated sampling and w890/Lead integration remain separate.

## 9. Reproduce

```bash
cd .worktrees/worker-889-g2-quality-evidence
node --test apps/local-runtime/test/w889-g2-quality-evidence.test.js
node --test apps/local-runtime/test/w876-g1-local-ai-app-injection.test.js \
  apps/local-runtime/test/w887-g1-schedule-admission.test.js \
  apps/local-runtime/test/w873-local-ai-runtime-admission.test.js \
  apps/local-runtime/test/w873-local-ai-admission-worker.test.js \
  apps/local-runtime/test/w870-local-model-qualification.test.js \
  apps/local-runtime/test/w872-local-token-cost-runtime.test.js \
  apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js \
  packages/shall-product/test/localModelQualityLedger.test.js
node scripts/local/build-local-ai-quality-evidence.mjs \
  --input reports/evidence/local-model-qualification-r249/runs/gpt-oss-20b.json --now 1798298000000
```
