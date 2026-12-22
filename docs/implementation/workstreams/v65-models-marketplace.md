# V6.5 Settings → Models — installed-model detection, persisted enable/disable, curated marketplace with real installer jobs

**Status:** BUILT · VM_TESTED (13 Node unit/VM tests on the real `v3-client.js` with mocked fetch) · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + gated loopback IdP) — **not merged, not pushed**.
**Worker:** w205-models-marketplace · **Branch:** `swarm/v65-models-marketplace` · **Base:** `c32f7a83c3e98198595f30a6acd1749e0b65c9d6` · **Worktree:** `.worktrees/worker-205-models-marketplace` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-models-marketplace` (this subagent session has no timeline_* tool; the lead updates the tree from this report).
**Final SHA:** branch HEAD of `swarm/v65-models-marketplace` (reported in the completion message).

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/modelMarketplace.js` | NEW (602 lines): curated offline catalog, hardware fit heuristic, installed detection/upsert, lifecycle toggle, allowlist-only installer job runner, runtime probe |
| `apps/local-runtime/src/app.js` | +72/−1: createApp seams (`modelInstallerSpawn`, `modelMarketplaceHardware`), 4 new `/api/v1/settings/models*` routes, legacy `/api/v1/models/sync-local` now delegates to the shared safe sync (preserves `disabled`) |
| `apps/local-runtime/src/v3-client.js` | +423/−7: Settings → Models card (runtime banner, installed list with role=switch, marketplace search/filter/cards, install job polling), auto-load on Settings open/gear open, delegated click/input/change handlers, `refreshModelOptions` now lists only active/qualified local models, local-models search keywords widened |
| `apps/local-runtime/src/v3-style.css` | +45: Models card, runtime states, installed rows, marketplace cards, fit hints, progress bar — theme tokens only, no fixed hex, no external assets, ≤620px responsive |
| `apps/local-runtime/test/v65-models-marketplace.test.js` | NEW (13 tests): 7 backend/module + 1 auth test (temp SQLite file, fake Ollama runtime, fake installer spawn, real gated loopback IdP) + 2 static contract tests + 3 Node VM tests of the real client source |
| `apps/local-runtime/test/v65-models-live-e2e.test.js` | NEW: opt-in (`SHALL_V65_MODELS_MARKETPLACE_E2E=1`) signed-in Chromium E2E; 5 screenshots + evidence JSON |
| `reports/evidence/v65-models-marketplace-live-e2e.json` | Live E2E evidence produced by the opt-in run |
| `reports/screenshots/v65-models-marketplace-*.png` | 5 live screenshots (4 desktop 1440×900 + 1 mobile 390×844) |
| `docs/implementation/workstreams/v65-models-marketplace.md` | This handoff |

**No migration.** The `models` table from migration `0001_init.sql` already has everything needed (`lifecycle` CHECK includes `active`, `qualified`, `disabled`; `UNIQUE(source, identifier)`). No migration files edited or added. No other worker's files touched; only the four shared-scope files named by the assignment were edited.

---

## 1. Executive summary

- **Settings → Models** (kept in the canonical `data-settings-section="local-models"` card and still searchable as "Local models"; card heading is now "Models") auto-detects installed Ollama models via the existing `createApp({ ollamaRuntime })` seam. Opening Settings (navigation → Settings) and the gear re-open path fire `GET /api/v1/settings/models` (tracked in the E2E as `openApiCalls: ["GET /api/v1/settings/models"]`). There is also a manual **Auto-detect installed models** button (`#v3-sync-local-models`, `data-models-refresh`) that POSTs `/api/v1/settings/models/sync`.
- **Detection** calls only the existing runtime seam (`health` → `listInstalledModels` → `runningModels`) and upserts each installed name into the canonical `models` table as `source='ollama'`, `publisher='local'`. New rows start `active`; **existing rows are never rewritten** — an explicit `disabled` (or `qualified`, `discovered`, …) survives every auto-detect and both sync routes. This fixes the old `/api/v1/models/sync-local` bug that re-enabled disabled rows.
- **Honest states:** runtime running → green “Ollama running” banner with version + count + check time; offline/unreachable/unavailable → orange banner + no installed rows claimed + no toggle offered (fail closed); loading → status text; fetch error → `role="alert"` with the message and Retry. No runtime, no Ollama list or any benchmark claim is fabricated.
- **Installed rows** show each model name, Enabled/Disabled badge, a **real `role="switch"`** (`aria-checked`, `aria-label="Disable|Enable <name>"`), a **● Loaded in Ollama** running badge when the runtime's running list includes it, plus size, quantization, digest (short text + full title) and modified time when the runtime reports them. Rows exist for every installed model, including non-curated names (e.g. `custom-local:7b`); those are togglable as installed models but never appear in the marketplace.
- **Toggling** is `POST /api/v1/settings/models/:name/toggle` (URL-encoded name, colon and slash encoded names both work). Server verifies the name is in the local `models` catalog **and** in Ollama's current installed list, then flips `active|qualified → disabled` or `disabled → active`. Never optimistic: after the POST the client re-reads `GET /api/v1/settings/models` and `GET /api/v1/models`. Unknown / fake / catalog-only-not-installed / non-toggleable lifecycle rows are refused with 404/409 and no DB write; runtime failures fail closed (502/503).
- **Chat selector:** `refreshModelOptions()` now filters local (`source === 'ollama'`) models to `lifecycle IN (active, qualified)`; disabled models disappear from `#v3-model` and a saved model id no longer in the options falls back to AUTO. **Invocation** already had the same active/qualified check at the prompt route; the E2E proves a disabled id returns `400 model/unsupported` and enabling re-admits it (selector option returns). `GET /api/v1/models` itself is unchanged (still lists every catalog row with lifecycle), so existing consumers are not broken.
- **Marketplace** is a **curated offline allowlist** of 10 Ollama-library names with label, description, kind/params, license, approximate download size, approximate RAM + free-disk requirement, and a hardware-fit hint derived from real `os.totalmem()/os.freemem()` and `fs.statfsSync(<dataDir>)` free blocks (injected/hardware facts seam for deterministic tests). Installed entries are marked `Installed` / `Installed · disabled` and have no install button. Search is token-AND over name/display/description/tags; filter supports All / Chat / Embedding / Likely-or-tight fit / Not installed. Copy states clearly: **“Curated offline catalog”**, sizes and fit **approximate**, not live registry metadata or a benchmark; fit is `likely` / `tight` / `insufficient` / `unknown`.
- **Install** is only `POST /api/v1/settings/models/install { name }`, and only for a name in the fixed allowlist. It starts the real `ollama pull <name>` through `createApp({ modelInstallerSpawn })` (default: child_process spawn, `OLLAMA_BIN`, `OLLAMA_ENV`), using the **same in-memory `installJobs` map** as the legacy HuggingFace installer, so the existing `GET /api/v1/models/install/:jobId` route polls curated jobs too. Duplicate running install → `409` with the existing `jobId` (client resumes polling it); non-allowlisted/empty/malformed names → `400` and **no spawn**; no `hf.co/...` path is ever constructed for curated installs. Progress is parsed from the real child stdout/stderr `%` chunks; completion (`close 0`) → `done/100`, client refreshes the installed list and chat selector (auto-refresh); failure → `failed` with a **safe** message (`Ollama pull failed (exit N).` / `The Ollama installer could not be started.`), raw stderr/paths stay only in the bounded job tail on the legacy poll route and are never rendered in Settings.
- **Auth:** the new routes are not public; they rely on the existing auth gate. With auth configured: no session → `401 auth/not-signed-in`; signed-in non-owner → `403 authz/route-not-wired` (instance-owner-only default deny, same as other instance-level catalog state); owner session → allowed. Cross-site POST refused by the existing origin/cross-site fence; caller-supplied identity headers rejected. All of this is tested with the real gated loopback IdP + real session cookies and temp SQLite.
- **Layout/themes:** w202 grouped Settings sidebar, live settings search, card grid and theme tokens are intact. Canonical 15 `data-settings-section` cards (local-models still one of them), sidebar nav has 20 entries, Settings search pinned results (`logo motion` → appearance only, `concurrency` → 0 hits) unchanged. New keywords make “marketplace”, “auto-detect”, “تعطيل” etc. find Local models.

---

## 2. API contract (new, additive)

All routes are same-origin local API routes behind the existing auth gate and loopback/host/origin/SHALL_API_TOKEN fences. `name` is the Ollama identifier (e.g. `qwen2.5:0.5b`); the client always `encodeURIComponent`s it in the path.

### `GET /api/v1/settings/models`
Idempotent detection read (writes only the installed-model upsert into `models`). No installer is spawned; no Ollama model is loaded/removed.
Response `200`:
```json
{
  "runtime": { "ok": true, "runtimeStatus": "running", "version": "0.40.18", "endpoint": "http://127.0.0.1:11434",
               "modelsCount": 3, "checkedAt": "…", "error": null },
  "installed": [ { "id": "m_xxxxxxxx", "name": "qwen2.5:0.5b", "lifecycle": "active", "enabled": true,
                   "disabled": false, "toggleable": true, "running": true, "sizeBytes": 416284672,
                   "sizeLabel": "397 MB", "quantization": "Q4_K_M", "digest": "sha256:…",
                   "modifiedAt": "…", "family": "qwen2", "parameterSize": "494M" } ],
  "installedVerified": true,
  "marketplace": [ { "name": "qwen2.5:0.5b", "displayName": "Qwen2.5 0.5B", "kind": "chat", "params": "0.5B",
                     "license": "Apache-2.0", "description": "…", "tags": ["small","chat","fast","general"],
                     "sizeEstimateBytes": 416284672, "sizeLabel": "397 MB", "sizeEstimate": "approximate",
                     "requirements": { "ramBytes": 0, "diskBytes": 0, "ramLabel": "576 MB", "diskLabel": "525 MB", "note": "…approximate…" },
                     "curated": true, "installed": true, "catalogLifecycle": "active", "enabled": true,
                     "running": true, "lifecycle": "active", "installState": "idle", "jobId": null,
                     "fit": { "level": "likely", "label": "Likely fits (approximate)", "detail": "…", "approximate": true } } ],
  "hardware": { "totalMemBytes": 0, "freeMemBytes": 0, "freeDiskBytes": 0, "basis": "os.totalmem()/os.freemem() plus fs.statfsSync …", "approximate": true },
  "jobs": [ { "jobId": "inst_…", "name": "…", "status": "running|done|failed", "percent": 35,
              "error": null, "startedAt": "…", "finishedAt": null, "command": "ollama pull …" } ],
  "catalog": { "curated": true, "offline": true, "count": 10,
               "source": "Curated offline allowlist (no live registry lookup)",
               "sizeEstimatesApproximate": true, "note": "…estimate…" },
  "checkedAt": "…"
}
```
Offline: `runtime.ok=false` with `runtimeStatus` + `error {code,message}`; `installed: []`, `installedVerified: false`; marketplace still present with `installed:false` and fit labels (never claims installed). No runtime configured → `runtimeStatus: "unavailable"`.

### `POST /api/v1/settings/models/sync`
Body `{}` / ignored. Runs the same upsert from Ollama's installed list (preserving every existing lifecycle), then returns the full view above plus
`"sync": { "synced": 2, "inserted": 0, "updated": 2, "models": [active/qualified rows], "at": "…" }`.
`503 runtime/unavailable` when no runtime seam; runtime failures surface as an error JSON body. No spawn.

### `POST /api/v1/settings/models/:name/toggle`
Body `{}` / ignored. `200 → { ok:true, id, name, lifecycle:"disabled"|"active", enabled:boolean, disabled:boolean }`.
Errors: `400 models/invalid-name`; `404 models/not-found` (not in catalog — run detection first); `409 models/not-installed` (not in Ollama's live installed list); `409 models/lifecycle-not-toggleable` (e.g. `discovered`); `502` runtime error (`error.code` from runtime, e.g. `ollama/network`) without write; `503 runtime/unavailable`.
Only `active|qualified ⇄ disabled`. Does not touch marketplace-only or fake rows.

### `POST /api/v1/settings/models/install`
Body `{ name: "<allowlisted Ollama name>" }` (also accepts `identifier` alias for symmetry; same allowlist). `202 → { jobId, name, status:"running", command:"ollama pull <name>" }`.
Errors: `400 models/not-allowlisted` (no spawn); `409 models/install-running` with `jobId` of the running job (no spawn); `400 models/install-failed` when a spawn threw synchronously.
Progress/completion uses the existing **`GET /api/v1/models/install/:jobId`** → job object `{ id, jobId, name, identifier, source:"marketplace", allowlisted:true, command, status:"running"|"done"|"failed", percent, tail, startedAt, finishedAt, error }`. `percent` parsed from the real child's `NN%` chunks (monotonic max); `close 0 → done/100`; non-zero/exit error → `failed` with safe `error`. Polling is in-memory only (same as legacy jobs; lost on process restart).

### Unchanged but relevant
- `POST /api/v1/models/sync-local` — same response shape, now shares `syncInstalled()`; **no longer re-enables disabled rows** (existing tests still pass because their rows were active).
- `GET /api/v1/models` — unchanged full catalog list (lifecycle included). Client selector filters.
- `GET /api/v1/models/installed-local`, `/api/v1/runtime/ollama/*`, legacy `POST /api/v1/models/install` (HuggingFace `hf.co/<publisher>/<repo>` pattern) — untouched.

### `createApp` options added (test seams, additive)
- `modelInstallerSpawn = null` — spawn function `(bin, args, opts)` for the curated installer (default `child_process.spawn`). Tests inject a fake EventEmitter child; never a real download.
- `modelMarketplaceHardware = null` — function returning `{ totalMemBytes, freeMemBytes, freeDiskBytes }` for deterministic fit tests (default uses real `os.totalmem()/os.freemem()` + `fs.statfsSync(dataDir)`, falling back to `process.cwd()` / `/`).
- Existing `ollamaRuntime` option is used unchanged for `health/listInstalledModels/runningModels`.

---

## 3. Curated offline allowlist (10)

| Ollama name | Label | Kind / params | Approx size | License |
|---|---|---|---|---|
| `qwen2.5:0.5b` | Qwen2.5 0.5B | chat · 0.5B | 397 MB | Apache-2.0 |
| `qwen2.5:1.5b` | Qwen2.5 1.5B | chat · 1.5B | 986 MB | Apache-2.0 |
| `qwen3:0.6b` | Qwen3 0.6B | chat · 0.6B | 523 MB | Apache-2.0 |
| `llama3.2:1b` | Llama 3.2 1B | chat · 1B | 1.3 GB | Llama 3.2 Community License |
| `gemma3:270m` | Gemma 3 270M | chat · 270M | 292 MB | Gemma Terms of Use |
| `gemma3:1b` | Gemma 3 1B | chat · 1B | 815 MB | Gemma Terms of Use |
| `phi3:mini` | Phi-3 Mini | chat · 3.8B | 2.2 GB | MIT |
| `deepseek-r1:1.5b` | DeepSeek-R1 Distill 1.5B | chat · 1.5B | 1.1 GB | MIT |
| `mistral:7b` | Mistral 7B | chat · 7B | 4.1 GB | Apache-2.0 |
| `nomic-embed-text` | Nomic Embed Text | embedding · 137M | 274 MB | Apache-2.0 |

Sizes are **rounded estimates for the default Ollama tag** (not fetched from a registry, may drift when Ollama updates a tag). `requirements.ramBytes = ceil((size × 1.35), 64 MiB)` and `diskBytes = size + 128 MiB`; copy explicitly labels both approximate. Hardware fit: `insufficient` when total RAM < ramBytes or free disk < diskBytes; `tight` when within 1.5× headroom; `likely` otherwise; `unknown` when memory or free-disk facts are unavailable. Exact names are matched case-sensitively (`QWEN2.5:0.5B` is not allowlisted).

---

## 4. Tests & verification (all run in this worktree)

```
node --test --test-reporter=spec apps/local-runtime/test/v65-models-marketplace.test.js
# 13 tests · 13 pass · 0 fail · ~6 s

npm test --workspace @shall/local-runtime
# tests 1067 · pass 1037 · fail 0 · skipped 30 (all pre-existing opt-in live/E2E tests) · ~57 s

npm test            # root workspaces
# EXIT 0; local-runtime as above; other workspaces incl. remote-relay 26/26 pass

npm run secret-scan
# secret scan passed: 1190 tracked text files, 0 findings (current tree only)
```

Default Node test file breakdown (`v65-models-marketplace.test.js`, **no network, no real Ollama, no real spawn** — all runtime/installer/hardware through the createApp seams):
1. Curated catalog pure helpers: exact 10-name allowlist, case-sensitive/traversal rejection, approximate labels, fit levels (likely / tight / insufficient / unknown), formatting, no fetch/hf.co in module.
2. Temp-SQLite `GET /api/v1/settings/models`: auto-detect from fake runtime; upsert 3 rows; running/size/quantization/digest; curated-only marketplace; hardware facts; legacy `/api/v1/models` unchanged; idempotent; zero spawns.
3. Offline/unreachable runtime: honest banner data, no installed claims, toggle fails closed (502, lifecycle unchanged), sync error, zero spawns.
4. Toggle lifecycle: active → disabled → `POST /api/v1/prompts` with the model id returns `400 model/unsupported` (no substitution) → settings sync + legacy sync-local both preserve disabled → new model inserts active while disabled stays disabled → re-enable → prompt accepted again (201).
5. Refusals: unknown (404, no row), curated-not-installed (404), stale/fake catalog row not in live list (409, unchanged), `discovered` lifecycle (409, unchanged), malformed name (400), runtime list error (502, unchanged), GET on toggle route is not a mutation.
6. Marketplace install: non-allowlisted/hf.co/traversal/unlisted/empty → 400 and zero spawns; allowlist → 202 + one spawn with `['pull','qwen2.5:0.5b']` (no hf.co), duplicate → 409 same jobId, progress 12% → 45% via the existing poll route + settings `jobs`/installState running, completion → done/100, next GET installs active row, disabled state untouched.
7. Safe failure: raw stderr secret/path never in job.error or settings jobs view; retry allowed (new job); child `error` and synchronous spawn throw become safe failed jobs; unknown job 404. (The legacy HF install route is asserted statically only — it still uses the real spawn and is ***not*** invoked in tests.)
8. Static legacy route contract assertions (routes + hf.co installer untouched).
9. Auth with real gated loopback IdP + real cookie sessions + temp SQLite: 401 signed-out on all new routes; owner 200/200 toggle/202 install; second signed-in account gets 403 `authz/route-not-wired` on GET/sync/toggle/install and legacy sync-local + `/api/v1/models`; forged body owner fields/headers/foreign Origin refused; zero spawns; owner disabled state unchanged; owner install accepted.
10–12. Node VM of the real `v3-client.js` (module imports stripped, mocked fetch only): loading/running/offline/error states; 15 canonical settings sections + local-models once; search keywords (EN/AR) + pinned legacy search results; toggle POST path + re-read + selector exclude/re-admit + saved disabled id falls back to AUTO + unknown/non-toggleable no request + failed toggle message; marketplace search/filter, install POST → progressbar aria-valuenow 10% → done → auto-refresh GETs → installed row; safe failure + Retry; 409 jobId follow polling; HTML-escaped error.
13. Static contract: new routes/seams present, auto-load wiring, selector lifecycle filter, CSS token-only/no-hex/no-url/mobile rules, new paths not in public auth sets.

### Opt-in live Chromium E2E

```
SHALL_V65_MODELS_MARKETPLACE_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V65_MODELS_MARKETPLACE_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V65_MODELS_MARKETPLACE_E2E_EVIDENCE=reports/evidence/v65-models-marketplace-live-e2e.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-models-live-e2e.test.js
# 1 test · pass 1 · fail 0 · ~8 s test body (~13 s total)
```
Environment: temp SQLite file + temp data dir + dynamic loopback port; real auth gate (`SHALL_AUTH_TEST_IDP=1` + `SHALL_AUTH_TEST_DATA=1`) with the gated loopback IdP and real signed-in cookie session; real `/v3` client in headless Chromium; `createApp({ ollamaRuntime: fakeMutableRuntime, modelInstallerSpawn: fakeSpawnChild })` — no real Ollama daemon and **no real download**.

Evidence (`reports/evidence/v65-models-marketplace-live-e2e.json`, `ok:true`): 
- open Settings → auto `GET /api/v1/settings/models`; banner “Ollama running v0.40.18 · 2 installed model(s) detected”; installed rows for qwen2.5:0.5b + nomic-embed-text; running badge; `Q4_K_M` + digest text; 10 marketplace cards; 15 canonical settings sections / 1 local-models card.
- Disable switch → `aria-checked=false`, lifecycle `disabled`, selector excludes the model id, prompt invocation returns `400 model/unsupported`; enable → `aria-checked=true`, lifecycle `active`, selector re-admits. Refresh/auto-detect button preserves disabled (toggle off → click Auto-detect → still off → toggle on).
- Search “embed” → 1 card (`nomic-embed-text`); filter embedding → 1; chat → 9; all → 10.
- Install qwen3:0.6b → fake spawn `['pull','qwen3:0.6b']` (no hf.co), progressbar observed at 35%, duplicate API call → 409 with same jobId (no extra spawn), non-allowlisted `hf.co/evil/not-curated:latest` → 400 (no spawn); closing fake child 0 → installed row appears, marketplace state installed, installed list auto-refreshed (poll count recorded).
- Failure path gemma3:270m: fake stderr contains `/Users/private/secret-token-xyz`, close 2 → UI shows `Install failed: Ollama pull failed (exit 2).`; raw stderr never rendered or returned in settings jobs.
- Mobile 390×844: `docScrollWidth=390`, body 390, models card 366 wide, nav toggle visible; 5 screenshots saved.
- Error hygiene: only baseline `GET /api/v1/updates/status` 503 (pre-existing Settings updates refresh) plus exactly 3 intentional 4xx probes (400 prompts, 409 duplicate install, 400 non-allowlisted install) were allowed; no page errors, no failed requests, no unexpected console/server errors.

Screenshots produced (1440×900 unless noted):
- `reports/screenshots/v65-models-marketplace-desktop-installed.png`
- `reports/screenshots/v65-models-marketplace-desktop-disabled.png`
- `reports/screenshots/v65-models-marketplace-desktop-installed-qwen3.png`
- `reports/screenshots/v65-models-marketplace-desktop-install-failure.png`
- `reports/screenshots/v65-models-marketplace-mobile.png` (390×844)

---

## 5. Limits / caveats

- **Ollama is stubbed in tests.** Production uses the injected/default `createOllamaRuntimeClient` (`SHALL_OLLAMA_URL` loopback) for detection and the real `ollama pull` CLI (via `OLLAMA_BIN`/`OLLAMA_ENV`) for install. No real model was downloaded or loaded during this work; the opt-in E2E uses the documented public seams.
- **Sizes/licenses are curated approximations**, not a live registry. They may drift; copy says “estimate”/“approximate”. Hardware fit is a simple total-RAM / free-disk heuristic (no benchmark, no model-run memory measurement); free disk is checked on the runtime data directory's filesystem.
- **Install jobs are in-memory**, same as the legacy installer: a process restart loses job progress (poll returns 404); completion is detected by the client polling while the page is open (re-opening the page resumes polling if the settings view reports `installState:"running"`). No cancel/uninstall route is added (out of scope; existing `/runtime/ollama/remove` untouched).
- **Owner-only**: new routes rely on the existing instance-owner default-deny gate (non-owner 403). There is no per-account/per-workspace model catalog scoping — the `models` table has no account scope column and the UI hides controls for confirmed non-owners (`ownerOnlyUiAllowed`).
- **Toggle lifecycle mapping**: `qualified` is treated as enabled like `active`; a model in `qualified` that is toggled off then on becomes `active` (the previous enabled sub-state is not remembered). Models in other lifecycles are not toggleable (409).
- **Detection does not delete** catalog rows when Ollama no longer lists a model; it only upserts. Stale rows are never togglable (live-list check) and are not shown in the installed list. No automatic disable of removed models.
- **Only the new settings routes use the injectable `modelInstallerSpawn`.** The pre-existing legacy `POST /api/v1/models/install` (HuggingFace `hf.co`) still calls child_process.spawn directly and was left untouched; default tests do not invoke it.
- **Test suite run side effect**: a full `npm test` modifies `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that unrelated change was reverted and is not committed. No other test-generated changes remain.
- Headless Chromium + viewport emulation only; no physical phone/screen-reader/native-webview pass. No pixel-diff baseline is claimed.
- No live Ollama/runtime/daemon test was possible/appropriate in this worker session; the opt-in Chromium E2E injects the runtime and installer seams explicitly (badged as such in evidence `limits`).
