# V7 E3 — measured latency targets (warm send, cold composer, persisted stop barrier)

**Status:** BUILT · FIXTURE_TESTED — the three E3 latency targets were **MET in this one synthetic loopback fixture** (real headless Chromium + temp signed-in runtime). Overall V7 E3 release gating remains **Pending**: no baseline comparison, no remote/network cancellation latency, no CPU/battery/streaming run, no 14-day qualification.
**Branch:** `swarm/v7-perf-targets` · **Base:** `4ed7b05` · **Evidence run:** 2026-12-22T16:17:08.709Z → 2026-12-22T16:17:15.963Z (GST 20:17)
**Timeline:** tree-5b69afa374319480 · task `e3-release-gates`
**Worktree:** `.worktrees/worker-237-perf-targets`
**Environment:** Apple M5 Pro · 18 logical CPUs · 64 GiB RAM · macOS 27.0.1 (Darwin 27.0.0) · arm64 · Node v24.15.0 (V8 13.6.233.17-node.48) · Chromium 161.0.8219.4 (headless, bundled) · playwright-core 1.66.1 · viewport 1440×900

No product file was changed. Scope was three NEW files only; `apps/local-runtime/src`, `v3-client.js`, `v3-style.css`, migrations, packages, lockfile and all other workstreams' files are untouched.

## 1. Scope files (all NEW)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v7-perf-targets.test.js` | NEW — opt-in (`SHALL_V7_PERF_TARGETS_E2=1`, default skip) real headless Chromium measurement over a temp runtime/DB/dataDir + loopback IdP signed-in owner |
| `reports/evidence/v7-perf-targets-2026-12-22.json` | NEW — committed run: environment, fixture, all sample arrays, p50/p95, separate timing boundaries, checks, optional memory snapshots, cleanup |
| `docs/implementation/workstreams/v7-perf-targets.md` | NEW — this handoff |

## 2. Results (one committed opt-in run)

p50/p95 are **nearest-rank** over the recorded samples (`sorted[ceil(p/100·n)−1]`). The target is the V7 master prompt §E3 initial target on the owner's machine.

| Target (V7 E3) | Exactly what was timed | n | p50 | p95 | max | Target | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| Warm interaction feedback | in-browser click on `#v3-send` → sent prompt text present in a laid-out `.message.user .bubble-user` in `#v3-view`, observed on `requestAnimationFrame` | 20 | 33.3 ms | **35.0 ms** | 36.0 ms | ≤ 200 ms p95 | **MET (measured)** |
| Usable cold composer | fresh browser context (cookies only, no origins/localStorage) `page.goto(signed-in chat URL)` → composer visible + enabled, `#v3-send` enabled, explicit project selected, signed-in owner name rendered, chat view present | 12 | 110.35 ms | **125.865 ms** | 125.865 ms | ≤ 5000 ms p95 | **MET (measured)** |
| Persisted stop barrier from host receipt | Node host clock: Hono `app.fetch` entry for signed-in `POST /api/v1/emergency/stops` (`pause_workspace`) → `EmergencyControlService.requestStop()` returned after its SQLite transaction `COMMIT` (freeze-first stop + freeze-scope rows durable) | 12 | 1.115 ms | **2.374 ms** | 2.374 ms | ≤ 1000 ms p95 | **MET (measured)** |

All-sample summaries (mean): warm **33.51 ms**, cold **110.564 ms**, stop barrier **1.213 ms**. The complete sample arrays are committed in `reports/evidence/v7-perf-targets-2026-12-22.json` under `metrics.*.samplesMs` / `metrics.persistedStopBarrier.perSample`.

Discarded warm-ups (not in the statistics): 3 composer sends; 1 cold-context load. Because `n=12`, its nearest-rank p95 is the maximum by construction; that is conservative, not an outlier-trimmed claim.

### 2.1 Warm interaction feedback — exact boundary

- 3 discarded warm-up sends, then **20 measured sends** in the same already-loaded page/conversation (same fixture, same runtime; prompts `V7 perf measured 01…20 <nonce>`).
- Start: capture-phase `document click` listener records `performance.now()` for the real Playwright click on `#v3-send` (set immediately before the click). End: first `requestAnimationFrame` poll at which the exact just-sent text is present in a laid-out `.message.user .bubble-user` inside `#v3-view`.
- This includes `sendPrompt()`: `POST /api/v1/prompts`, conversation navigation, `loadChat()` fetch and `renderChat()` innerHTML update.
- It excludes compositor/GPU/presentation latency after that frame and any physical display latency. It is a DOM-visible feedback measure, **not** an input-to-photon measurement.
- Sample array: `[32, 33.5, 32.7, 33, 32.6, 32.1, 34.3, 32, 33.3, 33.7, 34.8, 32.1, 34.8, 34.1, 35, 33.9, 36, 32.9, 33, 34.4]` ms.
- Validity: all 23 composer sends (3 warm-up + 20 measured) created exactly one prompt row each — 23 `prompt_runs`, all `queued`; the scheduler is not started. No send was dropped or duplicated.

### 2.2 Cold composer — exact boundary and what is “cold”

- **12 measured loads**, plus 1 discarded warm-up load. Each measured load uses a **new browser context** with `storageState: { cookies: <signed-in session cookies from the first context>, origins: [] }` — the signed-in session cookie is the only copied state; HTTP cache, localStorage and JS realm are fresh.
- Start: Node test clock immediately **before** `page.goto(signed-in /v3?...&experience=chat&view=chat&projectId=…, { waitUntil: 'commit' })`. End: `composerReady` predicate passes: `#v3-input` visible and enabled, `#v3-send` visible and enabled, `#v3-project-select` value equals the explicit projectId, the signed-in owner name is rendered in `#v3-account-button`, and `#v3-view .chat-shell` exists.
- It does **not** wait for the window `load` event, images, fonts or networkidle — the target is a usable composer, not an idle page. In practice all 12 were already at `document.readyState === 'complete'` when the predicate ran.
- Fresh-load evidence (each sample, `metrics.coldComposer.perSample`): a real `navigate` Navigation Timing entry, ~38 KB document, 22–23 resources, ~2.56 MB transferred, `/v3/client.js` 1,792,300 bytes transferred, navigation duration 49.3–72.2 ms. So these are real full boots, not a cached page reuse.
- `coldUsabilityProbe` on the final cold page: after its timing ended, the test typed a probe into `#v3-input`, clicked `#v3-send`, and saw the bubble appear. `typed/clicked/bubbleVisible: true` — “usable” is not merely a visibility claim.
- What is **not** cold: the Chromium process and the local runtime are already warm; this is not OS-level cold start, first-ever app launch, a low-end device, or an empty-history 10,000-message conversation. The cold URL has no conversationId (empty conversation) in one workspace/project; the warm loop grew its separate conversation to 23 prompts.
- Sample array: `[98.978, 110.35, 120.716, 125.865, 104.712, 113.639, 118.714, 111.559, 111.815, 109.492, 100.646, 100.277]` ms.

### 2.3 Persisted stop barrier — host receipt only; separate from network/remote cancellation

- 12 real **signed-in browser-origin** `POST /api/v1/emergency/stops` requests: `control: 'pause_workspace'`, `scope: 'workspace'`, `scopeId: <temp workspace>`, unique idempotency key + a test-only `x-v7-perf-sample` header for host-side correlation. Every response was HTTP **201**, `status: 'confirmed'` (no in-flight runs; the scheduler is not started).
- Host receipt boundary: **Hono `app.fetch` entry** for the stop POST (after Node HTTP parsing). This is an application-layer receipt, not TCP arrival and not a UI click timestamp. Test-only instrumentation wraps `runtime.app.fetch` and `runtime.emergencyControl.requestStop`; no product code changed.
- Barrier boundary: `EmergencyControlService.requestStop()` returned after `#transaction()` executed `COMMIT`. In that same transaction the service inserts `emergency_stops` (`requested`/immediate `confirmed`), its `emergency_freeze_scopes` row and events/effects. The measured sample is `serviceEndAt − receiptAt` on the Node `performance.now()` clock.
- Durable-state verification after every sample with a **second `DatabaseSync` connection**: the `emergency_stops` row and the `workspace:<ws>` `emergency_freeze_scopes` row are visible; and a real `UPDATE prompt_runs SET status='running' WHERE id=<queued prompt>` is rejected with **`emergency dispatch frozen`** (the SQLite trigger from the committed stop), leaving the queued prompt unchanged. This happened on all 12 samples and all 12 `barrierBlockedDispatch: true`.
- Between samples the test called the real resume route; every stop reached `resumed`, and after the loop `activeStopsAfterLoop: 0`. A final `BEGIN IMMEDIATE; UPDATE …; ROLLBACK` probe succeeded after resume (freeze lifted; no mutation was committed).
- Conservative upper bounds, recorded separately: host receipt → response produced **p95 2.462 ms** (max 2.462); host receipt → second-connection DB visibility **p95 3.886 ms** (max 3.886).
- Separate browser-observed loopback round-trip (fetch start → response JSON parsed): **p95 3.6 ms** (max 3.6). This is loopback, **not** network/remote cancellation latency and must not be read as one.
- **Not measured here:** network cancellation latency, remote/takeover/device cancellation latency. No number above is a remote-cancellation claim.
- Sample array: `[2.374, 1.162, 1.208, 1.081, 1.002, 1.137, 1.033, 1.145, 1.091, 1.126, 1.084, 1.115]` ms.

## 3. Fixture and isolation (synthetic only)

- **Runtime:** real `createApp({ dbPath: <temp sqlite file>, dataDir: <temp>, autoStartScheduler: false, authTestIdp: <loopback idp>, proactiveScanIntervalMs: 0, scheduleTickMs: 0, v7WatchdogTickMs: 0 })`; real `@hono/node-server` `serve` on a dynamic loopback port `127.0.0.1`; temp SQLite file through all migrations; temp `dataDir`; a minimal synthetic update install root.
- **No scheduler / no provider / no model / no external network.** `runtime.scheduler.started === false`; 23 queued prompt rows are never claimed. No real owner profile, credential, Keychain, vendor call or owner data is touched.
- **Auth:** `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`, a loopback test identity provider (synthetic client id/secret + synthetic owner `V7 Perf Targets Live E2E Owner <v7-perf-owner@example.invalid>`). Sign-in goes through the real `/v3` sign-in button → loopback IdP → callback, then `/api/v1/auth/status` reports `configured:true, signedIn:true`. `AccountMigrationService` links the synthetic subject in the temp DB (same helper as the other signed-in live probes).
- **Content created through real routes/UI:** 1 workspace (bootstrap), 1 project via signed-in `POST /api/v1/projects`; 23 prompt rows from the composer; **all** prompt text, workspace/project names and stop reasons are synthetic strings. No fake latency numbers: every reported number comes from `performance.now()` at the boundary documented above and is stored in the committed evidence JSON.
- **Health:** 0 page errors, 0 console errors, 0 HTTP >= 400 responses, 0 failed requests across the run (asserted; recorded as `errors` / `errorCounts`).
- **Cleanup:** browser closed, HTTP server closed, runtime DB closed; temp root `mkdtempSync(join(os.tmpdir(), 'shall-v7-perf-targets-'))` removed (`cleanup.tempRootRemoved: true`); SHALL_* env restored in `finally`. Evidence run: `metrics.*`, `fixture`, `cleanup` in `reports/evidence/v7-perf-targets-2026-12-22.json`.

### Optional memory / page context (not targets)

Node RSS checkpoints: 176.5 MB after createApp → 236.7 MB after signed-in boot → 251.7 MB after warm sends → 270.6 MB after cold loads → 274.0 MB after stop samples (single-run context only; not a leak proof). CDP page snapshot: JS heap 13.7 MB / 8,039 nodes after initial boot; 16.5 MB / 64,703 nodes after the 23 sends (the conversation list is in the same page); 7.7 MB / 8,698 nodes after cold contexts (fresh-context measurements are separate realms and their heaps were closed with their contexts); 11.8 MB / 8,698 nodes after stops. Chromium peak memory, CPU, battery and streaming responsiveness were not measured.

## 4. Run and verify

```bash
cd .worktrees/worker-237-perf-targets

# committed evidence run — expected: 1 pass, 0 fail, 0 skipped (~7.3 s)
SHALL_V7_PERF_TARGETS_E2=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v7-perf-targets.test.js

# default (flag absent) — expected: 1 skipped, writes nothing
node --test --test-reporter=spec apps/local-runtime/test/v7-perf-targets.test.js

# full local-runtime suite (new test counts as skipped)
(cd apps/local-runtime && npm test)
```

| Run | Result |
|---|---|
| opt-in committed evidence run (final test) | **1 pass, 0 fail, 0 skipped**; test 7,254.75 ms; process 7,443.60 ms |
| default (env absent) | **skipped 1, pass 0, fail 0** (≈46 ms); evidence file untouched |
| full `apps/local-runtime` suite (final test) | **1,189 tests: 1,150 pass, 0 fail, 39 skipped**; 73.61 s (an earlier run of the same tree took 56.86 s); includes this new test as skipped |

> The full suite has a pre-existing side effect: it rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json`. That unrelated file was restored with `git checkout --` and is not part of this change. The only intended new files are the three listed in §1.

The opt-in test writes its evidence to `reports/evidence/v7-perf-targets-2026-12-22.json` by default; `SHALL_V7_PERF_TARGETS_E2_EVIDENCE=/tmp/x.json` overrides the path. It fails (does not silently pass) if any p95 exceeds its target, sample minima are not met, a page error/request failure occurs, a stop response is not 201, the committed rows are missing, or the dispatch trigger does not block.

## 5. Verdicts and limits

- **Measured on this fixture/host only:** warm p95 **35.0 ms ≤ 200 ms**; cold composer p95 **125.865 ms ≤ 5000 ms**; persisted stop barrier p95 **2.374 ms ≤ 1000 ms**. These are observations from one run on an Apple M5 Pro with a warm runtime and loopback HTTP, not projections to slower machines or real network paths.
- **Not claimed:** baseline-vs-candidate comparison on the same hardware/fixture (no baseline build was run), CPU/battery/GPU/streaming/failure-rate, provider outages, disk pressure, large-queue/10,000-message browser rendering, mobile/physical-device, accessibility, recovery, permission isolation, clean install/upgrade. Those E3 items remain for their owning workstreams.
- **Remote/network cancellation latency is separate and unmeasured.** The 3.6 ms browser loopback round-trip and 2.374 ms persisted barrier are not remote cancellation numbers.
- **14-day qualification log remains Pending (0 elapsed days recorded here).** A usable internal candidate is not full V7.0 acceptance. No target is claimed beyond the three measured p95 rows above.
- The evidence was produced at base `4ed7b05` with only the new workstream files present (JSON `git.head: 4ed7b05…`, `dirty: 2`). The branch commit adds these three files only; no product code was modified.
