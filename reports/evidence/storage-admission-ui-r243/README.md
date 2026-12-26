# W847 — Storage admission UI, round 243 evidence

> **Status:** FIXTURE_TESTED · **Task:** WIRE-STORAGE-ADMISSION-UI P1 · **Tree:** `tree-5b69afa374319480`
> **Branch:** `swarm/wire-storage-admission-ui` · **HEAD:** `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` (base, verified)
> **Run:** 2026-12-26T06:35:37Z → 06:36:02Z (Asia/Dubai 10:36) · Chromium 161.0.8219.4 (Playwright `playwright-core`)
> **Source hashes in `live-smoke.json`:** v3-client `02851506…` (3,258,693 B / 39,549 lines) · v3-style `4af48d1a…` (226,074 B / 2,763 lines) — equal to the final working-tree hashes recorded in the workstream doc.
> **Command (local only):**

```bash
SHALL_W847_STORAGE_ADMISSION_UI_E2E=1 \
SHALL_W847_STORAGE_ADMISSION_UI_E2E_SCREENSHOT_DIR=reports/evidence/storage-admission-ui-r243 \
SHALL_W847_STORAGE_ADMISSION_UI_E2E_EVIDENCE=reports/evidence/storage-admission-ui-r243/live-smoke.json \
node --test apps/local-runtime/test/w847-storage-admission-ui-live-e2e.test.js
```

**Result:** `ok:true` · 1/1 opt-in test pass · 7 screenshots · `pageErrors: []` ·
`storageServerErrors: []` (real route) · 7 storage-route requests, all `GET`
(6 real W845 route + 1 explicitly labelled synthetic 503).

## What is real vs synthetic

| Part | Source |
|---|---|
| Browser, real `v3-client.js` + `v3-style.css`, real Settings view and V7 Controls → Budget & hard limits section | **REAL** temp runtime page at a dynamic loopback port |
| `GET /api/v1/v7/storage/admission` handler, `normalizePolicy`, `classifyPressure`, `computeQuotas`, `evaluateAdmission`, fixed 400/503 error bodies, `no-store` | **REAL W845 route** in the temp in-memory runtime |
| Snapshot values `{ totalBytes: 994610155520, freeBytes: 64424509440 }` and inventory `{ caches: 15866281984 }` | **trusted server-owned synthetic seams** (`storageAdmissionSnapshot`, `storageAdmissionInventory` passed to `createApp`); *not* a real `fs.statfs` read, no production data |
| The 503 `config_unavailable` error screenshot | **SYNTHETIC** — the only Playwright route fulfil (one GET); after `unroute`, clicking Refresh recovers against the **real** W845 route |
| No external network, credentials, spend, mutations, cleanup, approvals or L4 | unchanged |

The temp runtime is `createApp({ dbPath: ':memory:', dataDir: <temp>, autoStartScheduler: false, storageAdmissionSnapshot: SNAPSHOT, storageAdmissionInventory: INVENTORY })`
served on `127.0.0.1:<dynamic port>` with a synthetic project. The base HEAD reported in
`live-smoke.json` is the assigned base (`aab75abd…`), captured before this worker's local commit.

## Direct route checks (before the browser)

| Check | Result |
|---|---|
| `GET /api/v1/v7/storage/admission` | `200`, `cache-control: no-store`, schema `shall.storageAdmission.v1`, pressure `critical`, 11 categories, `admission:null` |
| read-only flags | `sideEffects:false`, `deletionPerformed:false`, `cleanupNotOffered:true`, `actionsAvailable:false`, `approvalToken:null` |
| measured seam | `measuredCategories:1`, caches `over-cap`, logs `usedBytes:null` (unmeasured, never 0) |
| `?category=caches&bytes=1073741824` | `200`, `allowed:false`, `blocked:true`, `applied:false`, reasons `min-free-floor`, `pressure-critical`, `category-cap` |
| `?category=logs&bytes=1024` | `200`, `allowed:false`, `reasons:["category-usage-unmeasured","invalid-category-usage"]`, `projectedCategoryBytes:null`, `categoryUsageMeasured:false` |
| `POST /api/v1/v7/storage/admission` | `404` (owner GET-only route; no mutation registered) |

## Flow measured through the real Settings view

| Step | Result |
|---|---|
| Settings view open | exactly **1** GET; no query; card inside `[data-v7-section="budget"]`; 11 categories rendered; 10 `unmeasured` from the one measured seam; pressure text label `Critical`; flags present; no section overflow at 1440 |
| Wait 16 s (existing V7 15 s poll repaint) | still **1** storage GET; view re-painted from in-memory state |
| Keyboard Refresh (focus + Enter) | exactly **1** more GET (total 2); aria-busy returns to false; no further GET after idle |
| `selectOption('#sa-category','caches')` + fill `1073741824` | **no request** (still 2) |
| Click `#sa-check` | exactly one GET `?category=caches&bytes=1073741824` (total 3); preview `blocked`, allowed no, blocked yes, applied no; reasons + signed headroom (`-22,548,578,304 B`, `-4,055,121,920 B`) shown; no retry after 800 ms |
| Dry-run unmeasured category `logs` + `1024` | one GET (total 4); verdict blocked; `category-usage-unmeasured` visible; `category-usage-measured=false`; category used is not 0; category-cap headroom "not reported" |
| Persisted `shall.v3.locale=ar` reload | 1 GET on reload (total 5); document `dir=rtl`; section `lang=ar dir=rtl`; Arabic title/`تحديث`/`فحص القبول (تجريبي)`; `<time dir="ltr">`; section scroll overflow **0** at 1440 |
| 390×844 (Arabic) | section scroll **0**, doc scroll **0**, section inside viewport, Check 38 px high and visible, select/input 332 px, KPI grid 2 columns |
| **SYNTHETIC** 503 `storage_admission/config_unavailable` reload (one Playwright fulfill) | section-local error with HTTP 503 + code; no view numbers; V7 budget section still present |
| Unroute + Refresh | real route recovers to `data-sa="view"` pressure critical, error cleared (total 7 requests incl. synthetic) |

All storage-route requests were `GET`; the browser sent **6 real route GETs** and **1 synthetic 503 GET**.
`consoleErrors` has 4 entries: 3 pre-existing unrelated `/api/v1/updates/status` 503s during Settings
load plus the intentionally synthetic storage-admission 503. `storageServerErrors` (real storage route
≥400) is empty; `pageErrors` is empty. `serverErrors` in the JSON lists all of the above honestly.

## Screenshots

| File | What it shows |
|---|---|
| `desktop-1440-storage-admission-real-critical-en.png` | REAL W845 route (synthetic seams) critical state, header, pressure, safety flags, snapshot at 1440 (EN) |
| `desktop-1440-storage-admission-real-categories-en.png` | REAL 11-category quota cards — caches over-cap/measured, other categories `unmeasured` (never 0), protected/evictable |
| `desktop-1440-storage-admission-real-dry-run-blocked-en.png` | REAL dry-run `caches` + 1 GiB → Blocked, reasons and signed negative headroom |
| `desktop-1440-storage-admission-real-dry-run-unmeasured-en.png` | REAL dry-run `logs` + 1024 B → blocked fail-closed, unmeasured (no fake 0/headroom) |
| `desktop-1440-storage-admission-real-critical-ar.png` | REAL Arabic RTL persisted-locale reload (same route) |
| `mobile-390-storage-admission-real-critical-ar.png` | REAL Arabic RTL at 390×844, no horizontal overflow, touch-sized Check button |
| `desktop-1440-storage-admission-synthetic-503-en.png` | **SYNTHETIC** labelled 503 `config_unavailable` section-local error |

`live-smoke.json` is the machine-readable run (direct checks, checks, request list, synthetic flag,
screenshots, errors). No screenshot is of production data; the snapshot/inventory values are synthetic
seams in a temp runtime.
