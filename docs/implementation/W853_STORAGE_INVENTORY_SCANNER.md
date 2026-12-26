# W853 — Bounded read-only storage inventory scanner

> **Status:** implemented and verified locally; no push/PR/fetch/merge.
> **Task:** STORAGE-INVENTORY-READONLY-SCANNER P1 · **Tree:** `tree-5b69afa374319480`
> **Branch:** `swarm/storage-inventory-readonly-scanner` · **Base:** `70d9f5915d8833230736845c516f2c4a5ade18ea`
> **Code:** [`apps/local-runtime/src/storageInventoryScanner.js`](../../apps/local-runtime/src/storageInventoryScanner.js) · [`apps/local-runtime/src/storageAdmissionApi.js`](../../apps/local-runtime/src/storageAdmissionApi.js) · [`apps/local-runtime/src/app.js`](../../apps/local-runtime/src/app.js)
> **Tests:** [`w853-storage-inventory-scanner.test.js`](../../apps/local-runtime/test/w853-storage-inventory-scanner.test.js) · [`w853-storage-inventory-api.test.js`](../../apps/local-runtime/test/w853-storage-inventory-api.test.js) · [`w850-storage-admission-ui-live-real-e2e.test.js`](../../apps/local-runtime/test/w850-storage-admission-ui-live-real-e2e.test.js)
> **Reuses:** [`storageBudget.js`](../../packages/shall-product/src/storageBudget.js) (`expandPolicyPaths`, `normalizePolicy`, `computeQuotas`, `evaluateAdmission`) · [`vanthor-storage-policy.json`](../../scripts/local/vanthor-storage-policy.json)

## What changed

The W845 admission route previously reported every category unmeasured unless a
trusted server-side inventory was injected. W853 adds an on-demand, bounded,
read-only scanner and wires it as the default when no inventory is supplied.
`GET /api/v1/v7/storage/admission` (status and `?category=&bytes=` dry-run) now
reports measured usage for categories that the real scan completes, while
incomplete/protected/rootless/missing/error categories stay unmeasured and
admission stays fail-closed for them.

No request field can select a root, path, device, policy, clock or cache scope.
The only roots are the expanded category roots from the trusted policy device
already selected by server-side configuration.

## Scanner contract (`shall.storageInventory.v1`)

`scanStorageInventory({ policy, deviceId, now, clock, home, tmpdir, fs, limits })`
is pure with respect to its injected inputs: no timers, child processes, network,
credentials or writes. It expands `$HOME`, `~` and `$TMPDIR` with the existing
`expandPolicyPaths`, then normalizes with `normalizePolicy` and selects one
device (default `policy.defaultDevice`).

Per category the inventory has:

```jsonc
{
  "bytes": 123456,              // logical regular-file st_size sum observed so far
  "measured": true,              // true ONLY when traversal completed (no reason)
  "truncated": false,            // true for an entry/depth/time/category/root cap
  "reasons": [],                 // fixed reason codes, never paths or raw errors
  "entries": 42, "files": 30, "directories": 12,
  "symlinksSkipped": 2, "specialEntriesSkipped": 0,
  "errors": 0, "errorCodes": [],
  "rootsTotal": 1, "rootsVisited": 1
}
```

Top-level `schema`, `generatedAt`, `deviceId`, `readOnly:true`, `truncated`,
`scanner`, `totals` and `categories` are returned. `scanner` records the
scanner name/version, limits, duration, counters and truncated category ids. It
contains no roots, absolute paths, policy notes or raw error text.

### Classification and fail-closed rules

| Situation | `measured` | Reason |
|---|---:|---|
| Existing empty directory | `true`, bytes `0` | — |
| Nested regular files only, no limits hit | `true` | — |
| Missing root | `false` | `root-missing` |
| Root is a symlink / file / relative | `false` | `root-symlink-skipped` / `root-not-directory` / `root-not-absolute` |
| `protected:true` category (e.g. Kiorly) | `false`, never visited | `protected-category` |
| Category with `roots: []` | `false`, never visited | `no-roots` |
| Any per-category/total entry cap | `false`, `truncated:true` | `limit:max-entries-per-category` / `limit:max-entries-total` |
| Depth cap | `false`, `truncated:true` | `limit:max-depth` |
| Time budget | `false`, `truncated:true` | `limit:max-duration` |
| Category/root count cap | `false`, `truncated:true` | `limit:max-categories` / `limit:max-roots` |
| Unreadable directory / failing lstat / invalid size | `false` | `error:readdir` / `error:lstat` / `error:size` (+ `errorCodes`) |

Symlinks are never followed: a symlink dirent is counted and skipped without an
lstat; a root or a race-detected symlink via lstat is skipped as well. Only
regular-file `st_size` values contribute bytes; directory block sizes, sockets,
FIFOs and devices do not. There are no content reads. Traversal uses
`readdirSync(withFileTypes)` and `lstatSync` only.

### Default bounds and time fairness

| Limit | Default |
|---|---:|
| `maxCategories` | 32 |
| `maxRootsPerCategory` | 16 |
| `maxEntriesPerCategory` | 8,000 |
| `maxEntriesTotal` | 20,000 |
| `maxDepth` | 6 |
| `maxDurationMs` | 200 |

Every remaining scannable category gets a fair slice of the remaining wall-clock
budget (an unused slice rolls forward). One huge early category (for example the
simulator/DerivedData `ci` root) therefore cannot starve every later category.
The clock check is cooperative between lstat/readdir operations, so a single
blocking syscall may overshoot the 200 ms target slightly; it never walks
unbounded. Any incomplete category stays `measured:false` rather than reporting
an undercount as measured.

## Admission API wiring

`buildStorageAdmissionReport` keeps every W845 field and adds two additive
fields under `inventory`:

```jsonc
"inventory": {
  "supplied": true,                 // existing field: a usable server inventory exists
  "source": "scanner",              // "scanner" | "supplied" | "none"
  "capturedAt": "2026-12-26T12:00:00.000Z",
  "measuredCategories": 3,
  "categoryCount": 11,
  "scanner": {                      // null for supplied/none; real metadata for scanner
    "name": "storageInventoryScanner", "version": 1,
    "readOnly": true, "followsSymlinks": false, "readsFileContent": false,
    "startedAt": "…", "durationMs": 147,
    "limits": { "maxCategories": 32, "…": "…" },
    "truncated": true,
    "truncatedCategories": ["ci", "caches", "app-backups"],
    "categoriesProcessed": 6, "categoriesMeasured": 3,
    "entries": 15631, "files": 9854, "directories": 5277,
    "symlinksSkipped": 500, "specialEntriesSkipped": 0, "errors": 0,
    "cache": { "hit": false, "ageMs": 0, "ttlMs": 15000 }
  }
}
```

`categories[]`, `quotaTotals`, `admission` and every W845 contract field are
unchanged. `admission` is still produced by the existing
`evaluateAdmission(device, snapshot, category, bytes, categoryUsedBytes)`:
measured usage can now produce a real `allowed:true` or `allowed:false`
(for example `reasons:["category-cap"]`); unmeasured categories still return
`category-usage-unmeasured` / `invalid-category-usage` and block. A protected or
rootless category is always unmeasured, even though other categories may be
measured from the same scan.

### Server-owned options (never request-derived)

| Option | Default / meaning |
|---|---|
| `storageAdmissionScan` | `true` in `createApp`. Boolean, or trusted object `{ enabled?, limits?, ttlMs?, home?, tmpdir?, dataDir?, fs?, clock? }`. `false` restores the W845 no-inventory behaviour. |
| `storageAdmissionScanDataDir` | Optional cache-scope data dir for the app; default `runtimeDataDir`. |
| handler `scan` / `scanDataDir` | Same server-owned options for `createStorageAdmissionHandler`/`registerStorageAdmissionRoute`. |
| `storageAdmissionInventory` | Existing explicit trusted inventory; when it yields a record, the scanner is bypassed and `source:"supplied"`. |

The `home`/`tmpdir`/`fs`/`clock`/`limits`/`ttlMs` values exist for deterministic
tests; none come from a request. Invalid scan config is rejected at handler
construction.

### Cache

A handler-instance `Map` (max 4 entries) caches the scanner inventory in process
memory for `ttlMs` (default **15,000 ms**), keyed by a SHA-256 of the expanded
policy/device, data directory, home/tmpdir and limits. TTL arithmetic uses the
explicit handler `now` — there are no timers or intervals. Cache hits rescan
nothing and report `inventory.scanner.cache.hit:true` with `ageMs`; expiry at
exactly `ttlMs` rescans. A policy/device/data-dir/limit change misses. Moves of
the clock backwards also miss. Nothing is persisted, written to disk, or shared
between handler instances.

If the scanner throws globally, the handler still answers 200 with
`inventory.source:"none"`, `supplied:false`, a fixed
`scanner.failed:true, error:"scan-unavailable"` marker and all categories
unmeasured (fail-closed). Raw errors/paths are never echoed.

## Read-only guarantees

- Reads the policy file, one `fs.statfsSync` snapshot, and policy-root metadata
  via `lstatSync`/`readdirSync` only. No content reads, writes, chmod, rename,
  remove, child process, network, credentials or spend.
- Protected categories are skipped before any root validation or filesystem
  call; categories with `roots:[]` are skipped too.
- Symlink entries are counted as skipped and never followed. The final root and
  each entry are lstat-checked; OS path resolution of intermediate components is
  unchanged (for example `/var` on macOS).
- No plan/apply/approval-token surface was added; `sideEffects:false`,
  `deletionPerformed:false`, `cleanupNotOffered:true` remain.
- The scanner output contains no absolute root paths; only fixed reason codes
  and numeric counters.

## Verification (local only)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/w853-storage-inventory-scanner.test.js` | **11 pass, 0 fail** |
| `node --test apps/local-runtime/test/w853-storage-inventory-api.test.js` | **4 pass, 0 fail** |
| `node --test apps/local-runtime/test/w845-storage-admission-api.test.js` | **16 pass, 0 fail** (legacy no-inventory fixture now explicitly sets `storageAdmissionScan:false`; all other W845 behaviour unchanged) |
| `node --test packages/shall-product/test/storageBudget.test.js` | **19 pass, 0 fail** |
| 7 app/auth/security files (`app.test`, `v64-auth-route-gate`, `v64-auth-runtime`, `v64-auth-sessions`, `v64-security-matrix`, `v10-w761-owner-only-load-gating`, `v10-e4-owner-readiness-diagnostics`) | **60 pass, 0 fail** |
| `SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E=1 … node --test apps/local-runtime/test/w850-storage-admission-ui-live-real-e2e.test.js` | **2 pass, 0 fail** (main 33.2s, negative control 2.8s); evidence in `/tmp/w853-w850-evidence-r1` during this run |
| `node --check` on scanner/API/app/W850 test + `git diff --check` | clean |

The new tests cover: nested regular-file sums; empty vs missing root; symlink
file/dir/root never followed; protected categories never visited; no-root
categories; `$HOME`/`~`/`$TMPDIR` derivation and ignored caller roots; every
entry/depth/time/category/root cap (per-category continues others; total/time
fairness); unreadable dir/lstat/root errors; read-only proof via an fs object
exposing only lstat/readdir plus tree mtime/content/mode comparison; no path
leakage; quota arithmetic over measured rows; cache TTL boundaries, cache hit
no-rescan, policy-change miss; scan-disabled, explicit-inventory precedence,
global scanner-failure fallback; real `createApp` route with no scan option and
its actual dry-run allowed/blocked verdicts; handler option validation.

### W850 opt-in live-real e2e update

W850 was updated (same test, stricter and dynamic rather than hard-coded
unmeasured) to the new default-scan contract while preserving: the real default
route with no `storageAdmission*` options, real `fs.statfsSync`, no Playwright
route handler, 5 page GETs / 5 server UI hits, Refresh click + Enter, >16s idle
no polling, owner/non-owner/signed-out gates, and dry-run proof. Its new
`assertDefaultScannerInventory` helper asserts source `scanner`, metadata, bounds,
cache hit state with fixed `v7Now`, protected/rootless categories unmeasured,
truncated categories never measured, quota arithmetic over measured rows, and
an independent `evaluateAdmission` recomputation for the measured dry-run
category.

Live run with env enabled at 2026-12-26 (fixed v7Now 12:00Z, real host roots):

- default scan duration **147 ms**, entries **15,631**, files **9,854**, dirs
  **5,277**, symlinks skipped **500**, errors **0**;
- measured = **`local-ai-models`, `logs`, `downloads`**; truncated/unmeasured =
  **`ci`, `caches`, `app-backups`**; `kiorly`/`tmp-staging` protected and
  `worktrees`/`docker`/`chrome-clones` rootless stayed unmeasured;
- measured `local-ai-models` usedBytes = **37,431,065,875**, so the UI dry-run on
  that measured category with 1024 bytes returned **blocked, `reasons:["category-cap"]`**
  (an actual measured-usage verdict, category cap headroom `-5,218,812,179`);
- page UI storage GETs = **5**, server UI hits = **5**, probe hits = 18, page
  errors = 0, screenshots = 4; no non-GET storage request;
- negative control: simulated 404 stayed section-local, Refresh recovered via the
  real route with measured = same 3, truncated = same 3, **124 ms**, **17,724**
  entries, `source:"scanner"`.

Earlier cautious manual smoke against the shipped policy (read-only, default
limits): wall **201 ms**, entries 9,344, files 5,444, dirs 3,642, symlinks 258,
errors 0, bytes 40,581,786,995 observed; measured same 3 categories. A tiny-cap
smoke (`maxEntriesPerCategory:250`, `maxEntriesTotal:500`, `maxDepth:3`,
`maxDurationMs:100`) stopped at **30 ms / 500 entries / 0 measured**, proving the
caps leave categories honestly unmeasured.

## Residual / notes

- Default 200 ms is a cooperative time budget; a single synchronous
  `readdir`/`lstat` call can overshoot slightly. The GET path is synchronous
  during a cache miss (about 150–200 ms on this host every 15 s), so it can
  briefly block the local event loop.
- On this host `ci`, `caches` and `app-backups` do not complete within default
  bounds and therefore stay unmeasured (partial observed bytes are not used by
  quotas/admission). Raising limits or injecting a trusted inventory is an
  explicit server-owner choice; no admission is granted from a truncated count.
- Logical bytes only: hard links and overlapping category roots are not
  de-duplicated (the shipped policy shares `DerivedData` between `ci` and
  `caches`); counts are not physical disk reclaim estimates and APFS clones are
  not accounted. Do not sum categories as physical disk usage.
- No inventory is written to disk. Device B/remote policy categories remain
  unmeasured in this wave (Device B owns its own files); the local app default
  device is Device A. No network probe.
- W845's legacy no-inventory fixture now pins `storageAdmissionScan:false`; its
  other tests and the W847 UI contract remain unchanged. App.js byte/fingerprint
  pin tests were intentionally not refreshed per task scope (no pin/R01 edits).
- No push/PR/fetch/merge, no Kiorly access, no deletion/cleanup, no full L4, no
  credentials/spend/external network.
