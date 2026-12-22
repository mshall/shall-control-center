# V6.4 §9 U04 capture live E2E — real Chromium + temp runtime/SQLite through 0065

**Worker:** w136-capture-e2e · **Branch:** `swarm/v64-capture-e2e` · **Worktree:** `.worktrees/worker-136-capture-e2e`
**Base:** `02c4c73` · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-capture-e2e`
**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4) · **not merged, not pushed**

**Scope files (NEW only — the commit contains exactly these):**

- `apps/local-runtime/test/v64-capture-live-e2e.test.js`
- `reports/evidence/v64-capture-live-e2e-2026-12-22.json`
- `reports/screenshots/v64-capture-live-e2e-*.png` (11 files)
- `docs/implementation/workstreams/v64-capture-e2e.md` (this handoff)

No product file was edited (no `app.js`, `v3-client.js`, `v3-style.css`, `captureService.js`,
`capturePolicy.js`, manifest, migration, or Swift/native file). No owner data or owner port
was used. `node_modules` was copied from the main checkout only to run the suite; it is
git-ignored and is not part of the commit. No merge, push or main edit.

## 1. How to reproduce

```bash
# from this worktree, repo root
SHALL_V64_CAPTURE_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test --test-reporter=spec apps/local-runtime/test/v64-capture-live-e2e.test.js
# ✔ … 6.6 s · tests 1 · pass 1 · fail 0 · skipped 0

# default mode is an opt-in skip (reason text, not a pass):
node --test apps/local-runtime/test/v64-capture-live-e2e.test.js
# skipped 1 — "opt-in live capture E2E: set SHALL_V64_CAPTURE_E2E=1"

# full local-runtime suite (this is where opt-in tests skip)
node --test apps/local-runtime/test/*.test.js
```

Playwright is **not** added as a repository dependency. `playwright-core` resolves from
`SHALL_PLAYWRIGHT_CORE_PATH`, normal module resolution, or the existing
`/tmp/w47-pw/node_modules/playwright-core` install. The run above also passed without
`SHALL_PLAYWRIGHT_CORE_PATH` (normal resolution worked in this worktree).

Outputs default to the checked-in evidence/screenshot paths; optional overrides:
`SHALL_V64_CAPTURE_E2E_EVIDENCE=…` and `SHALL_V64_CAPTURE_E2E_SCREENSHOT_DIR=…`.

## 2. What the test sets up (no mocks)

| Piece | Value in the run |
| --- | --- |
| Runtime | real `createApp()` in-process, `serve({ port, hostname: '127.0.0.1' })` on a reserved dynamic port, `autoStartScheduler: false` |
| DB | temp `mkdtemp` **SQLite file**, real migrations, head `0065_v64_ownership_columns` (65 applied) |
| Data/repo | fresh temp data dir; temp git repo with `notes.txt` (65 bytes), `nested/plan.md`, mutation files and an in-repo symlink `alias-notes.txt → notes.txt`; an `outside/outside.txt` sibling that must never be previewable |
| Auth | auth gate configured; `SHALL_GOOGLE_*` points at the **gated loopback test IdP** (`SHALL_TEST_ONLY_IDP=1` only at construction, `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`); two verified accounts (owner A, recipient B) |
| Project | `POST /api/v1/projects` with `repoPath` (real API); DB rows assert `projects.repo_path` **and** `repositories.local_path` are the canonical temp repo (the server-derived roots) |
| Shares | real `POST /api/v1/shares`: project **write** for B (capture admission) + workspace **read** for B so its sidebar/settings boot in the shared workspace. Only the project write grant is used for capture (`w58_proj_…` grant id). |
| Origins | `SHALL_CAPTURE_ALLOWED_ORIGINS` set to the exact local origin `http://127.0.0.1:<port>`; no wildcard |
| Updates root | temp `initializeInstall` 1.0.0 under `SHALL_UPDATE_ROOT` so opening Settings does not add an unrelated missing-root 503 |
| Browser | headless Chromium via `playwright-core`, 1440×900, light colour scheme; two contexts (owner A via UI sign-in, recipient B via `test_user=1` loopback IdP) |

Every `SHALL_*` env key is cleared for the duration and restored in `finally`; temp dirs,
SQLite handle, server, IdP and browser are closed/removed. Session cookie values and the
test client secret are kept out of the evidence (the writer refuses to write if one appears).

## 3. What the real browser verified

| Area | Evidence from the live run |
| --- | --- |
| Sign-in + boot | `/v3` shows the real sign-in landing; owner signs in through the UI button → `/api/v1/auth/google/start` → loopback IdP → callback → `/v3`; sidebar workspace is the temp ws; owner account name shown. |
| Settings → Capture & consent | Settings search `capture` → **`1 of 16 sections`**; only the capture card matches; `Open Capture & consent…` opens `#v3-capture-surface`. **Opening issues exactly `GET /api/v1/capture/opt-in` (200) and no preview POST**; both checkboxes default unchecked; owner controls are enabled. `GET /opt-in` before the click = `{finder:false, screenshots:false}`. |
| Explicit opt-in | Owner checks the two checkboxes: `PUT /api/v1/capture/opt-in` bodies are exactly `{finder:true}` then `{screenshots:true}`; server state becomes both true; the panel shows the "Capture opt-in updated (in memory only)" notice. |
| Finder preview (existing file) | Submitted via the **in-repo symlink alias** with action `add_to_workspace` + relative destination `imports/w136-capture-notes.txt`. Request body is exactly `{userInitiated:true, workspaceId, action, selection:[alias], destination}`. Response: state `previewed`, 64-hex digest, **canonical** `resources[0].path = …/repo/notes.txt` (`canonicalPath` same; alias is not the resource), `notes.txt` file 65 bytes, destination `{relative, root, path}`, flags `selectedResourcesOnly:true`, `backgroundCapture:false`, `clipboardPolling:false`, `requiresExplicitConsent:true`, `writesWorkspace:true`, `requiresDestination:true`; `dispatch:null`. Panel text shows the canonical path, relative destination, digest and flags; it does **not** contain the alias path or the outside-root path. |
| Nonexistent selection (honest) | Via the real UI with a missing file: **400 `capture/resource-unavailable`**; the panel shows `a selected resource is not available [capture/resource-unavailable]`, clears the previous preview (`[data-capture-empty]`), no stale state badge. |
| Consent → dispatch metadata | After a fresh preview, `Consent & create dispatch metadata` posts exactly `{digest:<current previewDigest>, confirm:true}` → 200 `consented`; `consentId === dispatch.dispatchId`. Dispatch flags `selectedResourcesOnly:true`, `backgroundCapture:false`, `clipboardPolling:false`, `writesWorkspace:true`, `requiresDestination:true`; `grantId` prefix `w58_ws_`; destination relative; no `executor` field. Panel shows **"No executor is wired to this plan."** and the flag rows. |
| Dispatch re-read + complete | `Re-read dispatch metadata` → `GET /api/v1/capture/consents/:id/dispatch` 200 with the same dispatch id; `Mark complete` → 200 `completed`, `dispatch:null`, panel gone; a later dispatch GET → **409 `capture/invalid-state`**. |
| Screenshot metadata + origin allowlist | Foreign origin via UI → **400 `capture/origin-not-allowed`** shown with its code. Exact local origin (from `SHALL_CAPTURE_ALLOWED_ORIGINS`) accepted: 800×600 png, byteLength 2048, crop `100,50,400,300`, one redaction (`account email`) — the request body carries exactly those metadata fields plus `userInitiated:true` and `permission:'not-determined'`. Preview shows origin, MIME/dimensions/bytes, crop, redaction; `permission.state='not-determined'`, `satisfied:false`, `requestable:true`; **Consent button is `disabled`**. |
| Permission request / resolve | Click "Request screen-recording permission (state only)" → 200 `permission_pending`; grant button → `POST …/permission/resolve {granted:true}` → 200 `previewed`, `permission.state='granted'`, `satisfied:true`, **a new digest** (shown in the panel) and Consent now enabled. Consent posts the new digest → `consented`; dispatch screenshot origin = the exact local origin, crop `100,50,400,300`, redactions 1; no pixels/data URL; panel "No executor is wired to this plan." |
| Revoke + audit | On the consented screenshot preview: fill reason → `Revoke` → 200 `revoked`, `dispatch:null`, dispatch panel gone, Consent gone; dispatch GET → **409 `capture/invalid-state`**. `Refresh audit` is scoped by `previewId` and returns `preview_created, permission_requested, permission_resolved, consent_granted, preview_revoked`; the revoke reason appears sanitized; **no repo path, file name or digest** in any event or in the audit panel text. |
| Permission denied | New screenshot preview → request → `resolve {granted:false}` → 200 **`denied`**; `Consent` and dispatch panel absent. |
| Cancel / deny (Finder) | Two fresh UI previews, reason filled: Cancel → 200 `cancelled` with `{reason}`; Deny → 200 `denied` with `{reason}`; no Consent button in either state. |
| Post-preview change → 403 revoked | Three separate UI previews then a state change: **(1) delete**, **(2) size grow**, **(3) replace the previewed file with a symlink to the outside file**. Each consent click → **403 `capture/authorization-revoked`, `reason:'path-changed'`, `previewId`**, preview GET state **`revoked`**, dispatch `null`; UI shows `… [capture/authorization-revoked]`, the revoked badge, no dispatch panel and no Consent button. |
| Audit sink (DB) | `audit_events` capture rows exist (26 in this run) across `capture.preview_created`, `…consent_granted`, `…dispatch_completed`, `…preview_revoked`, `…preview_denied`, `…preview_cancelled`, `…permission_requested`, `…permission_resolved`, `…opt_in_changed`; every `payload_json` parses; **no repo path, file name, digest, `data:image` in any payload**. Owner global audit also includes `opt_in_changed`. `captureService.status().auditSink.failures === 0`. |
| Two accounts (B) | B signs in through the same loopback IdP in a second browser context; the shared workspace boots. Settings → Capture panel: both opt-ins show checked (process-wide) but **disabled**, "Only the instance owner can change capture opt-in." is shown; `GET /opt-in` says `owner:false`. B previews the shared project's `notes.txt` via the real UI → 200 `previewed` with a **`w58_proj_…` write-share grant**. B cannot read A's preview or A's audit (**404**), cannot `PUT /opt-in` (**403 authz/forbidden**). After the owner revokes the project share: B's consent click → **404 `capture/not-found`** with the error shown in the UI, and a fresh B preview → **404 `authz/not-found`**. |
| No capture bytes / clipboard | 30 capture exchanges checked across the flow: every response `cache-control: no-store`; every response/request body is metadata-only (no `dataUrl`, `pixels`, `bytes`, `base64`, `clipboard*`, image data URL or base64 image); page probes record **0 clipboard calls and 0 getDisplayMedia calls** on both pages; the capture UI source block contains no `navigator.clipboard`, `getDisplayMedia`, `toDataURL`, `data:image` or `readText(`. |
| Diagnostics | Owner: **0 JS page errors**; 5 standard Chromium resource logs for the 5 deliberate 4xx responses (1 missing-file 400, 1 foreign-origin 400, 3 post-preview consent 403), no other console errors; unexpected HTTP errors: 0; only one optional GET `ERR_ABORTED`. Recipient: **0 JS page errors**, 8 expected 403 background reads from the read-only workspace share (models/roles/inbox/plugin adapters/migration status/updates), and the deliberate 404 consent log. |

## 4. What "no absolute path leak" means in this run

The consent sheet **intentionally displays the canonical absolute path it is asking the owner to
consent to** (`…/repo/notes.txt`) — this is the `v64-capture-routes` UI contract and what the
screenshot `v64-capture-live-e2e-ready.png` shows. The test asserts:

- the shown path is the **canonical** target inside the approved project repo root (not the
  alias that was typed: the alias path is absent from the preview panel);
- the **relative destination** (`imports/w136-capture-notes.txt`) and the exact allowlisted
  screenshot origin are shown;
- the outside-root sibling path never appears in the preview;
- the **redacted audit panel/events and `audit_events` payloads** contain no absolute path,
  no file name and no digest (`assertRedactedCaptureEvents` + DB scan).

If "no absolute path leak" was meant to say no absolute path may be visible in the consent
sheet at all, that is a product change (the current UI design deliberately shows it). No
such change was made and no product code was edited.

## 5. Screenshots (all 1440×900, headless Chromium)

| File | Shows |
| --- | --- |
| `reports/screenshots/v64-capture-live-e2e-ready.png` | Finder preview ready: canonical target + relative destination + full digest + all four guarantee flags; both opt-in checkboxes on; Consent button enabled |
| `reports/screenshots/v64-capture-live-e2e-unavailable.png` | nonexistent selection → `capture/resource-unavailable` error, empty preview state, no stale badge |
| `reports/screenshots/v64-capture-live-e2e-dispatch.png` | Finder consented dispatch metadata: flags true/false, grant, "No executor is wired to this plan." |
| `reports/screenshots/v64-capture-live-e2e-screenshot-permission.png` | screenshot preview `not-determined`: metadata/crop/redaction, request-permission button, Consent disabled |
| `reports/screenshots/v64-capture-live-e2e-screenshot-ready.png` | permission granted: new digest, Consent enabled |
| `reports/screenshots/v64-capture-live-e2e-screenshot-dispatch.png` | screenshot dispatch metadata: origin, crop, redactions 1, "No executor is wired to this plan." |
| `reports/screenshots/v64-capture-live-e2e-audit.png` | audit panel after revoke: redacted `preview_created → consent_granted → preview_revoked` events |
| `reports/screenshots/v64-capture-live-e2e-screenshot-denied.png` | permission resolved false → `denied`, no consent action |
| `reports/screenshots/v64-capture-live-e2e-refusal.png` | post-preview delete → 403 `capture/authorization-revoked`, state revoked, no dispatch, consent gone |
| `reports/screenshots/v64-capture-live-e2e-recipient.png` | recipient B previewing the shared root (project write share) |
| `reports/screenshots/v64-capture-live-e2e-recipient-revoked.png` | B after share revoke: red 404 `capture/not-found` error; note the stale preview badge/Consent button (see §7) |

## 6. Verification runs (this worktree, 2026-12-22)

```bash
node --check apps/local-runtime/test/v64-capture-live-e2e.test.js          # OK

SHALL_V64_CAPTURE_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test --test-reporter=spec apps/local-runtime/test/v64-capture-live-e2e.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · ~6.6 s · Chromium 161.0.8219.4

SHALL_V64_CAPTURE_E2E=1 node --test apps/local-runtime/test/v64-capture-live-e2e.test.js
# same pass without SHALL_PLAYWRIGHT_CORE_PATH (normal resolution found it)

node --test apps/local-runtime/test/v64-capture-live-e2e.test.js
# skipped 1 — opt-in (default mode)

node --test apps/local-runtime/test/*.test.js
# EXIT 0 · tests 862 · pass 844 · fail 0 · skipped 18 · ~42 s
#   (was 861 / 844 / 17 before this file; the new opt-in test is the added skip)
#   includes the 9 v64-capture-routes.test.js tests: 9 pass
```

The evidence JSON is written by the test run itself (not hand-written):
`reports/evidence/v64-capture-live-e2e-2026-12-22.json` — `ok:true`, browser
`161.0.8219.4`, migrations head `0065_v64_ownership_columns` + 65 applied,
`checks.*` for every row above, `screenshots[]`, limits, and `defectsFound: []`.

## 7. Findings / observations (no product edit)

**No blocking product defect was found; every required flow passed against unmodified base
product code.** Two minor UI observations are recorded honestly and left untouched (product
files are out of this workstream's scope; report-before-edit):

1. **Stale preview after a share revocation.** After the owner revokes B's project share,
   B's still-visible Consent click is refused by the server with **404 `capture/not-found`**
   and the UI shows that error, but the old preview badge stays `previewed` and the Consent
   button stays rendered because the follow-up preview refresh also gets 404 and
   `refreshCapturePreview()` swallows it (`v64-capture-live-e2e-recipient-revoked.png`).
   There is no authorization bypass (every click re-checks the server); this is UI freshness.
   Not fixed here.
2. **Disabled Consent button is not visually distinct.** With screenshot permission
   `not-determined`, `#v3-capture-consent` is genuinely `disabled` (`isEnabled() === false`)
   but `.btn.primary` has no `:disabled` opacity/cursor rule, so it still looks like an active
   accent button in `v64-capture-live-e2e-screenshot-permission.png`. The VM test already
   asserts the disabled state; only the visual affordance is missing. Not fixed here.

Also expected (not defects): the run's 5 owner Chromium "Failed to load resource: … 400/403"
console entries correspond exactly to the deliberate refusals, and B has 8 403 background
reads from the read-only workspace share (models/roles/inbox/plugin adapters/migration
status/updates) — the same pre-existing optional reads documented in the shares live E2E.
No JS page errors in either context.

## 8. Limits / not claimed

- Headless Chromium at 1440×900 only; no physical display, screen reader, VoiceOver or
  native WKWebView pass. Desktop only (no mobile emulation in this run).
- Auth is the gated loopback test IdP (two verified accounts), not live Google. All data is
  in a fresh temp SQLite file + temp data/repo dirs; the owner runtime/data was not touched.
- Metadata only: the screenshot form's width/height/byteLength/crop/redactions are supplied
  by the UI (no image bytes). The runtime does not decode pixels, verify magic bytes, apply
  crop/redaction or prompt macOS TCC; permission request/resolve only moves policy state.
- Consent returns a metadata-only dispatch and **no executor exists**: `complete`/`revoke`
  are explicit UI state transitions here and do not prove any capture/import happened.
- Previews/opt-in/audit ring are per-process and in-memory; a restart resets them. The
  post-preview delete/size/symlink swap is caught at consent; TOCTOU is not eliminated.
- The test asserts the redacted audit/`audit_events` surfaces contain no path/name/digest;
  the consent sheet itself deliberately shows the canonical absolute path (see §4).
- Playwright is not a dependency: the live test is opt-in and skips cleanly when no
  `playwright-core` resolves. The reviewed run wrote evidence/screenshots into the repo's
  `reports/` paths recorded above.
- Branch is unmerged; the Lead is the integrator. Do not treat this as MERGED or DEPLOYED.
