# V6.5 inline queue + Goals — REAL-MODEL E2E (default runPromptRun → local Ollama)

**Status:** **PASS (LIVE, this Mac)** — opt-in, default-skip; **no product code changed**. Real auth-gated temp runtime + real DurablePromptScheduler + **default real `runPromptRun`** (no worker injection) + real loopback Ollama `qwen2.5:0.5b` wrote real `prompt_runs.output_text` (`Pong!`), completed the queued Goal-attached prompt and consumed exactly one Goal dispatch round.
**Worker:** w193-real-model-queue · **Branch:** `swarm/v65-real-model-queue` · **Base:** `edd7686` (`docs(v65/v64): record round 82 final verification wave`)
**Worktree:** `.worktrees/worker-193-real-model-queue` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-real-model-queue`
**As of:** 2026-12-22 11:14:32Z (15:14 Asia/Dubai) · Node v24.15.0 · darwin arm64

> **Headline:** the inline queue + Goal path is no longer only fake-worker tested for the model boundary. With `SHALL_V65_REAL_MODEL_QUEUE_E2E=1`, a signed-in (gated loopback IdP) temp owner enqueues an `ask` prompt bound explicitly to the installed local `qwen2.5:0.5b` and attached to an active Goal; the real scheduler claims it once (`attempts 1`), the default `runPromptRun` takes its read-only Ollama chat path (`Dispatch … "qwen2.5:0.5b" via Ollama chat (read-only)`), and the persisted `prompt_runs` row ends `status='completed'`, `model='qwen2.5:0.5b'`, `output_text='Pong!'` (5 chars, sha256 `3289e67a…`). Goal `roundGuard` goes `0/25 → 1/25` with exactly one `dispatch_claimed` event. `qwen2.5:0.5b` was installed and not resident at preflight, resident after the chat call (ps `contextWindow 16384`), then unloaded by the existing Ollama runtime client; `/api/ps` is `[]` and the same 4 `/api/tags` remain. **No defects observed.**

## 1. Scope files (only these three, all new)

| File | Change |
|---|---|
| `apps/local-runtime/test/v65-real-model-queue-e2e.test.js` | NEW opt-in E2E — `SHALL_V65_REAL_MODEL_QUEUE_E2E=1`, default skip; env evidence path override `SHALL_V65_REAL_MODEL_QUEUE_E2E_EVIDENCE`; default evidence path below. |
| `reports/evidence/v65-real-model-queue-e2e-2026-12-22.json` | NEW machine-readable evidence of the passing live run (status `passed`, `ok:true`, 23.2 KB). |
| `docs/implementation/workstreams/v65-real-model-queue.md` | This handoff. |

No product/app code, no existing test, no migration, no lockfile/manifest changed. `npm ci --no-audit --no-fund` created git-ignored `node_modules/` locally only. Nothing merged/pushed; no other worktree touched.
**Doc note:** the lead-referenced `docs/implementation/workstreams/v65-queue-goals-live-e2e.md` and `v64-model-release-live.md` do not exist at `edd7686`; the available equivalents read were `v65-goals-queue-api.md`, `v64-model-release.md`, `v64-model-unload-live.md`, `v65-optin-r82.md`, plus `app.js` (`runPromptRun` at ~5451, goal-aware worker at ~6266, prompt create at ~6321), `goals.js` and `v64-model-release-live-e2e.test.js`.

## 2. Exact commands and results

```bash
# opt-in live run (writes the committed evidence path; ~4.7 s runner, test 1.6 s)
SHALL_V65_REAL_MODEL_QUEUE_E2E=1 \
SHALL_V65_REAL_MODEL_QUEUE_E2E_EVIDENCE=reports/evidence/v65-real-model-queue-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-real-model-queue-e2e.test.js

# default (no gate): hard-skipped, writes nothing
node --test apps/local-runtime/test/v65-real-model-queue-e2e.test.js  # 1 skipped

# targeted regression (default env)
node --test apps/local-runtime/test/v65-real-model-queue-e2e.test.js \
  apps/local-runtime/test/v65-goals-queue-api.test.js \
  apps/local-runtime/test/v62-prompt-queue.test.js \
  apps/local-runtime/test/v65-queue-recovery.test.js \
  apps/local-runtime/test/v64-model-release.test.js
# 31 tests · 30 pass · 1 skipped (the new gate) · 0 fail · 2.4 s

# full local-runtime default suite
node --test apps/local-runtime/test/*.test.js   # see §6 for counts
```

## 3. What the live test actually does (in order)

1. **Read-only Ollama preflight.** `GET http://127.0.0.1:11434/api/tags` → 4 installed (incl. `qwen2.5:0.5b`); `GET /api/ps` → `[]` (target NOT resident). `probeHostResourceFacts()` → memory pressure `normal` (code 1), thermal `nominal`, load 5.58, swap used 15.25 GB / 16.11 GB, AC power. Guard identical in spirit to `v64-model-release-live`: target already resident, missing target, critical memory pressure or critical thermal → **blocked evidence + `t.skip`, no model action**. Nothing is pulled/installed/deleted.
2. **Temp authenticated runtime.** `mkdtemp` temp dataDir + temp SQLite; `createApp({ dbPath, dataDir, autoStartScheduler:false, authTestIdp: idp, scheduler:{pollMs:100,leaseMs:120000,heartbeatMs:500,monitorMs:25} })`. **No `scheduler.worker`, no `codingModelCall`, no `ollamaRuntime` injection.** Loopback-only gated IdP via `startLoopbackTestIdentityProvider` (`SHALL_TEST_ONLY_IDP=1` only for its constructor; `SHALL_AUTH_TEST_IDP=1` + `SHALL_AUTH_TEST_DATA=1` for `authTestMode`). Temp bootstrap owner linked to the IdP subject with `AccountMigrationService` (test-verified identity hook); then real `POST /api/v1/auth/google/start` → 302 at loopback IdP authorize → callback → 302 `/v3` + `shall_web_session` (HttpOnly, SameSite=Strict, Path=/). `auth/status = {configured:true,testMode:true,signedIn:true}`; `auth/me` = signedIn, principal = temp bootstrap owner, `isOwner:true`, roles `[org_owner]`, identity = IdP subject/issuer; no session token in responses. **No-cookie `GET /api/v1/goals` → 401 `auth/not-signed-in`.**
3. **Catalog + project + Goal (HTTP, real DB).** Signed owner `POST /api/v1/models/sync-local` → 200, `synced:4`, target row `m_97fd20a6` `qwen2.5:0.5b` lifecycle `active` (real `/api/tags` via the app Ollama client). New workspace project `p_ccde3afb`. `POST /api/v1/goals` (draft, priority normal, one criterion `c1` weight 1) → `POST /activate` 200, state active, `roundGuard 0/25`, progress 0%.
4. **Enqueue.** `POST /api/v1/prompts { projectId, promptText: "Reply with the single word: pong", mode:"ask", modelId:<qwen2.5:0.5b row>, goalId }` → 201 `status:"queued"`, `queuePosition:1`, `goals[0].id = goal`, `capacity_json = {type:"local_model", identifier:"qwen2.5:0.5b", explicit:true, …}`. Before start: `output_text:null`, `attempts:0`.
5. **Real scheduler claim + default worker.** `scheduler.start()` (app default worker). Observed by polling the real API: `queued/attempts 0/active 0` → **`running/attempts 1/active 1`** → **`completed/attempts 1/active 0`** (861 ms polled run window). `whenIdle()` true; scheduler snapshot started, active 0. `prompt_runs`: `status='completed'`, `error=null`, `model='qwen2.5:0.5b'`, `provider=null`, `attempts=1`, lease fields NULL, `started_at`/`completed_at` set, `work_item_id=null`, no second claim after an extra 400 ms, 1 prompt row/project, 0 work items.
6. **Real output = the recorded model answer.** `prompt_runs.output_text = "Pong!"` (5 chars, trimmed 5, sha256 `3289e67adf7e25df3415cdbf8526352b57262c96938768527a22b92a783d2127`), `/\bpong\b/i` true, not equal to the prompt. Timeline `steps_json` = `Queued → Goal dispatch claimed → Prompt received → Context → Classification → Dispatch → Answered`; `Dispatch.detail = 'local conversational model "qwen2.5:0.5b" via Ollama chat (read-only)'`; `Goal dispatch claimed.detail = 'goal … · round 1/25'`; last step `Answered` detail `0.848s · 5 chars · no work item created` (chars == `output_text.length`). **No `Tool …` / `Agent turn` / `Work item created` step**; mode `ask` takes the read-only chat branch, not the coding agent.
7. **Goal.** After the run: state active, `roundGuard {maxRounds:25, roundsUsed:1, remaining:24, exhausted:false}`; `progress.percent 0`, criteriaVerified 0/1 (progress is **evidence-verified**, not auto-updated by a chat answer). `GET /goals/:id/history` events `created, activated, attached, dispatch_claimed` — exactly **one** `dispatch_claimed` with `round:1, maxRounds:25, kind:'dispatch', promptRunId:<prompt>`.
8. **Progress via real HTTP evidence + verify (explicitly test-attested).** `POST /goals/:id/evidence {criterionId:'c1', kind:'output', locator:'prompt_run:<id>', summary:'Pong!', digest:'sha256:3289e67a…'}` → 201 `gevid_1ced9a34fc79b93610`; `POST /goals/:id/verify {criterionId:'c1', evidenceId, verdict:'verified'}` → 200 → `progress.percent 100`, verifiedWeight 1/1, criteriaVerified 1/1; `GET /goals/:id/progress` → 100% + proof has the verification. **This is an explicit owner verification made by the test — not model self-certification, and not automatic.** The automatic after-run state is 0% and is recorded separately.
9. **Ollama post-run observation.** `/api/ps` lists `qwen2.5:0.5b` (size/Vram 693,874,195 B, `contextWindow 16384`, expires 15:19 +04) — the default chat request (`num_ctx: 16384`) actually loaded it; preflight ps was `[]`. Not a hard assertion (keep-alive is server config), recorded as evidence.
10. **Cleanup (`finally`, always).** Scheduler stop → settled. Existing `createOllamaRuntimeClient({endpoint:'http://127.0.0.1:11434'}).unloadModel('qwen2.5:0.5b')` → `{done:true, doneReason:'unload', keepAlive:0}` — warm-residency unload only (no `removeModel`, no delete/pull). `/api/ps` → `[]`; `/api/tags` still the same 4 names (incl. `qwen2.5:0.5b`); pre-existing other running models preserved (none here); DB closed; loopback IdP closed; temp dir removed; all `SHALL_*`/`NODE_ENV` restored. If the target had been resident at preflight, cleanup deliberately does nothing to it.

## 4. Evidence pointers (`reports/evidence/v65-real-model-queue-e2e-2026-12-22.json`)

| Field | Value |
|---|---|
| `status` / `ok` | `passed` / `true` |
| `startedAt` → `finishedAt` | `2026-12-22T11:14:31.285Z` → `11:14:32.888Z` (test 1.60 s) |
| `preflight` | targetInstalled true, targetRunning false, ps `[]`, tags `[gpt-oss:20b, qwen2.5-coder:7b, qwen2.5:0.5b, qwen3-coder:30b]`, memory normal/code 1, thermal nominal, load 5.58 |
| `auth.unauthenticatedApi` | 401 `auth/not-signed-in` |
| `auth.loopbackIdp` | origin `http://127.0.0.1:55132`, testOnly true, 2 requests (`GET /o/oauth2/v2/auth code_issued:1`, `POST /token token_issued:1`) — no token values |
| `run` | `status:'completed'`, `attempts:1`, `model:'qwen2.5:0.5b'`, `outputText:'Pong!'`, `outputChars:5`, `durationMs:861`, `error:null`, `workItemsInProject:0`, `promptRowsInProject:1`, `stillCompletedAfterWait:true` |
| `scheduler.transitionsObservedByPolling` | queued(0,active 0) → running(1,active 1) → completed(1,active 0) |
| `goalAfterRun.goal.roundGuard` | `{maxRounds:25, roundsUsed:1, remaining:24, exhausted:false}` |
| `goalAfterRun.goal.progress` | `{percent:0, verifiedWeight:0, totalWeight:1, criteriaVerified:0, criteriaTotal:1}` |
| `goalProgressAfterVerify.progress` | `{percent:100, verifiedWeight:1, totalWeight:1, criteriaVerified:1, criteriaTotal:1}` |
| `goalHistory.dispatchClaimedEvents` | one event, `detail.round:1`, `maxRounds:25`, `kind:'dispatch'`, `promptRunId:'pr_1133e0c9'` |
| `ollamaAfterRun` | ps names `[qwen2.5:0.5b]`, contextWindow 16384 |
| `cleanup` | `unloadOk:true`, `targetListedAfterUnload:false`, `psModelNamesAfter:[]`, `installedSetUnchanged:true`, `targetStillInstalled:true`, `tempDirRemoved:true`, `envRestored:true`, `dbClosed:true`, `idpClosed:true`, `schedulerStopped:true` |

No secrets are recorded: the evidence contains no session/binding cookie value, no client secret, no auth code; only booleans, IDs, counts, hashes, timestamps, output text and host metrics. `defectsFound: []`.

## 5. Defects

**None observed.** The default worker did not need a missing provider configuration workaround and did not touch coding tools: the supported conversational `ask` path records the chosen local model in `capacity_json`, the queue + Goal wrapper runs unchanged, and the scheduler finalizes `output_text`. No product change was made or needed.

## 6. Regression runs (default env, no opt-in gate)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v65-real-model-queue-e2e.test.js` | 1 test, **1 skipped** (opt-in gate), 0 fail; no evidence write |
| targeted 5 files (§2) | **31 tests, 30 pass, 1 skipped, 0 fail** (~2.4 s) |
| `node --test apps/local-runtime/test/*.test.js` | see the run recorded below |

- **Full local-runtime suite:** `node --test apps/local-runtime/test/*.test.js` → **1014 tests, 987 pass, 0 fail, 27 skipped, exit 0, 50.5 s** (the 27 skips are the opt-in gates, incl. the new one).
- The default suite's always-on `v64-app-bundle-updater` test rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored from git (`git checkout -- reports/evidence/v64-app-bundle-updater-2026-12-22.json`) so only the scoped evidence file is new/changed. The opt-in run itself only writes its configured evidence path.
- After default/opt-in runs: `/api/ps` = `[]`; `/api/tags` = the same 4 models; no scheduler/model process left; temp dirs removed.

## 7. Limits / not covered

- **One** live run on this Mac, **one** pre-installed tiny model (`qwen2.5:0.5b`), one prompt; not a soak, multi-model or restart test. Host sample is point-in-time.
- **No UI/browser**: the app is driven in-process via Hono `app.request`; the loopback IdP is the only listener. No real Google/OAuth or Keychain credential used.
- **Conversational `ask` mode only.** Executing autonomous coding-agent runs with a real model (tools, filesystem, shell) were deliberately not exercised; `execute`/`autonomous` remains covered by the fake-worker fixtures only. The observed prompt creates **0 work items** and no tool steps.
- **Goal progress is not automatic**: after completion it stays 0% (correct evidence-verified semantics). The 100% assertion comes from the test's explicit `/evidence` + `/verify` calls and is labelled test-attested; no UI evidence-entry path is involved.
- **Inline queue edit/delete/Undo/send-now** were not re-driven in this live model run (they remain covered by `v65-goals-queue-api.test.js` — fake worker — and the browser/fixture suites). What is proven live is: queue create → real scheduler claim exactly once → default worker → real local model output → completion → Goal round consumed + evidence-verified progress.
- **Model release adapter / resource-profile auto-unload** is not enabled here (env default off); cleanup uses the existing `createOllamaRuntimeClient().unloadModel` directly. Unload is by model name only; pre-existing other resident models are never touched.
- Cleanup attempts unload whenever the target was not resident at preflight, even if an assertion failed mid-run.
- `node_modules/` in the worktree is untracked/git-ignored (installed with `npm ci`), not part of the commit.
- The new gate is not added to any opt-in sweep/register doc (out of scope; only these 3 files were assigned).
