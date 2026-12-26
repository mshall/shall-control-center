# W850 — Storage admission UI: live default route + real statfs evidence

**Status:** BUILT · LIVE-LOCAL REAL DEFAULT-ROUTE EVIDENCED — local-only; not merged.
**Task:** `STORAGE-ADMISSION-UI-LIVE-REAL` P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w850-storage-live-real` ·
**Branch:** `swarm/storage-admission-ui-live-real-statfs` ·
**Base HEAD:** `437ac70538c09d1d4de0fd290a07c91e93305117` (verified) · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/origin/gh, no Kiorly, zero spend/credentials/external
network; temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port +
loopback Chromium only; no full L4; no pins/R01 edits; **no product-code edits**.

This closes the W847 residual: W847's live Chromium smoke reached the real W845 route but
injected trusted server-owned synthetic `storageAdmissionSnapshot` / `storageAdmissionInventory`
seams and used its `critical` state for deterministic UI evidence. W850 drives the **real
default W845 route** with the **shipped default policy file** and a **real `fs.statfsSync`**
read of the temp runtime dataDir, with **no `storageAdmission*` option** and **no Playwright
route** for the storage admission path. Everything else (real createApp runtime, temp file
SQLite, temp dataDir, loopback test IdP signed-in owner, Chromium) follows W846.

## 1. What landed (new tests/evidence/docs only)

- `apps/local-runtime/test/w850-storage-admission-ui-live-real-e2e.test.js` — new opt-in live
  Chromium suite, **2 tests**: (1) main real-default-route run (UI vs real view, real statfs
  evidence, deep-equal owner probe, explicit dry-run, Refresh click/Enter, >16 s idle, AR/RTL,
  mobile 390, owner gates) and (2) a separate server-level 404 negative control with Refresh
  recovery. Default is skipped unless
  `SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E=1` (and Playwright is resolvable).
- `reports/evidence/storage-admission-ui-live-real-r244/` — new evidence: `live-smoke.json`,
  `negative-control-404.json`, five screenshots, `README.md`.
- this document.
- **No** `app.js`, `storageAdmissionApi.js`, `v3-client.js`, `v3-style.css`, helpReviewApi,
  package script, pins, R01 or other product edits. No changes to W847/W845 tests.

## 2. Real vs synthetic (trust boundary)

| Piece | W850 main run |
|---|---|
| Runtime | real `createApp` with temp file SQLite (`w850-live.db`), fresh temp `dataDir`, `autoStartScheduler:false` |
| Auth | loopback test IdP (Google-shaped), browser sign-in as instance owner; `runtime.bootstrap.owner` linked by the real AccountMigrationService |
| `createApp` options | only `dbPath`, `dataDir`, `autoStartScheduler`, `authTestIdp`, `v7Now`. `appOptionsKeys` recorded; **zero `storageAdmission*` keys** |
| Policy | shipped `scripts/local/vanthor-storage-policy.json` (7,875 B, sha256 `4fcc41bd631adb5199092d2e4d2152d648a1dd929cb23a201cedb223176b9ac1`), default device `device-a-m5-local`, 11 categories in policy order |
| Snapshot | real `fs.statfsSync(runtimeDataDir)`; no `storageAdmissionSnapshot` / `VolumePath` override; `source:'fs.statfs'`, `path` = temp dataDir |
| Inventory | absent by default (no `storageAdmissionInventory`); real response `supplied:false`, `measuredCategories:0`, all 11 categories `usedBytes:null`/`unmeasured` |
| Clock | fixed trusted server `v7Now` `2026-12-26T12:00:00.000Z` (same idea as W846) so `generatedAt`/`capturedAt` are deterministic; statfs values are **not** frozen |
| Synthetic data | one project row in the temp SQLite DB (`p_w850_live_storage_main`) for the Settings URL; no real storage content is read/written and no cleanup/apply/deletion is invoked |
| Browser | real headless Chromium 161.0.8219.4; 1440×900 and 390×844 viewport emulation; **no `page.route` for the admission path** |

Observations are non-invasive:

- `runtime.app.fetch` is wrapped to record request (method, path, query, origin, session cookie,
  accept, probe header) and response (status, `cache-control`, content type, bytes, sha256) at
  the server fetch boundary. It does **not** fulfil or alter any storage response.
- `fs.statfsSync` (the default import object method used by `storageAdmissionApi.js`) is
  wrapped to **record** its raw result when called with the runtime dataDir; it returns the
  original result unchanged. This captures the exact raw statfs call the route used.
- Independent commands are also run on the same dataDir: a child `node -e fs.statfsSync(...)`
  before/after and `df -k <dataDir>`, plus a bounded exact-match sampler.
- A direct owner probe sends `x-w850-probe:1` so its server hit is distinguishable from page
  UI hits. All probe hits are in `serverHits` (18 in the final run) and excluded from UI counts.

The negative control is a **separate** temp runtime. Its observed server fetch wrapper answers
404 `w850/negative-control-404` for the admission path only (no Playwright route, no statfs);
then the simulation is disabled and the page's own Refresh reaches the real default route.

## 3. Main evidence (final run)

Command:

```bash
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E=1 \
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_SCREENSHOT_DIR=reports/evidence/storage-admission-ui-live-real-r244 \
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_EVIDENCE=reports/evidence/storage-admission-ui-live-real-r244/live-smoke.json \
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/storage-admission-ui-live-real-r244/negative-control-404.json \
node --test apps/local-runtime/test/w850-storage-admission-ui-live-real-e2e.test.js
```

Result **2 / 2 pass** (main 32,940 ms · negative 2,655 ms · file 35,742 ms).
Run window `2026-12-26T07:12:15.871Z` → `07:12:48.810Z`; base HEAD in evidence
`437ac70538c09d1d4de0fd290a07c91e93305117`.

### 3.1 Page GET == server hits

- **5** page storage requests == **5** server UI hits (`pageEqualsServerUi:true`);
  server hits total 23 = 5 UI + 18 probes. All 5 UI hits: `GET`, same-origin, session cookie
  present, `accept: application/json`, **200**, `cache-control: no-store`, content type JSON,
  and exactly **one** `fs.statfsSync(dataDir)` call.
- Query sequence: `''` (Settings open), `''` (Refresh click), `''` (Refresh Enter),
  `?category=kiorly&bytes=1024` (explicit dry-run), `''` (AR reload).
- First response: 6,722 bytes, sha256 `1e578dce8f168f38d008ce353a1e28e111c2a57d4b99c687bb1781d896d8a6a5`,
  `admission:null`, schema `shall.storageAdmission.v1`.

### 3.2 Real snapshot, policy and pressure

| Field | Route response | Check |
|---|---:|---|
| totalBytes | 994,610,155,520 | = raw `bsize*blocks` (4096 × 242,824,745) · `df -k` total ×1024 = same |
| freeBytes | 176,669,016,064 | = raw `bsize*bavail` (4096 × 43,132,084) exactly |
| usedBytes | 817,941,139,456 | = `total - free` exactly (not bfree-derived); raw values in evidence |
| usedRatio / freeRatio | 0.822374 / 0.177626 | = round6(used/total), round6(free/total) |
| capturedAt | fixed clock `2026-12-26T12:00:00.000Z` | fixed `v7Now`; snapshot source `fs.statfs`, path = temp dataDir |
| pressure | `ok`, reasons `[]`, budgetExceededBytes 0 | independently recomputed from snapshot + policy thresholds → exact equal |
| device | `device-a-m5-local`, budget 994,610,155,520, minFree 85,899,345,920, admissionBlockAtOrAbove `warn` | equals shipped policy; thresholds 6 keys (ratio thresholds null → UI "not set") |
| categories | 11, policy order (`kiorly`, `local-ai-models`, `ci`, `caches`, `worktrees`, `logs`, `downloads`, `app-backups`, `docker`, `chrome-clones`, `tmp-staging`) | ids/order equal policy; all `usedBytes:null`, `measured:false`, `status:'unmeasured'` |
| inventory | `supplied:false`, `capturedAt:null`, measuredCategories 0, categoryCount 11 | no default inventory; honest unmeasured |
| quotaTotals | categories 11, measuredCategories 0, usedBytes 0, capBytes 418,759,311,360, reservedBytes 185,757,335,552, overCap 0, reclaimable 0, overCapCategories `[]` | from real response; the 0 total is the sum over 0 measured categories (cap/reserved equal policy sums) |
| flags | `sideEffects:false`, `deletionPerformed:false`, `cleanupNotOffered:true`, `actionsAvailable:false`, `approvalToken:null`, `readOnly:true`, `dryRun:true`, `releaseClaim:false` | all asserted in response and in UI |
| notes / limitations | 3 / 6 | equal W845 contract arrays exactly in UI (English, `dir=auto`) |

Independent command samples after the page GET on the same dataDir: child-process statfs total
delta **0**, free delta **−45,056 B** (−11 blocks ×4096) vs response; `df -k` total delta 0,
Available delta −45,056 B, `/dev/disk3s5`, 82% capacity. Node and `df` agree on Available.
The bounded exact-match sampler (1,379 samples over 4,000 ms) did not hit the exact free
value (last 176,668,938,240 B, 77,824 B away) → recorded `matched:false`, never forced.
Pressure from the command sample is the same `ok` band. The **exact** check is against the
route's own raw statfs result captured by the non-invasive observation wrapper.
macOS `df -k`'s "Used" column differs from `fs.statfsSync` bfree-based used; the
statfs-consistent value is `total − Available` (recorded in `dfAfter.parsed`,
`dfUsedColumnDeltaBytes` in `deltasAfter`).

Timestamps: `capturedAt`/`generatedAt` are server fixed clock; the page's own "Last read by
this page" uses client `new Date()` and is not part of the response comparison.

### 3.3 Direct owner probe deep-equal

Because statfs is live, a sequential probe after the page response lands on a different
snapshot. A read-only owner probe loop (with `x-w850-probe:1`) therefore runs concurrently
with the page's own **Refresh click** GET. In the final run 16 probe responses were observed;
exactly one was JSON-deep-equal to the page Refresh response (6,722 bytes, sha256
`ca8d9b000cbc0afbeec966074cea53f04b6e1e693d157095bbf016efbbfeada0`, equal digest). All 16
probe responses saw the same live free-band in that window. Probes are not UI hits; UI count
stayed 2. Evidence: `checks.directOwnerProbe`, `checks.probeLoop`.

### 3.4 UI equals the real view (EN + AR)

- **EN:** DOM snapshot compared field-for-field with the real response: pressure level/label/
  reasons/budget; snapshot total/free/used/ratios/capturedAt (`dir=ltr`)/path/source; device
  budget/min-free/6 thresholds; quota totals; inventory; all **11** categories (label, status,
  used attribute/text, cap, reserved, reclaimable, remaining/over-cap text, protected tag,
  block level); **5** flags + copy; **3** notes; **6** limitations. Counts:
  `categoriesCompared 11, flagsCompared 5, thresholdsCompared 6, notesCompared 3,
  limitationsCompared 6, snapshotFieldsCompared 9`. No anchors, only Refresh + Check buttons.
  All 11 categories show `data-sa-cat-used="unmeasured"` (none `0`); `data-sa-qt-used` is the
  real `0` aggregate from the response.
- **AR:** `htmlDir:rtl`, section `lang:ar dir:rtl`, title `قبول التخزين`, pressure label
  `سليم`, Refresh `تحديث`, Check `فحص القبول (تجريبي)`, time value
  `2026-12-26T12:00:00.000Z` with `dir=ltr` (equal EN), path `dir=ltr`; categories ids/flags/
  numeric thresholds/budget/min-free/caps/reserved same as EN. AR was compared exactly to
  AR's own route response (same 11/5/6/3/6 counts). Live statfs moved between EN and AR:
  free 176,669,016,064 → 176,668,532,736 (−483,328 B), used +483,328 B; usedRatio stayed
  equal in this run. Those snapshot deltas are recorded in `checks.arabic` and are not a
  localization defect.

### 3.5 Explicit dry-run (actual backend verdict)

First policy category `kiorly` + `1024` bytes (select/type only → 0 GETs; Check → one GET
`?category=kiorly&bytes=1024`, 7,362 B, sha256
`2d1962e646e8b66cb3a23a6e0721480cf61abb1dae44edfa69f74569e5ac5366`):

- Actual response: `allowed:false`, `blocked:true`, `applied:false`,
  `categoryUsageMeasured:false`, `categoryUsedBytes:null`, `projectedCategoryBytes:null`,
  reasons `['category-usage-unmeasured','invalid-category-usage']`, pressure `ok`, cap
  193,273,528,320 B, minFree 85,899,345,920 B.
- Declared formulas checked: `projectedFreeBytes = snapshot.freeBytes − 1024`
  = 176,668,576,768; `projectedDeviceUsedBytes = snapshot.usedBytes + 1024`;
  `freeBytesAboveMinFreeFloor` = +90,769,230,848 B; `categoryCapHeadroomBytes` null;
  `deviceBudgetHeadroomBytes` 176,668,576,768.
- UI preview: `Blocked — dry-run only`; all `data-sa-*` attrs equal the response; reasons list
  exactly equals; `categoryUsed` attr empty/"unmeasured"; `categoryCapHeadroomBytes` "not
  reported"; signed positive headroom rendered `+90,769,230,848 B (~84.54 GiB)`; unmeasured
  note shown; status view remains. `applied:false`. No retry after 800 ms.

### 3.6 Flow, idle, Refresh, no polling/mutation

- Settings open → exactly **1** storage GET.
- **Idle 16,500 ms** (V7 15 s repaint) → still 1; view stays rendered with same total.
- **Refresh click** → 1 → 2 exactly one GET (query `''`), 900 ms idle after; sha
  `ca8d9b00…`.
- **Refresh Enter** (focused `sa-refresh`) → 2 → 3 exactly one GET, 900 ms idle; sha
  `9d030b4a…`.
- **Dry-run** explicit-only → one GET; AR reload → one additional GET (total **5**).
- 165 signed-in-window requests, **methods only GET**, 0 mutation requests; 5 page storage
  requests, only 1 with a query (dry-run). No polling.

### 3.7 Mobile, gates, errors

- **Mobile 390×844 (AR):** sectionScroll 0, docScroll 0, left 29 / right 361, Check visible
  38 px high, select/input width 332, KPI grid 2 columns, 11 categories.
- **Signed-in non-owner UI:** existing V7 owner-only block, **no** storage section, 0 storage
  page requests, 0 server hits added; direct route **403** `authz/route-not-wired`, no-store,
  no snapshot. **Signed-out UI:** sign-in landing, no section, 0 GETs; direct **401**
  `auth/not-signed-in`, no-store. No card is shown while blocked (as W847).
- **Errors:** `pageErrors:[]`, 0 storage-route HTTP errors, 0 unexpected server/console
  errors. Baseline recorded separately: `GET /api/v1/updates/status` 503 ×2 (server + console)
  and one `plugins/adapters/status` `net::ERR_ABORTED` navigation abort.
- **Negative control (`negative-control-404.json`):** separate runtime; observed server wrapper
  answers 404 for the first owner storage GET (session cookie, query `''`) → section-local
  error `HTTP 404 · w850/negative-control-404`, no view/categories, inside the V7 budget
  section, rest of the budget ledger rendered (11 sibling blocks), main "view present"
  assertion would fail. Simulation disabled → **Refresh** sends exactly one more GET to the
  real default route: **200**, 6,730 B, sha
  `b4b23bdabad9c8b1fa5a567434da6d59aa9b2e699e2b1e6ba68ed1eb8bb53b4b`, 1 statfs call, real
  snapshot path, 11 unmeasured categories, view repaired and matched its response.
  Console shows the intentional 404 + baseline 503 ×2; pageErrors `[]`.

## 4. Evidence index — `reports/evidence/storage-admission-ui-live-real-r244/`

| File | What it is |
|---|---|
| `README.md` | commands, real-vs-synthetic, numbers, digests, caveats |
| `live-smoke.json` | main machine-readable evidence (contract, statfs raw + commands, requests/serverHits, UI equality, checks, gates, errors) |
| `negative-control-404.json` | separate-runtime server-level 404 control + Refresh recovery |
| `desktop-1440-storage-admission-live-real-en.png` | real view EN 1440×900 |
| `desktop-1440-storage-admission-live-real-dry-run-en.png` | real dry-run blocked preview EN 1440×900 |
| `desktop-1440-storage-admission-live-real-ar.png` | real view Arabic RTL 1440×900 |
| `mobile-390-storage-admission-live-real-ar.png` | Arabic RTL 390×844 zero overflow |
| `desktop-1440-storage-admission-live-real-negative-404.png` | server-level 404 section-local error |

Main screenshot sha256: EN `d45b3e0a22721a71951aa1c16014243bc6de75259bacf216506142a1975038fb`;
dry-run `bb04456152916e610181995fac59494d4bef3d28c13868a4ab798641279bdd7c`; AR
`6e5153dd3d0cf2a2d790620d32ff8c51627e51c057f5a4e0b4415dca77298e37`; mobile
`a687f5ff1382505fba4b57ce685c685069267ceaf7bd27fd5095c5b7c4b1d49e`; negative 404
`11fe77057d36bba7186435ec32b90a33549907b948b399d8f662a58f186e967f`.

## 5. Verification run (local)

| Command | Result |
|---|---|
| new W850 live suite (env flags above) | **2 pass, 0 fail, 0 skipped** (main + negative) |
| default no-env W850 suite | 2 skipped (opt-in guard) |
| `node --test apps/local-runtime/test/w847-storage-admission-ui.test.js` | **20 pass, 0 fail** |
| `node --test apps/local-runtime/test/w845-storage-admission-api.test.js` | **16 pass, 0 fail** |
| `node --test apps/local-runtime/test/w847-storage-admission-ui.test.js apps/local-runtime/test/w845-storage-admission-api.test.js` | **36 pass, 0 fail** |
| `node --test apps/local-runtime/test/v7-controls-ui.test.js apps/local-runtime/test/v7-controls-live-e2e.test.js` | **8 tests: 7 pass, 1 skipped** (the opt-in V7 Controls live E2E is skipped without its own env flag; `v7-controls-ui.test.js` itself 7/7) |
| `node --check apps/local-runtime/test/w850-storage-admission-ui-live-real-e2e.test.js` | OK |
| `git diff --check` | clean |
| `node scripts/secret-scan.mjs` after staging | passed: **3815** tracked text files, **0 findings** (new files included) |

No pin/R01 tests were run as an acceptance gate here (no product file changed); no product
edits, so the W847 v3-client pin mismatch noted in W847 is unchanged and not touched.

## 6. Findings, limits and residual

- **No product bug found; no product edits.** The W847 UI contract held against the real
  default response; only the documented localization of static labels changed.
- Observation (not a defect): with default no-inventory the response sets
  `quotaTotals.usedBytes:0` (sum over 0 measured categories) while each category is
  `usedBytes:null`/`unmeasured`. The card displays the aggregate `0` from the response and
  never turns an unmeasured category into `0`. This is the W845 contract as shipped.
- Live statfs is point-in-time on a shared host volume: free/used move every few tens of ms,
  so the owner probe is taken concurrently with a page GET, and the AR reload snapshot bytes
  can differ from EN (deltas recorded). Time and all language-invariant policy/flag/cap values
  stay equal; AR is compared exactly to AR's own response.
- `df -k` "Used" differs from statfs used (macOS accounting); evidence records both the
  statfs-consistent `total − Available` and the raw route statfs call.
- The negative control is a server-level 404 via the observed fetch wrapper in a **separate**
  runtime (no Playwright route), followed by real-route Refresh recovery. A 503 runtime
  negative control was not run here; W847's unit/VM suite covers 503 config/snapshot UI states.
- Scope limits: temp runtime/temp dataDir, synthetic DB project only; snapshot is a read-only
  statfs of the runtime data volume on host APFS (temp under the OS temp dir); no real
  storage content is scanned, written or deleted; no cleanup/apply/deletion; no inventory
  scanner; no full L4; headless Chromium viewport emulation only (no physical device/screen
  reader claim); no production data, credentials, external network or provider call.
- No push/PR/fetch/gh, no merge; this branch is local-only for the Lead.
