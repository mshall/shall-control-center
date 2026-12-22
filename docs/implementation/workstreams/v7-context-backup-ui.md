# V7 Data & Memory UI — owner-only Settings surface for Context Manager + encrypted backup / staged restore

**Status:** BUILT · VM_TESTED · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + loopback IdP + real w221 routes) — **not merged, not pushed**.
**Worker:** w224-context-ui · **Branch:** `swarm/v7-context-backup-ui` · **Base:** `6e61359` · **Worktree:** `.worktrees/worker-224-context-ui`
**Timeline:** tree `tree-5b69afa374319480` · tasks `c3-context`, `c4-backup-security`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | +1338 / −14: additive V7 Data & Memory Settings card, second additive sidebar group/nav (`data-v7-data-nav`), own search descriptor/flag, 9-route loader with fail-closed states, context entry create + approve/pin/review/exclude/revoke/delete/rebuild, retrieve/summarize results, provider policy view/set, read-only security, encrypted backup create/verify/preview/stage/commit/discard, retention plan/apply, passphrase-only-in-password-input handling and real-route refresh |
| `apps/local-runtime/src/v3-style.css` | +30: token-only V7 Data layout/table/result/source-list styles, one-column form rules at ≤620px, no fixed colours/external assets |
| `apps/local-runtime/test/v7-context-backup-ui.test.js` | **NEW** — 9 Node VM tests on the real client/CSS with mocked fetch, real w221 route paths and w221-shaped payloads |
| `apps/local-runtime/test/v7-context-backup-ui-live-e2e.test.js` | **NEW** — 1 opt-in Chromium E2E (`SHALL_V7_CONTEXT_BACKUP_UI_E2E=1`) using signed-in owner auth, temp in-memory runtime, loopback IdP and the real w221 routes |
| `reports/evidence/v7-context-backup-ui-live-e2e.json` | live E2E evidence (`ok: true`, checks, dialogs, screenshots, baseline count) |
| `reports/screenshots/v7-context-backup-ui-*.png` | 5 desktop 1440×900 + 2 mobile 390×844 live Chromium screenshots |
| `docs/implementation/workstreams/v7-context-backup-ui.md` | this handoff |

**No `app.js`, backend route, migration, v3-client route, `v7ContextBackup.js`, `v7-controls-ui` test or w223-owned file was edited.** Only additive client helpers/DOM attributes were added; existing w202/w220 selectors, IDs, arrays, counts and pinned texts are preserved.

---

## 1. What the user gets

**Settings → V7 Data & Memory** is a full-width supplemental card (`data-settings-card="v7-data"`, `id="v3-settings-v7-data"`), its own sidebar group (`data-v7-data-nav-group="v7-data"`) and one nav button (`data-v7-data-nav="v7-data"`), placed directly after the w220 V7 Controls card. It is searchable by its own descriptor (`v7 data`, `context`, `entries`, `backup`, `passphrase`, `restore`, `retention`, `security`, … plus Arabic keywords) and uses its own attribute namespace (`data-v7data-*`, checkbox `data-v7data-source`).

> **w202/w220 compatibility:** `SETTINGS_SEARCH_SECTIONS` stays 15, `SETTINGS_NAV_IDS` stays 20, `SETTINGS_PANEL_IDS` stays 3, `[data-settings-nav]` stays 20, `[data-v7-settings-nav="v7-controls"]` stays 1, `[data-v7-data-nav="v7-data"]` is 1. V7 Data is **not** in those arrays. It adds `v7DataMatch` to `filterSettingsSections` and its own attribute `data-v7-data-nav`; the w220 Controls attribute is untouched. Existing pinned search strings (`v7 controls` → `1 matching settings panel`, `logo motion` → `1 of 15 sections`, `sharing`/`capture` → `1 of 16 sections`, unmatched text) are unchanged (covered by tests).

`settingsNavHtml` additionally calculates the additive group's visible/current state; `updateSettingsNavActiveDom`, `setSettingsActiveNav`, `settingsAnchorForId`, `selectSettingsNav` and the Settings scroll spy include `v7-data`. Selecting its nav entry scrolls to + focuses the card and keeps `aria-current="true"` across re-renders.

### Owner-only note

The card always shows an owner-only note. `ownerOnlyUiAllowed() === false` (a positively identified signed-in non-owner) skips **all** V7 Data requests and shows a blocked note with no forms and no passphrase field. Any 401/403 response clears every section and shows the same blocked owner state.

---

## 2. Routes actually used (all existing w221 owner routes)

| UI action | Request |
|---|---|
| Open Settings / Refresh (no timer; on-demand only) | `GET /api/v1/v7/context/status`, `/context/entries?limit=500&includeDeleted=1`, `/context/policies`, `/context/audit?limit=30`, `/backups/status`, `/backups`, `/backups/sources`, `/backups/security`, `/backups/staging` (9 parallel GETs) |
| Create simple context entry (layer/category/title/content/topic/scope) | `POST /api/v1/v7/context/entries` — body `{layer, category, title, content, scope, topic?}`; no `actor`, `owner`, `trustLevel`, `approved` claim is sent (owner provenance is server-derived; created `proposed`) |
| Approve / Pin / Unpin / Review / Exclude / Revoke / Delete | `POST /api/v1/v7/context/entries/:id/approve` `{}` · `/pin` `{pinned:<bool>}` · `/review` `{}` · `/exclude` `{}` · `/revoke` `{}` · `/delete` `{}` (all after native confirm) |
| Rebuild context index (confirm first) | `POST /api/v1/v7/context/rebuild` `{}` |
| Retrieve (redacted excerpts) | `POST /api/v1/v7/context/retrieve` `{scope:{projectId\|workspaceId\|ownerId:…}, providerDestination, query?}` — never sends `currentRequirements` |
| Summarize (titles/metadata only) | `POST /api/v1/v7/context/summarize` `{scope, providerDestination}` |
| View provider policies / set policy | `GET /api/v1/v7/context/policies`; `POST /api/v1/v7/context/policies` `{projectId, approvedProviderDestinations:[…], sensitivity}` (comma-separated list deduped client side; empty list never sent) |
| Create encrypted backup | `POST /api/v1/v7/backups` `{sources:[server-owned ids], excludeGlobs?, passphrase?}` — no path/`includeSecretPaths` field exists in the UI |
| Verify archive | `POST /api/v1/v7/backups/:id/verify` `{passphrase?}` |
| Preview restore (full or selective) | `POST /api/v1/v7/backups/:id/preview` `{passphrase?, selection?, replacePaths?}` |
| Stage restore (confirm first) | `POST /api/v1/v7/backups/:id/stage` `{passphrase?, selection?, replacePaths?}` |
| Commit to restore directory / live profile | `POST /api/v1/v7/backups/staging/:stagingId/commit` `{target:'restore-dir'}` (1 confirm) or `{target:'live', confirm:true}` (2 confirms) |
| Discard staging (confirm) | `POST /api/v1/v7/backups/staging/:stagingId/discard` `{}` |
| Retention plan / apply | `POST /api/v1/v7/backups/retention/plan` `{keepLast?, keepDays?}` · `POST /api/v1/v7/backups/retention/apply` `{…plannedPolicy, confirm:true}` (confirm text lists removed ids/count) |
| Security epochs / revoked status | `GET /api/v1/v7/backups/security` only (read-only — the page never POSTs `/backups/security`) |

No new backend route, path parameter, archive download, optimistic local mutation or fake state was added. Every mutation re-reads all nine GET routes before painting; failed actions leave the server state unchanged and show the real error plus the refreshed prior state. A failed refresh clears only that section's previous data.

### Fail-closed states

- **401 / 403** → whole-card owner-only blocked state; all section data cleared; no forms, passphrase field, or live state.
- **404** → per-section `unsupported`; section data cleared, controls gone.
- **503** → per-section `unavailable`; section data cleared; other healthy sections stay.
- **Malformed / unexpected 200 payload** → per-section `invalid`; never rendered as values. Mutation 2xx payloads are validated too (unexpected shape = action failed).
- **`context/status` `ok:false`** → context + entries + policies + audit + query sections all fail as `unavailable` with the typed code, and all context state is cleared even if another route answered 200.
- **`backups/status` `ok:false`** → backups + sources + security + staging sections all fail closed and all backup state is cleared.
- **`GET /backups` invalid / 503** → `backups` section cleared/unsupported/unavailable; sources/security/staging remain independent and keep their real data.
- **Network failure** → per-section unreachable message; no stale data.
- **A fresh 200 refresh recovers** and clears section errors.

### No optimistic fake / refresh model

- `settingsV7DataUi` starts unloaded; loading shows honest placeholders per section (`data-v7data-loading="…"`). Forms appear only after their section's real GETs succeed.
- Each successful or failed mutation awaits a fresh 9-GET reload before the refreshed state is painted. `resetV7DataResults()` clears transient retrieve/summarize/verify/preview/stage/commit/retentionPlan/rebuild results at the start of every load; an action puts its result back only after the reload and only when the response was valid.
- The loader adds **no timers**. Manual Refresh + the delegated click handler use the same 9-route loader and keep in-progress text drafts.

---

## 3. Rendered content (only fields the routes expose)

| Section | Content |
|---|---|
| Context status | entry count, revision, index generation, policies count, audit count, cache summaries/retrievals, byStatus counts, state key/schema/version/savedAt |
| Context entries | table with **Entry (id/title/category/topic/stale/redaction summary), Layer, Scope, Status, Trust, Pinned, Actions**; filter by text/layer/status (client-side, from the 500-limit loaded list); content-free deleted tombstones; create-simple form (layer, category, scope id, run id shown for `run_state`, title, topic, content); Rebuild button + result |
| Retrieve result | allowed/denied badge, scope/destination/revision/query; counts; readable **server-redacted excerpt** per item (`[REDACTED:kind]`), per-item trust/pinned/stale/truncated/overridden, contradiction details; policy-denial message + approved destinations, zero items |
| Summarize result | allowed/denied; totals, stale, pinned, byLayer/byTrust; title/metadata-only entry list (the API returns no content) |
| Provider policies | list of projectId, sensitivity, approved destinations, updatedAt; unset-policy message says local only (fail closed); simple set form |
| Context audit | newest-first content-free audit records (limit 30): action, seq, time, entryId/projectId, actor, layer/status/trust, field names for edits |
| Backup status | backupCount/stagingCount, state key/schema/version/savedAt, archive/staging/restore dir names, securitySource, passphrase-seam-configured flag, profileDirConfigured, last retention, runtimeInactive/requiresReconciliation + honest safe-snapshot / live-DB / runtime-collections limits |
| Backup sources & create | source checklist with label/id/kind/available/fileCount/bytes, default exclusions; create form with **`<input type="password">` passphrase**, optional exclude globs, source checkboxes only (no paths) |
| Backups & archives | each archive: id, createdAt, bytes, sources, archive file name + sha256 prefix, manifest `<details>` (paths/sizes + excluded path/rule only), Verify / Preview restore / Stage restore; plus restore `selection` and `replacePaths` inputs; verify summary; preview (ok/issues/checks/summary/action table/security epochs); stage result; commit result (`restoredPaths`/`keptCurrentPaths`/`preservedFiles`/`liveAppliedPaths`/restoreDir, hashes only) |
| Restore staging | stagingId, archiveId, createdAt, staged/preserved counts, selection/replacePaths summary, committed badge/target/time; Commit to restore dir, Apply to live profile…, Discard buttons on uncommitted rows only; committed rows have no repeat-commit buttons |
| Retention | keepLast/keepDays form → Plan retention; plan result (kept/removed ids, policy, nothing-deleted-yet); Apply button appears only with a plan |
| Security | access/device/publication epochs, ledger source/state key, revoked subjects (id/subject/revokedAt), published keys; read-only note says POST /backups/security is not called |

### Passphrase handling

- The only home of the passphrase is a real `<input type="password" id="v3-v7data-passphrase" autocomplete="off">` rendered with **no `value` attribute**. It is **not** part of `settingsV7DataUi` (`backupForm` has no passphrase field) and has no `data-v7data-field` handler.
- At submit time the client reads `input.value`; if it is non-empty but <12 chars it clears the field and sends nothing. If it is empty and the runtime reports `passphraseSeamConfigured:false`, it clears and sends nothing (nothing is guessed).
- The value is sent only in that one JSON request body; the local body object's `passphrase` is deleted in `finally`, the input is cleared after every attempt (create/verify/preview/stage), and `loadSettingsV7Data` also clears it at every load start. `paintSettingsV7DataPanel` deliberately does not restore the password field's value on repaint.
- The client never logs, never writes it to localStorage and never renders it into HTML/notices/errors. The VM + live tests assert it is absent from DOM text, client state JSON, localStorage, evidence JSON, request URLs and `/backups` response text, and that `includeSecretPaths` is never sent.
- No raw archive bytes, download link, passphrase echo or archive path field exists in the card. The live test checks `/backups` response text and DOM text for the synthetic passphrase (false).

### Confirmations (native `confirm()`, cancel sends nothing)

Approve · Pin/Unpin · Review · Exclude · Revoke · Delete · Rebuild · Stage restore · Commit to restore dir (1 confirm) · **Apply to live profile (2 confirms: live-write warning + final confirmation)** · Discard staging · Apply retention (message lists the archive count + ids). The live E2E records 15 confirm dialogs, including two for the live commit, one for restore-dir commit, one for stage, one for discard and one for retention apply.

---

## 4. Verification

| Command (from the worktree) | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` / the two new tests | pass |
| `node --test apps/local-runtime/test/v7-context-backup-ui.test.js` | **9 tests, 9 pass, 0 fail** |
| Combined settings/V7 VM run: `v7-context-backup-ui`, `v7-controls-ui`, `v65-settings-ux`, `v65-rtl-settings-ui`, `v64-capture-routes`, `v64-shares-ui`, `v65-settings-registry`, `v65-models-marketplace`, `v7-context-backup-wiring` | **71 tests, 71 pass, 0 fail** |
| `SHALL_V7_CONTEXT_BACKUP_UI_E2E=1 SHALL_V7_CONTEXT_BACKUP_UI_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V7_CONTEXT_BACKUP_UI_E2E_EVIDENCE=reports/evidence/v7-context-backup-ui-live-e2e.json node --test --test-reporter=spec apps/local-runtime/test/v7-context-backup-ui-live-e2e.test.js` | **1 test, 1 pass, 0 fail**; Chromium 161.0.8219.4; 7 screenshots; evidence `ok: true`; 0 page errors; only baseline updates 503s (2) |
| Regression: w220 live E2E `SHALL_V7_CONTROLS_UI_E2E=1 …` (temp output paths) | **1 pass** after this change |
| Regression: v65 settings live E2E `SHALL_V65_SETTINGS_UX_E2E=1 …` (temp output paths) | **1 pass** after this change |
| `npm test` (all workspaces) | **tests 2322 · pass 2287 · fail 0 · cancelled 0 · skipped 35**, exit 0, ~63s; `@shall/local-runtime` tests 1122 · pass 1089 · skipped 33 |
| `node scripts/secret-scan.mjs` | secret scan passed: 1245 tracked text files, 0 findings |

The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp churn from an existing test); it was reverted with `git checkout --` and is not part of the commit.

### What the 9 VM tests cover

1. **Static** — all real w221 route strings, additive card/nav IDs, canonical 15 / legacy 20 / supplemental 3 unchanged, `v7-data` not in the pinned arrays, `includeSecretPaths:` never sent, token-only responsive CSS with no hex / url / @import.
2. **Nav/search** — grouped `data-v7-data-nav-group`, 20 legacy nav + 1 V7 Controls + 1 V7 Data, 15 canonical cards, default Account current, own `v7DataMatch`, V7-only query status `1 matching settings panel`, `1 of 21 matching` nav count, pinned legacy strings/counts unchanged, select nav + current survives re-render, only one additive entry current.
3. **Load/render** — loading placeholders, exactly the 9 real GETs with query strings, context status counts/revision/byStatus, entries table layer/scope/status/trust/pinned/redaction, action button gating by status, create form, policies local-only empty state, newest-first audit, backup status counts + honesty text, sources defaults/disabled unavailable, backup row + manifest paths/exclusions, staging row + commit buttons, security epochs/revoked/published read-only, retention form, prefilled scope ids, password input without value, passphrase never in state/HTML/localStorage, no leaked template placeholders.
4. **Context mutations** — invalid create/run_state sends nothing, exact create body + no identity fields, refreshed state, 9 GETs after every mutation, approve/pin/review/exclude/revoke/delete exact routes + bodies (incl. `{pinned:true}` and external approve → reviewed), delete tombstone, cancelled confirm sends nothing, failed action shows 409 code and does not optimistically change state, unexpected 2xx rejected, rebuild confirm + exact `{}` + indexGeneration +1 from refresh + result, no forbidden fields ever posted.
5. **Retrieve/summarize/policy** — invalid scope sends nothing; exact retrieve body without `currentRequirements`; allowed result renders redacted `[REDACTED:email]` excerpt and counts; denied destination renders policy denial with zero items; summarize exact body + metadata-only entries + denied state; invalid empty policy sends nothing; policy save exact body incl. deduped destinations; refreshed policy list; previously denied destination allowed after policy change.
6. **Backups** — default source selection, missing/weak passphrase sends nothing and gets cleared with no echo, create exact body `{sources, excludeGlobs, passphrase}`, 9 GETs after, passphrase absent from state/HTML/storage/URLs, wrong passphrase → real 400 `ERR_BACKUP_AUTH_FAILED` error + cleared, right pass verify, invalid selection / replace outside selection send nothing, selective preview exact body + summary/notSelected + add action, replace preview replace action, blocking-issue preview (200 `ok:false`) rendered as issues, stage confirm cancel/confirm + exact body + result + refreshed staging list, unexpected 2xx rejected, 409 stage error adds no staging after refresh.
7. **Staging/retention/security** — restore-dir commit confirm + exact `{target:'restore-dir'}` + result + committed row has no buttons; double-confirm live commit (declining either sends nothing) exact `{target:'live', confirm:true}` + liveAppliedPaths + live notice; failed live commit 409 → no optimistic commit, staging stays uncommitted; discard confirm + exact `{}` + row gone; retention no-policy/zero rejection sends nothing, plan exact `{keepLast:1}` with nothing deleted, cancel apply sends nothing, confirmed apply `{keepLast:1, confirm:true}` deletes and refreshes, apply-without-plan sends nothing; security read-only with epochs/revoked/published and no POST to the ledger.
8. **Fail closed** — 403 block + cleared state + no forms/passphrase/live state → recovery; 401 sign-in message; non-owner sends zero context/backup requests; per-route 404/503/malformed clears only failing entries/status/policies while audit + query stay; `context/status ok:false` fails the whole context family (incl. query) and clears even 200-returned entries; `backups/status ok:false` fails the whole backup family; malformed/503 backup list clears list/status only; mid-view 403 blocks and clears; recovery clears all errors.
9. **Refresh** — manual refresh re-reads exactly the 9 data GETs sorted, read-only (0 POSTs), preserves entry/retrieve drafts, clears transient results, clears the password field, loadedAt advances, adds no timers; delegated Refresh click uses the same loader; changed real state is painted after refresh.

### Live E2E evidence (signed-in owner, real w221 routes)

`reports/evidence/v7-context-backup-ui-live-e2e.json` records `ok: true`, Chromium 161.0.8219.4, and:

- sign-in via loopback IdP; workspace id from the signed-in route; one real owner project created via `POST /api/v1/projects` with `workspaceId`;
- Settings nav counts: 20 legacy + 1 V7 Controls + 1 V7 Data + 15 canonical cards; search `v7 data` → card/nav visible, Controls/Account hidden, status `1 matching settings panel`, `1 of 21 matching`, search keeps focus; clear + nav click focuses `#v3-settings-v7-data` and sets `aria-current="true"`;
- `POST /context/entries` 201: entry `ctx-000001` proposed/trusted, owner = bootstrap owner id, source owner, runtime redacted an email to `[REDACTED:email]` and the raw email is absent from DOM; approve/pin/review via the UI with confirm; `lastReviewedAt` set; second entry `ctx-000002`: exclude → revoke → delete → tombstone `content:null/title:null` rendered without content;
- retrieve `cloud-x` before policy → `allowed:false`, `provider_destination_not_approved`, 0 items, denial rendered; summarize → allowed, entry listed; policy saved (`local, cloud-x`) → shows in list; rebuild → indexGeneration 0→1 with confirm; retrieve `local` after policy → allowed, returned 1, `[REDACTED:email]` excerpt rendered, raw email absent; audit records (approve, policy_update, …) rendered;
- seeded security ledger via real `POST /backups/security` (epochs access 1 / device 2 / publication 0, revoked-live-1) then read-only display; `passphraseSeamConfigured:false`;
- backup create: unchecked safe-snapshot → sources `['settings','attachments']`, `excludeGlobs:['*.log']` excluded `notes.log` (manifest 3 files, no notes.log, no snapshot file); passphrase cleared after submit and absent from DOM text / localStorage / `/backups` response text / evidence JSON;
- verify with typed passphrase; then live profile mutated (brand.json newer, welcome.txt removed) → full preview showed brand `keep-current` (`current-newer`) + welcome `add`; selective preview of welcome only → 1 add, 2 not selected; staged that 1-file selection; commit restore-dir wrote `v7-backup-restore/<stg>/files/profile/attachments/welcome.txt` with original content and left the live file absent; committed row had no commit buttons;
- second stage (all files, `replacePaths:['profile/settings/brand.json']`) → 2 staged files; live commit with two confirm dialogs → live `brand.json` restored to original backup content and live `welcome.txt` recreated (original content);
- second backup after advancing injected clock +60s; stage → discard removed its row; retention plan keepLast 1 → planned remove = older backup1, kept = backup2, archive count still 2; confirmed apply → count 1 → only backup2; row list refreshed;
- mobile 390×844: nav starts collapsed, toggle opens, V7 Data nav click focuses the card, view overflow 0 and document overflow 0 (card width 366), `.v7d-table-wrap` scrolls its own 390px content without page overflow; 2 mobile screenshots; desktop 1440×900 screenshots of context, query result, backups/preview, live commit and retention plan;
- 15 auto-accepted native confirm dialogs (listed in evidence); 0 page errors; 0 request failures; server errors only the pre-existing `503 /api/v1/updates/status` baseline (2, counted and excluded); console errors = 2 matching baseline; no V7 Data route error.

**Screenshots:** `v7-context-backup-ui-desktop-context.png`, `…-desktop-context-query.png`, `…-desktop-backups.png`, `…-desktop-live-commit.png`, `…-desktop-retention.png`, `…-mobile.png`, `…-mobile-entries.png`.

**Environment / limits of the proof:** temp in-memory SQLite + fresh temp data dir; seeded synthetic profile files (`brand.json`, `capture-settings.json`, `attachments/welcome.txt`, `attachments/notes.log`); injected `v7Now` clock advanced +60s before the second backup; deterministic C2 seams only so the pre-existing w220 V7 Controls card loads cleanly without probing the real host (the V7 Data routes never use them); synthetic passphrase typed into the password input; security metadata seeded through the real owner POST route.

---

## 5. Deliberate limits (do not overclaim)

- **No new backend / scheduler / key management.** The UI calls only existing w221 routes. No background backup, auto-retention, key rotation/escrow/keychain, archive download/upload, off-device copy, compression/streaming, or cross-process lock is added or claimed.
- **Security ledger is read-only here.** Epoch/revocation mutations remain available only through the existing owner API (`POST /api/v1/v7/backups/security`); the UI never calls it. An injected authoritative security seam (tests) is not offered as a UI control.
- **Context editing/transfer/expire/export are not exposed.** The simple UI covers create, approve, pin/unpin, review, exclude, revoke, delete, rebuild, retrieve, summarize, provider policy view/set and audit; edit/transfer/expire/export/diagnostics remain API-only. Content redaction happens in the runtime (deterministic pattern-based, not a guarantee for unlabelled free text); the UI only displays what the routes return.
- **No `currentRequirements` UI** — the client never sends it; retrieve/summarize rely on server-authoritative requirements (none supplied by HTTP in this slice).
- **Retention apply re-evaluates the policy on the server** (same planned `keepLast`/`keepDays` body + `confirm:true`). If the file/archive set changed since planning, the notice admits the removed set differed from the earlier plan.
- **Live commit safety** — two native confirms plus body `confirm:true`; the server still re-checks security/revocation/staleness and refuses virtual snapshot entries/database paths. The UI also requires `replacePaths` for an explicit replace; differing live files otherwise stay `keep-current`. A keep-current path is never staged by the server (restore-dir preview also shows it).
- **Restore is scoped to the server-owned catalog** (profile settings files + attachments/previews/game-projects + redacted safe-snapshot). The live SQLite database is not in the catalog; safe-snapshot is a privacy-filtered JSON snapshot, not a lossless SQL restore; runtime collections (schedules/devices/approvals/in-flight writes) are not restored or activated. No real host/phone/screen-reader/pixel-diff baseline is claimed — headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only.
- **Passphrase limitations** — the runtime's own seam/validation still governs strength (≥12 chars), KDF, and errors. The client clears its password field on every load/attempt, but a browser's own autofill/password-manager behaviour and JS memory are outside this claim. The UI never offers `includeSecretPaths`.
- **Entry list cap** — the client requests `limit=500&includeDeleted=1`; filters are client-side over that loaded page. Server `list()` returns at most 500; audit shows the latest 30 of the total.
- **No polling** for V7 Data (manual Refresh + post-mutation reload). The existing w220 V7 Controls 15s poll is untouched.
- **Static assertions** in the test suite pin source markers (including `includeSecretPaths:` absence). Renaming the attributes or text could require updating tests.

---

## 6. Integration notes

- Only `v3-client.js` / `v3-style.css` overlap with other frontend slices. The V7 Data block is self-contained and placed **after** the w220 V7 Controls block and before `// V6.5 — Settings → Models`, so the w220/w202/capture/shares static source slices keep their previous boundaries. Keep it out of those slices when rebasing.
- Additive hooks in existing Settings code: `SETTINGS_V7_DATA_SEARCH` const + `v7DataMatch` in `filterSettingsSections`; one term in `settingsSearchStatusText`'s supplemental branch; `settingsNavDescriptor/Visible/EntryVisible` branches; `settingsNavHtml` computes its own visible/current group (`data-v7-data-nav-group`, `data-v7-data-nav`) and counts it only when the filter is active; selectors for active/scroll-spy include `v7-data`; `renderSettings` inserts `${settingsV7DataHtml(settingsFilter)}` after V7 Controls; `loadCurrentView` (Settings) and `openAccountSettings` call `loadSettingsV7Data(...)`; delegated click/submit/input/change handlers route the `data-v7data-*` actions. `SETTINGS_NAV_IDS`, `SETTINGS_NAV_GROUPS`, `SETTINGS_PANEL_SEARCH`, `SETTINGS_PANEL_IDS` and the canonical 15 descriptors were **not** modified.
- `v7DataClearPassphrase()` runs at load start; both loaders run in parallel on Settings open (V7 controls' requests still happen as before). The w220 live E2E + v65 settings live E2E were re-run as regressions after this change (1 pass each, temp outputs).
- Handoff to integrator: inspect `git diff --stat`, run the targeted suites and the live E2E above, then merge `swarm/v7-context-backup-ui`; no servers, browsers or background processes were left running.
