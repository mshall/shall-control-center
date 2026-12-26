# W845 — Owner-only read-only storage admission API

> **Status:** implemented and tested locally (no push/PR/merge; no cleanup).
> **Task:** WIRE-STORAGE-ADMISSION-API P1 · **Tree:** `tree-5b69afa374319480`
> **Branch:** `swarm/wire-storage-admission-api` · **Base:** `9759b620be73`
> **Code:** [`apps/local-runtime/src/storageAdmissionApi.js`](../../apps/local-runtime/src/storageAdmissionApi.js) · [`apps/local-runtime/src/app.js`](../../apps/local-runtime/src/app.js) · [`apps/local-runtime/test/w845-storage-admission-api.test.js`](../../apps/local-runtime/test/w845-storage-admission-api.test.js)
> **Reuses:** [`packages/shall-product/src/storageBudget.js`](../../packages/shall-product/src/storageBudget.js) · [`scripts/local/vanthor-storage-manager.mjs`](../../scripts/local/vanthor-storage-manager.mjs) · [`scripts/local/vanthor-storage-policy.json`](../../scripts/local/vanthor-storage-policy.json)
> **W853 follow-up:** the default no-inventory path now uses a bounded read-only on-demand scanner over policy roots; see [`W853_STORAGE_INVENTORY_SCANNER.md`](W853_STORAGE_INVENTORY_SCANNER.md). The W845 contract fields stay intact; `inventory.source` and `inventory.scanner` are additive.

## Route contract

| Property | Contract |
|---|---|
| Method / path | **`GET /api/v1/v7/storage/admission`** |
| Auth | **Instance owner only.** The existing central auth gate answers signed-out `401 auth/not-signed-in` and signed-in non-owner `403 authz/route-not-wired` (the same default owner-only fallthrough as the other `/api/v1/v7/*` diagnostics). The handler re-validates the verified session context and rechecks `isOwner(authContext)` (`403 authz/route-not-wired`). With the auth gate disabled, legacy single-owner local mode keeps its implicit local owner (`200`). No project scope is needed: host storage is instance-level. |
| HTTP methods | Only `app.get` is registered. An authenticated owner's `POST`/`PUT`/`PATCH`/`DELETE` reaches the router's **404**. The framework-free handler also answers `405 storage_admission/method_not_allowed` with `Allow: GET` if called directly; signed-out/non-owner requests are still `401`/`403` first. |
| Cache | Every response from the handler, including errors, carries **`cache-control: no-store`**. |
| Request body / headers | Ignored. No body is parsed; no caller-supplied owner, tenant, project, device, clock or path is read. |
| Writes / actions | None. `sideEffects:false`, `deletionPerformed:false`, `cleanupNotOffered:true`, `actionsAvailable:false`, `approvalToken:null`, `releaseClaim:false`. No plan/apply, no approval token, no action route, no cleanup button/UI in this slice. |

### Query allowlist (strict)

| Query | Result |
|---|---|
| *(empty)* | `200` status summary only; **`admission:null`** (no verdict without a requested growth). |
| `category=<id>&bytes=<n>` | `200` with the dry-run admission preview for that policy category. |
| `category` without `bytes`, or `bytes` without `category` | `400 storage_admission/invalid_query` (the pair is required together). |
| unknown key, duplicate `category`/`bytes`, unknown/duplicate parameter | `400 storage_admission/invalid_query` |
| category not present in the configured device policy (or empty/overlong) | `400 storage_admission/invalid_category` |
| bytes not a canonical non-negative decimal integer (`-1`, `+1`, `1.0`, `1e3`, `01`, blanks, hex) or above the safe cap | `400 storage_admission/invalid_bytes` |
| `bytes=9007199254740991` | accepted (maximum safe integer preview cap) |

`category` must be an id from the **normalized device policy's** `categories`
object; no arbitrary path, root, policy, policy path, device or clock can be
selected through the query. Request order does not matter; duplicate detection
uses the raw `URLSearchParams` entries. The validation order is: auth → method →
structural query (`invalid_query`/`invalid_bytes`/`invalid_category` syntax) →
policy load (`config_unavailable`) → category membership (`invalid_category`) →
snapshot load (`snapshot_unavailable`) → `200`.

### Fixed error bodies

Errors are fixed `{ "error": "<human message>", "code": "<code>" }` objects and
never echo raw policy/JSON/statfs/exception text:

| Status | Code |
|---:|---|
| 401 | `auth/not-signed-in` (handler missing context with the auth gate on) |
| 401 | `auth/invalid-context` (malformed/non-session/inactive handler context) |
| 403 | `authz/route-not-wired` (signed-in non-owner; same code as the central gate) |
| 405 | `storage_admission/method_not_allowed` (direct handler only; `Allow: GET`) |
| 400 | `storage_admission/invalid_query` |
| 400 | `storage_admission/invalid_category` |
| 400 | `storage_admission/invalid_bytes` |
| 503 | `storage_admission/config_unavailable` (missing/empty/invalid policy, unknown configured device) |
| 503 | `storage_admission/snapshot_unavailable` (statfs throws, malformed snapshot) |
| 500 | `storage_admission/internal_error` (unexpected internal failure; fixed body) |

No valid policy means **503 `config_unavailable`**, never a fabricated default.
There is no built-in policy object: the default is the storage manager's own
`scripts/local/vanthor-storage-policy.json` (the only default that existed).

### Server-owned options (never request-derived)

`createApp` accepts these for trusted server configuration/tests:

| Option | Meaning |
|---|---|
| `storageAdmissionPolicy` | Optional raw policy object (normalized via `normalizePolicy`). |
| `storageAdmissionPolicyPath` | Optional raw policy file path. Default: `STORAGE_ADMISSION_DEFAULT_POLICY_PATH` = `scripts/local/vanthor-storage-policy.json` (same file as `vanthor-storage-manager.mjs`). |
| `storageAdmissionDeviceId` | Optional policy device id. Default: normalized `policy.defaultDevice` (`device-a-m5-local` in the bundled policy). Unknown → 503 `config_unavailable`. |
| `storageAdmissionSnapshot` | Optional snapshot object or function returning a snapshot; tests use it for deterministic snapshots. Absent → real `fs.statfsSync` on `volumePath`. |
| `storageAdmissionVolumePath` | Optional server-owned data-volume path. Default: `runtimeDataDir` (the app's resolved `dataDir`). Only this path is passed to `fs.statfsSync` and reported as the minimal snapshot source path. |
| `storageAdmissionInventory` | Optional trusted server-side category usage object/function (same `categories`/`usage` shape the storage manager inventory uses). When it yields a record the scanner is bypassed. |
| `storageAdmissionScan` | W853: default `true`; when no trusted inventory is supplied, run the bounded read-only policy-root scanner. Boolean or trusted `{ enabled?, limits?, ttlMs?, home?, tmpdir?, dataDir?, fs?, clock? }`; `false` restores the W845 all-unmeasured behaviour. |
| `storageAdmissionScanDataDir` | W853: optional server-owned data directory used in the scanner cache key; default `runtimeDataDir`. |

`v7Now` is the server clock (`generatedAt` and `snapshot.capturedAt` are the same
explicit ISO now). Query, headers and body never reach these options.

## Response contract (`schema: shall.storageAdmission.v1`, version 1)

```jsonc
{
  "schema": "shall.storageAdmission.v1",
  "version": 1,
  "route": { "method": "GET", "path": "/api/v1/v7/storage/admission" },
  "generatedAt": "2026-12-26T06:00:00.000Z",
  "readOnly": true,
  "dryRun": true,
  "sideEffects": false,
  "deletionPerformed": false,
  "cleanupNotOffered": true,
  "actionsAvailable": false,
  "approvalToken": null,
  "releaseClaim": false,
  "snapshot": {
    "capturedAt": "2026-12-26T06:00:00.000Z",
    "source": "fs.statfs",
    "path": "<runtimeDataDir>",
    "totalBytes": 994610155520,
    "freeBytes": 64424509440,
    "usedBytes": 930185646080,
    "usedRatio": 0.935226,
    "freeRatio": 0.064774
  },
  "pressure": {
    "level": "critical",                 // ok | warn | critical | emergency
    "reasons": ["critical-free-bytes", "warn-free-bytes", "below-min-free-bytes"],
    "budgetExceededBytes": 0
  },
  "device": {
    "id": "device-a-m5-local",
    "label": "…",                         // policy display name (safe text)
    "role": "local",
    "budgetBytes": 994610155520,
    "minFreeBytes": 85899345920,
    "admissionBlockAtOrAbove": "warn",
    "thresholds": {
      "warnFreeBytes": 150323855360,
      "criticalFreeBytes": 85899345920,
      "emergencyFreeBytes": 42949672960,
      "warnUsedRatio": null, "criticalUsedRatio": null, "emergencyUsedRatio": null
    }
  },
  "categories": [
    {
      "id": "caches",
      "label": "…",
      "usedBytes": 15866281984,          // null when not measured
      "measured": true,
      "capBytes": 12884901888,           // policy cap / target
      "reservedBytes": 4294967296,
      "remainingToCapBytes": 0,
      "overCapBytes": 2981380096,
      "unreservedBytes": 11571314688,
      "reclaimableBytes": 11571314688,
      "protected": false,
      "evictable": true,
      "overCap": true,
      "status": "over-cap",              // unmeasured | within-cap | over-cap
      "admissionBlockAtOrAbove": "warn"  // effective category/device threshold
    }
  ],
  "quotaTotals": {
    "categories": 11,
    "measuredCategories": 1,
    "usedBytes": 15866281984,
    "capBytes": 418759311360,
    "reservedBytes": 185757335552,
    "overCapBytes": 2981380096,
    "reclaimableBytes": 11571314688,
    "overCapCategories": ["caches"]
  },
  "inventory": {
    "supplied": true,
    "capturedAt": "2026-12-26T05:00:00.000Z", // or null
    "measuredCategories": 1,
    "categoryCount": 11
  },
  "admission": null,                     // or the preview object below
  "notes": ["…"],
  "limitations": ["…"]
}
```

The policy's category `roots`, notes, labels beyond the category/device display
label, and the inventory's per-source strings are **not** copied into the
response. The only path reported is the minimal snapshot source path (the
runtime data volume that was passed to `statfs`).

### Admission preview (`category` + `bytes` supplied)

The preview is produced by the existing
`evaluateAdmission({ device, snapshot, category, bytes, categoryUsedBytes })`
from `storageBudget.js`. When `categoryUsedBytes` is measured, `allowed` and
`reasons` are that function's actual result — `pressure-warn|critical|emergency`,
`min-free-floor`, `category-cap`, or `allowed:true` with no reasons. Never
blocked → allowed.

```jsonc
"admission": {
  "dryRun": true, "sideEffects": false, "applied": false,
  "category": "caches",
  "requestedBytes": 1073741824,
  "categoryUsageMeasured": true,
  "categoryUsedBytes": 15866281984,
  "projectedCategoryBytes": 16940023808,
  "allowed": false,
  "blocked": true,
  "reasons": ["min-free-floor", "pressure-critical", "category-cap"],
  "pressure": "critical",
  "projectedFreeBytes": 63350767616,
  "projectedDeviceUsedBytes": 931259387904,
  "minFreeBytes": 85899345920,
  "capBytes": 12884901888,
  "admissionBlockAtOrAbove": "warn",
  "headroom": {
    "freeBytesAfterRequest": 63350767616,
    "minFreeFloorBytes": 85899345920,
    "freeBytesAboveMinFreeFloor": -22548578304,
    "categoryCapHeadroomBytes": -4055121920,
    "deviceBudgetHeadroomBytes": 63350767616
  }
}
```

`headroom` values are signed byte deltas: negative means the requirement is
exceeded (and the corresponding `min-free-floor` / `category-cap` reason is
present). Boundary semantics follow `evaluateAdmission`: projected free equal to
`minFreeBytes` is allowed; projected category usage equal to `capBytes` is
allowed; one byte beyond either blocks. A protected category is exempt from the
pressure gate (still subject to the absolute min-free floor and its cap).

**Unmeasured category usage fails closed.** Without `storageAdmissionInventory`,
the W853 default bounded read-only scanner may measure categories whose policy
roots complete within its caps; categories that are protected, rootless,
missing, truncated or error remain `usedBytes:null, measured:false,
status:"unmeasured"`. Any admission preview for such a category is called with
`categoryUsedBytes:null`, so `evaluateAdmission` itself returns `allowed:false`
(`invalid-category-usage`), and the route additionally reports
`category-usage-unmeasured`; `projectedCategoryBytes` and
`categoryCapHeadroomBytes` stay `null`. There is no fake zero usage and no
allow-by-default. With `storageAdmissionScan:false` (or no complete scan),
every category is unmeasured exactly as in the original W845 slice.

## Side-effect and ownership notes

- Nothing in the request path writes: the handler only reads the policy file,
  calls `fs.statfsSync` (or an injected snapshot) and optionally reads the
  injected inventory. With no inventory and scanning enabled (W853 default) it
  may also perform a bounded read-only `lstat`/`readdir` walk of the policy's own
  category roots (no symlink following, no content reads, protected categories
  untouched). No DB statement, child process, network call, timer or random
  source is used by the module.
- **Storage manager planning/cleanup remains a separate explicit owner
  operation** (`scripts/local/vanthor-storage-manager.mjs`: read-only `--plan`
  by default; guarded `--apply --yes --approval-token`). Large deletions need
  explicit owner approval. This API offers no cleanup action and mints no token.
- This is **not a release claim** and adds no UI wiring in this slice. v3 UI is
  owned separately (w844); no v3-client/style, pins or R01 edits are included.
- The bundled policy is the existing proposed policy (policy values, not
  measured facts); the snapshot is a point-in-time read; no claim is made about
  deleted-but-open files, APFS clones or reclaimable physical space.

## Verification (local only)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/w845-storage-admission-api.test.js` | **16 pass, 0 fail** |
| `node --test packages/shall-product/test/storageBudget.test.js` | **19 pass, 0 fail** |
| `node --test` on 7 app/auth/security files (`app.test.js`, `v64-auth-route-gate`, `v64-auth-runtime`, `v64-auth-sessions`, `v64-security-matrix`, `v10-w761-owner-only-load-gating`, `v10-e4-owner-readiness-diagnostics`) | **60 pass, 0 fail** |
| `node --check apps/local-runtime/src/storageAdmissionApi.js` (+ app/test) | syntax clean |
| `git diff --check` | clean |
| `node scripts/secret-scan.mjs` | passed: 3686 tracked text files, 0 findings |
| all 34 test files that assert app.js's 14733-line budget | **310 pass, 8 fail** — the 8 failures are existing pre-W845 app.js hash/current-pin fingerprint assertions (old `36df9448…` / 910353 bytes); the same-line wiring necessarily changes app.js bytes/SHA, so those pins need the normal integration current-pin refresh (not edited here; no pin/R01 edits). |

Read-only `fs.statfs` smoke on the current worktree data volume at
`2026-12-26T05:57:08.701Z`: total `994,610,155,520` B, free `176,774,774,784` B
(164.634 GiB), pressure `ok`, device `device-a-m5-local`, 11 categories,
`sideEffects:false`, `deletionPerformed:false`, `cleanupNotOffered:true`.

The new tests cover: strict query allowlist/canonical integer/duplicate/partial/
oversize; normalized policy via `normalizePolicy`; snapshot fields/path/now;
ok/warn/critical/emergency boundaries and device-budget escalation; admission
allowed/blocked at actual `evaluateAdmission` boundaries (pressure, min-free,
category-cap, protected category, zero bytes, unmeasured fail-closed); category/
quota totals; invalid/empty/missing policy → fixed 503; malformed snapshot →
fixed 503; handler and central-gate auth 401/403/owner/legacy-local; GET-only 404
(direct-handler 405 + Allow); `no-store`; deterministic repeated owner GET; no DB
activity-footprint or non-DB file/policy-hash change; no response secrets; real
route registration and real read-only `fs.statfs` smoke.
