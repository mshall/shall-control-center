# W847 — WIRE-STORAGE-ADMISSION-UI (read-only Storage admission card + explicit dry-run, P1)

> **Status:** FIXTURE_TESTED · **Tree:** `tree-5b69afa374319480` · **Task:** `WIRE-STORAGE-ADMISSION-UI` P1
> **Worktree / branch:** `.worktrees/worker-847-storage-admission-ui` · `swarm/wire-storage-admission-ui`
> **Base HEAD:** `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` (verified; includes merged W845 storage-admission API)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · macOS arm64 · Chromium 161.0.8219.4
> **Scope:** LOCAL-ONLY. No push/PR/fetch/gh, no Kiorly, zero spend/credentials/external network, no full L4,
> no pins/R01 edits. Owner files this wave: `apps/local-runtime/src/v3-client.js` + `apps/local-runtime/src/v3-style.css`
> only. New tests/docs/evidence only otherwise. **No `app.js`/backend edits, no W845 API changes.**
> **Evidence labels:** BUILT · FIXTURE_TESTED (pure/VM fixtures + loopback Chromium smoke), LIVE SMOKE against
> the real W845 route with trusted server-owned synthetic snapshot/inventory seams (see §5).

## 1. Placement and interaction

A read-only **Storage admission** card (`#v3-storage-admission`, `data-sa="section"`) is mounted **inside the existing
V7 Controls → “Budget & hard limits” section**, directly after the W844 Budget forecast card. No new dashboard, no new
settings section, no new `data-settings-section`, no change to `SETTINGS_SEARCH_SECTIONS` / `SETTINGS_NAV_IDS` /
`SETTINGS_PANEL_IDS` (15 / 20 / 3) or to the settings search keyword index.

The existing W844 template literal is kept intact inside a helper constant so the W844 static contract still matches:

```js
const budgetLedgerForecastHtml = `${v7SectionContentHtml('budget', 'budget ledger', v7BudgetHtml)}${budgetForecastSectionHtml()}`;
const budget = v7SectionShell('budget', 'Budget & hard limits', '…', `${budgetLedgerForecastHtml}${storageAdmissionSectionHtml()}`);
```

| Piece | Behaviour |
|---|---|
| Status route | Same-origin `GET /api/v1/v7/storage/admission` (no query) — `method:'GET'`, `cache:'no-store'`, `credentials:'same-origin'`, `accept:'application/json'`. Response validated as `shall.storageAdmission.v1`. |
| When it fetches | One GET on **Settings view open** (`loadCurrentView` settings branch, after `loadStorageAdmission` loaders) and one more **only** on the explicit **Refresh** button (`data-sa-refresh` → `refreshStorageAdmission()`). While `ui.loading` a second load returns false. No timer/poll/polling: the block contains no `setTimeout`/`setInterval`; the existing V7 Controls 15 s poll repaint re-renders from in-memory state only (no storage-admission GET). Settings search re-render does not re-fetch. |
| Access gate | `storageAdmissionAccess()`: locked → `locked`; `authContentAllowed()` false → `checking` when phase is `pending`, else `signed_out`; `ownerOnlyUiAllowed()` false → `non_owner`; phase `pending` → `checking`; else allowed. Same `authContentAllowed` + `ownerOnlyUiAllowed` gate as the adjacent V7 Controls owner reads / W844 Budget forecast / W834 token accounting. Signed-in owner, legacy `local` single owner and older signed-in runtime without `isInstanceOwner` are allowed. Blocked states send **zero** GET and show a `data-sa-blocked="<reason>"` owner-only note. The existing V7 Controls owner-only block also hides the whole V7 card for a signed-in non-owner. |
| Request state | `storageAdmissionUi` {loading, loaded, loadedAt, requestSeq, view, error, blocked, draftCategory, draftBytes, previewLoading, preview, previewRequest, previewError, formError}. One `requestSeq` guards status + dry-run responses; stale responses are ignored; `auth/epoch-changed` never paints. |
| Status Refresh | Native text `<button type="button" id="sa-refresh" data-sa-refresh="1" aria-label="Refresh storage admission">Refresh</button>`; disabled while loading or access-blocked; enabled for an allowed idle owner. `paintStorageAdmission` also keeps the button label in sync (a V7 repaint during load must not leave “Refreshing…” stuck). |
| Dry-run | Explicit-only `Check admission (dry-run)` button (`#sa-check` / `data-sa-check`) inside `#v3-storage-admission-form`; selecting a category or typing bytes only updates state (`handleStorageAdmissionChange` / `handleStorageAdmissionInput`) — **never a request**. Keyboard Enter in a field submits the form, which is handled as the same explicit click (`preventDefault` + `checkStorageAdmissionDryRun`). The category `<select>` options are populated **from the returned policy categories**; bytes input is text `inputmode="numeric"` with `pattern="[0-9]*"` and is validated client-side as canonical non-negative integer ≤ `9007199254740991` before any request. |
| Dry-run request | Exactly `` `${STORAGE_ADMISSION_PATH}?category=${encodeURIComponent(category)}&bytes=${bytes}` `` with the same GET/no-store/same-origin options. Only two `api(` call sites exist in the block (status + dry-run). No retry, no polling, no mutation. |
| State across repaint | `draftCategory`, `draftBytes`, `preview` and errors live in `storageAdmissionUi`; the V7 15 s panel repaint re-renders the card from that state, keeping the select/input values and the preview. `paintStorageAdmission` restores focus/selection to the active control and the preview keeps its Check/Refresh focus. |

No cleanup/apply/delete button or link exists (`<a ` count 0 in the block, only Refresh + Check buttons); no approval
token is requested, minted or echoed. `sideEffects:false`, `deletionPerformed:false`, `cleanupNotOffered:true`,
`actionsAvailable:false` and `approvalToken:null` are enforced by the view validator — a response claiming side
effects/deletion/token is treated as an invalid shape and shown as section-local unavailable, never as status.

## 2. Rendered contract

The view (`storageAdmissionViewHtml(view, {locale})`, `data-sa="view" data-sa-pressure="<level>"`) renders, from the
returned response only (all dynamic values via `esc()`):

- **Pressure** banner (`data-sa-pressure-block`, `data-sa-pressure="ok|warn|critical|emergency"`): a text label
  `Pressure: OK / Warning / Critical / Emergency` + the raw level code + a decorative icon/colour class
  (`sa-pressure-<level>`) — **never colour-only**; the returned reason codes with localized text; a text
  “Within the device budget.” or “Over device budget by …” for `budgetExceededBytes` (real 0 shown as within).
- **Safety contract** (`data-sa-safety`): literal `sideEffects: false`, `deletionPerformed: false`,
  `cleanupNotOffered: true`, `actionsAvailable: false`, `approvalToken: null` (shown as none) with
  `data-sa-flag="<key>" data-sa-flag-value="<value>"`, plus the copy that this is read-only status/dry-run only,
  nothing is deleted/cleaned/applied/approved, and **cleanup is a separate owner-approved operation** not offered
  or linked on the card.
- **Snapshot** (`data-sa-snapshot`): total/free/used bytes (`data-sa-snapshot-total/free/used`), formatted bytes
  (`N,NNN B (~X GiB)`), used/free ratio (`93.52%`), source, `capturedAt` (`<time datetime dir="ltr">`), snapshot
  path (`data-sa-snapshot-path`, `<code dir="ltr">`).
- **Device policy** (`data-sa-device`): label, id, role, budget, min free floor, `admissionBlockAtOrAbove` badge
  (text + code), all six threshold fields (`data-sa-threshold="<key>"`) with `not set` for null thresholds.
- **Quota totals** (`data-sa-quota-totals`): categories / measuredCategories / usedBytes / capBytes / reservedBytes /
  overCapBytes / reclaimableBytes (KPI `data-sa-qt-*`) and `overCapCategories` labels + ids.
- **Inventory** (`data-sa-inventory`): supplied/not supplied, measured categories, capturedAt; when not supplied
  says category usage is unmeasured and admission fails closed.
- **All 11 categories** (`data-sa-cat="<id>" data-sa-cat-status="<status>"`): label, id, status text label
  (`unmeasured` / `within cap` / `over cap`), usedBytes, cap, reserved, reclaimable, status, admission block level,
  remaining-to-cap, over-cap-by, protected/evictable tags. **`usedBytes:null` renders “unmeasured”**
  (`data-sa-cat-used="unmeasured"`) and never 0; `measured:false` categories are never fabricated as measured.
- **Notes / limitations** (`data-sa-notes`, `data-sa-limitations-list`, `data-sa-notes-list`) with `dir="auto"` per
  returned line (the W845 contract text is English and stays so; static labels are EN+AR).
- **Dry-run form** (`data-sa-dry`): heading, read-only copy, `<label for="sa-category">` select with one
  `<option>` per returned category, `<label for="sa-bytes">` numeric text input, hint, Check button, form-error
  slot; `aria-describedby`, `aria-disabled` while preview loading, no automatic retries.
- **Dry-run result** (`data-sa-preview="1" data-sa-verdict="allowed|blocked"`, `role="status"`): verdict text
  “Allowed — dry-run only” / “Blocked — dry-run only”, request line (category label/id + bytes), KPI grid with
  `allowed`, `blocked`, `applied`, `categoryUsageMeasured`, `categoryUsedBytes` (null → unmeasured), projected
  category/free/device usage, min-free floor, cap, block level, pressure; localized reason chips for the returned
  `reasons` (`min-free-floor`, `pressure-*`, `category-cap`, `category-usage-unmeasured`,
  `invalid-category-usage`, …); `headroom` rows with **signed** byte deltas including
  `freeBytesAboveMinFreeFloor`, `categoryCapHeadroomBytes`, `deviceBudgetHeadroomBytes`; the “negative means the
  requirement is exceeded” note; a fail-closed note for unmeasured usage.
- **Errors**: section-local (`#sa-body`) only, with `data-sa-error-status` + `data-sa-error-code` and fixed text
  (never raw exception/policy/JSON): 400, 401, 403, 404, 503 (`config_unavailable` → “configuration is
  unavailable (HTTP 503)” / `snapshot_unavailable` → snapshot unavailable), 500, unexpected-shape
  (`ui/unexpected-shape` → “did not match the read-only shall.storageAdmission.v1 contract”). An error clears the
  view so no stale numbers sit beside a failure; Refresh recovers with one GET. Dry-run failures use a separate
  section-local `data-sa-preview-error` while the status view stays rendered; 400/503/shape handled; a later
  Check recovers.
- **Locale/RTL**: EN default; Arabic section `lang="ar" dir="rtl"` with Arabic labels (pressure/status, fields,
  errors, form, preview, notes headings); UTC times/ids/bytes keep `dir="ltr"`/`dir="auto"` spans. CSS uses
  theme variables only, logical inline properties, `list-style-position: inside` for mixed-direction lists
  (fixes a 6 px RTL list-marker overflow found in the live smoke), and 620/380 px breakpoints.
- **No charts, no canvas/svg; no `<a>`; no cleanup/apply affordance.**

## 3. Files

- `apps/local-runtime/src/v3-client.js` — new marked block `// W847-STORAGE-ADMISSION-UI-BEGIN … END`
  (~900+ lines: `SA_AR`, validator, renderers, state, gate, paint, loaders, dry-run) + additive integration:
  budget section append (keeping the W844 literal via `budgetLedgerForecastHtml`), settings-open loader call,
  delegated `data-sa-refresh` / `data-sa-check` click branches, category change handler, bytes input handler,
  and `#v3-storage-admission-form` submit handler. No other behaviour changed.
- `apps/local-runtime/src/v3-style.css` — appended W847 CSS block (theme variables, logical properties, pressure
  colour classes, category/preview grids, 620/380 px breakpoints, focus-visible ring).
- `apps/local-runtime/test/w847-storage-admission-ui.test.js` — **20 tests** (13 pure/static + 7 VM flow).
- `apps/local-runtime/test/w847-storage-admission-ui-live-e2e.test.js` — opt-in Chromium smoke (default skipped),
  1 test.
- `reports/evidence/storage-admission-ui-r243/` — `live-smoke.json` + `README.md` + 7 screenshots.
- this doc.

No `app.js`, backend, API, pin or R01 edits.

## 4. Tests

### 4.1 New unit/VM suite — `node --test apps/local-runtime/test/w847-storage-admission-ui.test.js`

**20 / 20 pass**. Pure block sliced from the real `v3-client.js`, fixtures from the real W845 `buildStorageAdmissionReport`
(synthetic local policy/snapshot/inventory), plus the real `v3-client.js` through the shared `_v3-client-harness.js`
with a mocked fetch boundary.

Coverage: envelope validation / malformed shapes (wrong schema/version, safety-flag violation, missing snapshot/
free, bad pressure/status/category usage/totals/inventory → section-local unavailable, never zeros); status summary
(pressure text + code, reasons, snapshot total/free/used/path/capturedAt, device label/budget/min-free/thresholds,
quota totals/over-cap categories, inventory, notes/limitations, explicit flags + copy, no action affordance);
all four pressure levels with text labels; unmeasured `usedBytes:null` → “unmeasured” never 0; sparse/optional
fields never crash/NaN; preview allowed/blocked verdict with actual `allowed`/`blocked`/`reasons` and signed
headroom; unmeasured dry-run fail-closed with null projected values; canonical byte validation (empty, `-1`, `+1`,
`1.0`, `1e3`, `01`, hex, spaces, comma, safe-integer max, over max) and category membership; 400/401/403/404/503
config/snapshot/shape + preview error + blocked renderers; hostile strings escaped everywhere; Arabic RTL + LTR
times/codes + Arabic button labels; blocked note reasons; static contracts (mounted in existing V7 budget
section; W844 literal preserved; exactly two GET sites; no timers, no non-GET literal, no raw fetch/WebSocket,
no external URL, no `<a>`, only Refresh + Check buttons, no cleanup/apply/token plumbing; CSS theme-only/logical/
no custom-property/transition, 620/380 breakpoints; settings counts 15/20/3 unchanged).

VM flow: Settings open sends **exactly one** GET (path/options asserted) then Refresh **one more**; no polling after
idle; 15 s V7 poll repaint does not re-fetch and preserves draft category/bytes (from state); search re-render does
not re-fetch; blocked sessions non-owner/signed-out/locked/pending send **zero** (gate reason asserted) and blocked
dry-run click sends zero; non-owner Settings open sends zero and the existing V7 owner block remains; 503
config_unavailable → 400 → 404 → malformed 200 → Refresh recovery, all section-local; dry-run explicit-only
(select/type never fetch), exact query, allowed/blocked/headroom, invalid input (empty/invalid/too big/unknown
category) sends no request, unmeasured fail-closed result, Refresh clears preview, only GETs on the documented
path; dry-run 400/503/shape stays section-local while status view remains, later Check recovers; Check is a
text/keyboard button with the 11 returned options; duplicate click while preview loading sends one GET; focus
returns to Check after repaint; header Refresh label returns to “Refresh” after loading.

### 4.2 Opt-in live Chromium smoke — `w847-storage-admission-ui-live-e2e.test.js` (**1 / 1 pass**)

```
SHALL_W847_STORAGE_ADMISSION_UI_E2E=1 \
SHALL_W847_STORAGE_ADMISSION_UI_E2E_SCREENSHOT_DIR=reports/evidence/storage-admission-ui-r243 \
SHALL_W847_STORAGE_ADMISSION_UI_E2E_EVIDENCE=reports/evidence/storage-admission-ui-r243/live-smoke.json \
node --test apps/local-runtime/test/w847-storage-admission-ui-live-e2e.test.js
```

Temp in-memory runtime + temp dataDir + dynamic loopback port; **real W845 route** with trusted server-owned
`storageAdmissionSnapshot` / `storageAdmissionInventory` seams (synthetic values, not a real statfs read; no
production data). Direct checks: 200/no-store/schema/critical/11 categories/flags/admission null; caches dry-run
blocked with 3 reasons; logs unmeasured fail-closed with null projected category; POST 404. Chromium (1440×900
→ 390×844): real Settings view → card inside budget section, 11 categories, 10 unmeasured, explicit flags and
copy, no overflow; **16 s wait** → no extra storage GET after the V7 15 s repaint; keyboard Refresh = one GET;
dry-run select/type = no request, Check = exact `?category=caches&bytes=1073741824` GET and blocked preview with
signed negative headroom; unmeasured logs result fail-closed; Arabic reload RTL + LTR times (no overflow);
390 px no section/doc overflow, 38 px Check; **explicitly labelled synthetic** 503 config_unavailable via
Playwright route (one request) → section-local error, no numbers, budget section intact; unroute + Refresh
recovers against the real route. `pageErrors: []`, `storageServerErrors: []`, 7 storage GETs (6 real + 1
synthetic), 7 screenshots. Console errors: 3 unrelated pre-existing `/api/v1/updates/status` 503s plus the
intentional synthetic storage-admission 503.

Live smoke found and fixed two real UI issues before final evidence: (a) after a V7 poll repaint during load
the header Refresh label stayed “Refreshing…” because the header is outside `#sa-body` — `paintStorageAdmission`
now syncs its text after load/completion; (b) RTL list markers (`li dir="auto"` in an RTL list) overflowed the
card by 6 px — `list-style-position: inside` for `.sa-reason-list`/`.sa-note-list`; AR 1440 section scroll is
now 0. Unit coverage for (a) was added.

### 4.3 Relevant existing suites (all pass unless noted)

- `w844-budget-forecast-ui.test.js` + `v7-controls-ui.test.js` + `w845-storage-admission-api.test.js` +
  `v10-p101-design-token-conformance.test.js` + the new W847 unit suite → **70 tests, 69 pass, 1 skipped, 0 fail**.
- 20-file V7/Settings UI batch (v65 settings/rtl, v62 registry, v7 controls/routing/schedules/mission/remote/
  context-backup/p012 qualification/p010 provenance ui, v10 p108 context-quality/project-health, stop-control,
  W834, W841, W844, W847 …) → **212 tests, 209 pass, 3 skipped, 0 fail**.
- 16-file API/settings/token/help UI batch (settings suites, W834, W841, stop-control, owner-only gating,
  release provenance, W845, design token, p108 ui …) → **144 tests, 140 pass, 4 skipped, 0 fail**.
- `node --check` v3-client.js + both W847 test files → OK. `git diff --check` clean. `node scripts/secret-scan.mjs`
  → passed, 0 findings (see commit note).
- **Expected pin failures (not edited here — w678/R01 refresh):** the six files holding the old v3-client
  hash/bytes/lines pin (`v7-help-pwr-v144`, `v10-help-pwr-v145-independent`, `v10-h08-help-ui-inventory-validation`,
  `v10-help-new-ui-triggers`, `v10-qa01-faultlab-wiring-independent-audit`,
  `v10-qa01-permission-rehearsal-wiring-independent-audit`) → **67 tests, 59 pass, 7 fail, 1 skip**; all 7
  failures are the old `b9dfc532…` / 3,190,513 B / 38,588 lines pin assertions now reading
  `02851506…` / 3,258,693 B / 39,549 lines. No handler/logic failure.

## 5. Evidence — `reports/evidence/storage-admission-ui-r243/`

| File | What it is |
|---|---|
| `README.md` | what is real vs synthetic, exact command, checks, caveats |
| `live-smoke.json` | machine-readable run: direct route checks, flow checks, requests, synthetic flag, screenshots, errors |
| `desktop-1440-storage-admission-real-critical-en.png` | REAL W845 route (synthetic snapshot/inventory seams) critical state, 1440 EN |
| `desktop-1440-storage-admission-real-categories-en.png` | REAL 11 category quota cards — caches measured/over-cap, others unmeasured |
| `desktop-1440-storage-admission-real-dry-run-blocked-en.png` | REAL dry-run caches + 1 GiB → Blocked, reasons, signed negative headroom |
| `desktop-1440-storage-admission-real-dry-run-unmeasured-en.png` | REAL dry-run logs + 1024 B → fail-closed unmeasured |
| `desktop-1440-storage-admission-real-critical-ar.png` | REAL Arabic RTL persisted-locale reload |
| `mobile-390-storage-admission-real-critical-ar.png` | REAL Arabic RTL at 390×844, no overflow |
| `desktop-1440-storage-admission-synthetic-503-en.png` | **SYNTHETIC** labelled 503 config_unavailable section-local error |

## 6. Stats / hashes for the w678 pin refresh

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `apps/local-runtime/src/v3-client.js` | **39,549** | **3,258,693** | `028515063f54b9f67f0196d4ed7191010d2dd05faabf05b4f1a273107160321a` |
| `apps/local-runtime/src/v3-style.css` | **2,763** | **226,074** | `4af48d1ab01c54387e7f9abd04c1b238875a9ae43f8b8215ae7b546e092727d9` |

Before this wave (base `aab75abd`): v3-client **38,588 lines / 3,190,513 B /**
`b9dfc532e6f7e5089e257a6378bf90929761a6662789d1ca08c7914cb6095904`**; v3-style **2,684 lines /
219,195 B / `2ab9cd176d02099dc1fad6c4ead0547febec084fbe46aa746ad3b778ff6d1f01`**.
`git diff --stat`: v3-client.js +962/−1 (net +961), v3-style.css +79 (append-only).
**No pins/R01 edits made here** — w678 must refresh its `v3ClientSha256` / bytes / lines literals.
`app.js` is unchanged.

## 7. Limits / residual

- Live smoke uses the **real W845 route** with trusted server-owned **synthetic snapshot/inventory seams** for
  deterministic critical/over-cap/unmeasured states — not a real `fs.statfs` read of the worktree volume. The
  real route + default policy + real statfs is covered by W845's API tests; a live Chromium smoke with defaults
  would show actual host free space (likely `ok` pressure / all unmeasured) and is a bounded residual rerun, not
  a known defect. The 503 config_unavailable screenshot is explicitly synthetic (Playwright fulfil); recovery
  after unroute uses the real route.
- No full L4; no push/PR/fetch/gh; no production data, credentials, provider calls or external network. No
  cleanup/apply endpoint is called by the card. Storage admission is read-only; Storage manager cleanup remains a
  separate explicit owner-approved operation and is not linked or offered here.
- `notes`/`limitations` strings come from the W845 contract and remain English (shown with `dir="auto"`); all
  static labels/statuses/reasons/errors are EN+AR. `dir="ltr"` spans keep times/ids/bytes readable inside RTL.
- The card stays a long, always-expanded section (no collapse) — V7's 15 s repaint rebuilds the panel, so
  state is kept in `storageAdmissionUi` and restored rather than relying on DOM `<details>` persistence.
- Local env only: untracked worktree `node_modules` symlinks were created (gitignored; not committed) so the
  real runtime/Chromium smoke could resolve workspace packages; `@shall/shall-marketplace` and
  `@shall/shall-commercial-terms` links were missing from the parent node_modules and were linked locally too.
  No repo dependency change.
