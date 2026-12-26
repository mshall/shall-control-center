# W850 — Storage admission UI: real default-route live evidence (round 244)

Branch `swarm/storage-admission-ui-live-real-statfs` at base HEAD
`437ac70538c09d1d4de0fd290a07c91e93305117`. Collected 2026-12-26 (Asia/Dubai), local-only:
temp file SQLite + fresh temp dataDir + loopback test IdP + loopback Chromium. No production
data, credentials, provider call or external network.

**What this is:** the W847 "Storage admission" card inside Settings → V7 Controls → "Budget &
hard limits" rendered against the **real default W845 route**
(`GET /api/v1/v7/storage/admission`) in a real `createApp` runtime. The runtime was created
with the **shipped policy file** (`scripts/local/vanthor-storage-policy.json`, sha256
`4fcc41bd631adb5199092d2e4d2152d648a1dd929cb23a201cedb223176b9ac1`) and **real
`fs.statfsSync(dataDir)`** on the temp runtime data volume; **no `storageAdmission*` option was
passed** (`appOptionsKeys` = `dbPath`, `dataDir`, `autoStartScheduler`, `authTestIdp`, `v7Now`)
and **no Playwright route handles the storage admission path**. Page storage GETs are observed
at the server fetch boundary and equal the page requests (1:1).

**What is real vs synthetic:** the route, default policy, statfs snapshot, pressure/quota
computation, auth gates, browser and DOM are real. The only synthetic data is one project row
in the temp SQLite DB (used for the Settings URL project context) and a fixed server clock
(`v7Now = 2026-12-26T12:00:00.000Z`) so `generatedAt`/`capturedAt` are deterministic. No
inventory exists by default, so all 11 categories are `usedBytes:null` / `measured:false` /
`unmeasured`; no fake zero usage is shown. The snapshot is point-in-time live statfs and
moves with other host work (see deltas below).

## Files

| File | Contents |
|---|---|
| `live-smoke.json` | Main evidence: contract, runtime/policy identity, real statfs raw + independent command samples, request/server hits, UI-vs-view equality, flow checks, auth gates, errors |
| `negative-control-404.json` | Separate runtime with a server-level 404 on the storage admission route only (observed server wrapper, no Playwright route), then simulation disabled → Refresh recovers on the real default route |
| `desktop-1440-storage-admission-live-real-en.png` | Real default-route view, EN, 1440×900 (pressure ok, real snapshot, all flags) |
| `desktop-1440-storage-admission-live-real-dry-run-en.png` | Same real route: explicit dry-run of first category `kiorly` + 1024 B → Blocked, fail-closed unmeasured reasons, null projected category |
| `desktop-1440-storage-admission-live-real-ar.png` | Real default-route view, Arabic RTL, 1440×900 |
| `mobile-390-storage-admission-live-real-ar.png` | Real default-route view, Arabic RTL, 390×844, zero overflow |
| `desktop-1440-storage-admission-live-real-negative-404.png` | Server-level 404 control: section-local error, budget section intact |

## Main numbers (from `live-smoke.json`)

- `ok: true`; started `2026-12-26T07:12:15.871Z`, finished `2026-12-26T07:12:48.810Z`;
  browser 161.0.8219.4.
- **UI storage GETs 5 = server UI hits 5** (`pageEqualsServerUi: true`); server hits total 23 =
  5 UI + 18 read-only owner probes (`probe:true`, never counted as UI hits). Every UI hit:
  GET, same-origin, session cookie present, `accept: application/json`, **200**,
  `cache-control: no-store`, `content-type: application/json`, one `fs.statfsSync(dataDir)`
  call. Queries in order: `''`, `''` (Refresh click), `''` (Refresh Enter),
  `?category=kiorly&bytes=1024`, `''` (AR reload).
- Settings open: 6,722-byte response, sha256
  `1e578dce8f168f38d008ce353a1e28e111c2a57d4b99c687bb1781d896d8a6a5`; no admission verdict
  (`admission:null`), 11 categories, 11 unmeasured, 3 notes, 6 limitations.
- **Real snapshot** (`fs.statfs`, `capturedAt: 2026-12-26T12:00:00.000Z`, path = temp runtime
  dataDir): total **994,610,155,520 B**, free **176,669,016,064 B**, used
  **817,941,139,456 B**, usedRatio **0.822374**, freeRatio **0.177626**.
  Pressure **ok**, reasons `[]`, `budgetExceededBytes:0`.
- Raw route statfs call: `bsize 4096`, `blocks 242824745`, `bfree/bavail 43132084`; response
  total/free/used are byte-exact against `bsize*blocks`, `bsize*bavail`, `total - free`.
  Pressure was independently recomputed from those snapshot numbers + the policy thresholds:
  expected `{level:'ok', reasons:[], budgetExceededBytes:0}` = actual (exact match).
- Independent commands on the same dataDir after the page GET: child-process statfs total
  994,610,155,520 B (delta 0), free 176,668,971,008 B (**delta -45,056 B = -11 blocks**);
  `df -k` total same (delta 0), Available 176,668,971,008 B (delta -45,056 B), filesystem
  `/dev/disk3s5`, capacity 82%. `node` and `df` agree on Available. The host volume is shared
  and moves; the bounded exact-match sampler (1,379 samples over 4,000 ms) did not reproduce
  the exact free value (last 176,668,938,240 B, 77,824 B away), recorded honestly as
  `matched:false`. Pressure from the command sample is the same `ok` band.
  Note: macOS `df -k`'s "Used" column is not the `fs.statfsSync` bfree-based used; the
  statfs-consistent value is `total - Available` (also recorded in `dfAfter.parsed`).
- Safety flags rendered and equal to the response: `sideEffects:false`,
  `deletionPerformed:false`, `cleanupNotOffered:true`, `actionsAvailable:false`,
  `approvalToken:null`; no anchor/cleanup/apply link, only Refresh + Check buttons.
- Default inventory is absent: `inventory.supplied:false`, measuredCategories 0, categoryCount
  11, capturedAt null. Every category `usedBytes:null`, `measured:false`, `status:'unmeasured'`;
  UI used attr `unmeasured` (never `0`). `quotaTotals.usedBytes:0` is the real aggregate shown
  for 0 measured categories (not a fabricated per-category zero); cap 418,759,311,360 B,
  reserved 185,757,335,552 B, overCap 0, reclaimable 0.
- **Direct owner probe deep-equal:** a read-only owner probe loop (header `x-w850-probe:1`) ran
  concurrently with the page's own Refresh GET; 16 probe responses observed, exactly one
  JSON-deep-equal to the page Refresh response (6,722 bytes, sha256
  `ca8d9b000cbc0afbeec966074cea53f04b6e1e693d157095bbf016efbbfeada0`; equal digest). The live
  statfs free value meant sequential probes after the page response saw different snapshots,
  so the comparable probe is taken alongside that GET.
- **Explicit dry-run** (`#sa-check`, first category `kiorly` + `1024`): select/type sent 0 GETs;
  Check sent exactly one GET `?category=kiorly&bytes=1024`; response 7,362 bytes, sha256
  `2d1962e646e8b66cb3a23a6e0721480cf61abb1dae44edfa69f74569e5ac5366`. Actual backend verdict:
  **allowed:false, blocked:true, applied:false**, `categoryUsageMeasured:false`,
  `categoryUsedBytes:null`, `projectedCategoryBytes:null`; reasons
  `['category-usage-unmeasured','invalid-category-usage']`. UI preview: `Blocked — dry-run
  only`, same reasons, `categoryCapHeadroomBytes` "not reported", `freeBytesAboveMinFreeFloor`
  `+90,769,230,848 B (~84.54 GiB)`, `freeBytesAfterRequest`/`deviceBudgetHeadroomBytes`
  `176,668,576,768 B (~164.5 GiB)`, `minFreeFloorBytes` `85,899,345,920 B (~80.00 GiB)`.
  `projectedFreeBytes = snapshot.freeBytes - 1024`; no auto retry.
- **Idle >16 s:** 16,500 ms wait (V7 15 s repaint) → UI storage GETs stayed 1; view remains
  rendered (`pressure:ok`, total attr still 994,610,155,520).
- **Refresh click:** 1 → 2 exactly one GET, query `''`; 900 ms idle after.
  **Refresh Enter** (focus `sa-refresh`): 2 → 3 exactly one GET, query `''`; 900 ms idle.
- **AR reload:** `htmlDir:rtl`, section `lang:ar dir:rtl`, title `قبول التخزين`, Refresh
  `تحديث`, Check `فحص القبول (تجريبي)`, capturedAt time `2026-12-26T12:00:00.000Z` with
  `dir=ltr` = EN time; categories/ids/flags/budgets/caps/reserved same as EN. Live statfs
  snapshot moved between EN and AR: free EN 176,669,016,064 → AR 176,668,532,736
  (-483,328 B), used +483,328 B; usedRatio still equal (0.822374) in this run. AR DOM was
  compared exactly to the AR response (not an old snapshot).
- **Mobile 390×844 (AR):** sectionScroll 0, docScroll 0, left 29 / right 361, Check visible
  (38 px high), select/input width 332, KPI grid 2 columns, 11 categories.
- **UI vs view equality:** EN and AR each compared 11 categories, 5 flags, 6 thresholds, 3
  notes, 6 limitations, 9 snapshot fields to the real response. `no fake zeros`: all 11
  categories `data-sa-cat-used="unmeasured"`, none `0`.
- **Gates:** signed-in non-owner → existing `[data-v7-owner-only-blocked="1"]`, no storage
  section, 0 storage page requests, 0 server hits added; direct route **403**
  `authz/route-not-wired` no-store with no snapshot. Signed-out → sign-in landing, no storage
  section, 0 storage page requests; direct route **401** `auth/not-signed-in` no-store.
- **No polling/no mutation:** 165 signed-in-window requests, methods only `GET`, 0 mutation
  requests, 5 page storage requests (4 status + 1 dry-run), only one with a query.
- **Errors:** 0 page errors, 0 storage-route HTTP errors, 0 unexpected server/console errors.
  Baseline: `GET /api/v1/updates/status` 503 ×2 (server + console) and one
  `plugins/adapters/status` `net::ERR_ABORTED` navigation abort, recorded separately.
- **Negative control:** separate runtime, first storage GET (owner, query `''`, session
  cookie) answered **404** by the observed server wrapper only → section error
  `HTTP 404 · w850/negative-control-404`, no view/numbers, inside V7 budget section, rest of
  budget ledger still rendered, main "view present" assertion would fail. Simulation
  disabled → Refresh sent one more GET to the real default route: **200**, 6,730 bytes,
  sha256 `b4b23bdabad9c8b1fa5a567434da6d59aa9b2e699e2b1e6ba68ed1eb8bb53b4b`, 1 statfs call,
  11 unmeasured categories, real snapshot path, view repaired and matched its response.
  Its console shows the intentional 404 plus baseline 503 ×2; pageErrors `[]`.

## Screenshot digests (sha256)

| Screenshot | sha256 |
|---|---|
| `desktop-1440-storage-admission-live-real-en.png` | `d45b3e0a22721a71951aa1c16014243bc6de75259bacf216506142a1975038fb` |
| `desktop-1440-storage-admission-live-real-dry-run-en.png` | `bb04456152916e610181995fac59494d4bef3d28c13868a4ab798641279bdd7c` |
| `desktop-1440-storage-admission-live-real-ar.png` | `6e5153dd3d0cf2a2d790620d32ff8c51627e51c057f5a4e0b4415dca77298e37` |
| `mobile-390-storage-admission-live-real-ar.png` | `a687f5ff1382505fba4b57ce685c685069267ceaf7bd27fd5095c5b7c4b1d49e` |
| `desktop-1440-storage-admission-live-real-negative-404.png` | `11fe77057d36bba7186435ec32b90a33549907b948b399d8f662a58f186e967f` |

## Regenerate

```bash
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E=1 \
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_SCREENSHOT_DIR=reports/evidence/storage-admission-ui-live-real-r244 \
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_EVIDENCE=reports/evidence/storage-admission-ui-live-real-r244/live-smoke.json \
SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/storage-admission-ui-live-real-r244/negative-control-404.json \
node --test apps/local-runtime/test/w850-storage-admission-ui-live-real-e2e.test.js
```

Default (no env flag) skips both tests. Full narrative:
`docs/implementation/workstreams/w850-storage-admission-ui-live-real.md`.
