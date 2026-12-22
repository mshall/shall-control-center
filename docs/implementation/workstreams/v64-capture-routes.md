# V6.4 §9 U04 — capture routes + Settings Capture & consent (w133)

**Worker:** w133-capture-routes · **Branch:** `swarm/v64-capture-routes` · **Worktree:** `.worktrees/worker-133-capture-routes`
**Base:** `a81a7df` · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-capture-routes`
**Status:** BUILT + TESTED on the swarm branch. **Not merged, not pushed.**

**Scope files (exactly these five):**

- `apps/local-runtime/src/app.js` — service wiring, w67 session-gated routes, w58 authorization, audit sink
- `apps/local-runtime/src/v3-client.js` — supplemental Settings card + Capture & consent modal
- `apps/local-runtime/src/v3-style.css` — capture panel styles (theme tokens only)
- `apps/local-runtime/test/v64-capture-routes.test.js` — new route + UI VM tests
- `docs/implementation/workstreams/v64-capture-routes.md` — this handoff

No other file was edited: `captureService.js`, `capturePolicy.js`, their tests, `packages/*/index.js`,
manifests, migrations, Swift/native code and the Settings registry (15 canonical sections) are
untouched.

## 1. What this wires

`createCaptureService()` (w131) and the pure `capturePolicy` (w66) are now reachable through
real, auth-gated HTTP routes and a small Settings panel. The service instance is created once
inside `createApp()` and returned as `runtime.captureService`.

The runtime still **captures nothing**: no screen capture, no clipboard read, no screenshot
bytes, no image decode, no OCR, no worker, no timer. `consent` returns a metadata-only
dispatch plan; **no executor consumes it** in this build.

| U04 requirement | Delivered |
|---|---|
| instantiate `createCaptureService` in `createApp` | yes — one service per app, wired in the route block; export `captureService` in the returned runtime |
| server-derived approved roots | `projects.repo_path` and `repositories.local_path` for projects **in that workspace that the current principal may `write` via w58**. Re-read on every preview and again at consent. A request body can never add a root (`roots` is rejected as an unknown field). |
| allowed origins | exact-only allowlist from, in order: `createApp({ captureAllowedOrigins })` (server option: array / `Record<workspaceId,string[]>` / fn / `{origin,origins}`), `SHALL_CAPTURE_ALLOWED_ORIGINS` (comma list), and the owner-written settings file `<dataDir>/capture-settings.json` (`{ allowedOrigins: [...] }` or `{ origins: [...] }`). Entries containing `*` are discarded; the request `Origin` header is never consulted. |
| per-request principal authz hook | `AsyncLocalStorage` context set by the route wrapper; `authorize(payload)` re-checks the live account (active account + active user) and w58 `workspace`/`project` **write** on every `preview` and `dispatch` call. No context, no account, no grant ⇒ deny. |
| redacted audit sink | policy's already-redacted events are appended to the existing `audit_events` table (`action = 'capture.<event type>'`, `user_id`/`tenant_id` from the session, `payload_json` = the redacted event). Optional `createApp({ captureAuditSink })` hook receives the same events. No paths, names, digest, image metadata or bytes are stored. |
| w67 auth-gated routes | every route is under the existing w67 session gate. With auth configured/test-mode a signed-out request is 401 `auth/not-signed-in`. `authGateAuthorizeRequest` no longer owner-fallthrough-denies capture paths; each handler re-authorizes w58 itself. |
| explicit Finder selection preview/consent | `POST /api/v1/capture/finder/preview` → `POST /api/v1/capture/previews/:id/consent` (`{digest, confirm:true}`). |
| screenshot meta preview/consent | `POST /api/v1/capture/screenshots/preview` — metadata only (`image{mimeType,width,height,byteLength?}`, exact `origin`, optional `crop`, `redactions`, `permission`). No `dataUrl`/bytes accepted (the policy rejects extra image fields). |
| permission request/resolve (explicit only) | `POST /api/v1/capture/previews/:id/permission/request` then `/permission/resolve` `{granted:boolean}`. Only these explicit calls move state; nothing asks macOS TCC here and previews never request permission implicitly. |
| get dispatch metadata | `GET /api/v1/capture/consents/:consentId/dispatch` returns `{dispatch}` only while `consented`; after cancel/deny/revoke/expire/complete/fail it answers 409 `capture/invalid-state` (a consent→preview map keeps that distinction after the dispatch is cleared). No clipboard/screen bytes in any field. |
| cancel/deny/revoke/complete/fail/list/audit | `POST …/:id/cancel|deny|revoke|complete|fail` (`{reason?}` except complete), `GET /api/v1/capture/previews`, `GET /api/v1/capture/audit`. Also `GET …/:id`, `GET/PUT /api/v1/capture/opt-in`, `POST /api/v1/capture/revoke-all` (owner only). |
| `userInitiated` required | the two preview POSTs reject a body without literal `userInitiated: true` with 400 `capture/user-action-required` (truthy strings/numbers/false rejected). Only then is `userInitiated: true` passed to the service. |
| reject roots outside approved | `capture/path-outside-roots` and `capture/path-escape` (symlink in-root resolving outside; also destination boundary escape from the service). |
| reject screenshot external origins | exact allowlist; malformed origins and non-allowlisted origins are 400 (`capture/invalid-origin` / `capture/origin-not-allowed`); wildcard entries are discarded. |
| no passive capture/timers | no `setInterval`/`setTimeout`, watcher, boot hook, clipboard or capture API in the route block or the UI block. All previews need an explicit POST from a button click; opening the Settings panel only reads `GET /opt-in`. |

## 2. Routes

All paths are `application/json` with `cache-control: no-store` on every response (success and
error). Every route requires a live verified session (`authContext`); in legacy auth-unconfigured
mode they answer 401 — no anonymous principal is invented for capture.

| Method | Path | Who |
|---|---|---|
| POST | `/api/v1/capture/finder/preview` | session + w58 workspace/project **write**; body only `userInitiated,workspaceId,action,kind?,selection,destination?` |
| POST | `/api/v1/capture/screenshots/preview` | same, body only `userInitiated,workspaceId,action,kind?,origin,image,crop?,redactions?,permission?` |
| GET | `/api/v1/capture/previews?workspaceId=&kind=&state=` | session, own previews in readable/writable workspaces |
| GET | `/api/v1/capture/previews/:id` | creator only + read access |
| POST | `/api/v1/capture/previews/:id/permission/request` | creator + write access |
| POST | `/api/v1/capture/previews/:id/permission/resolve` | creator + write access; body `{granted:boolean}` only |
| POST | `/api/v1/capture/previews/:id/consent` | creator + write access; body `{digest,confirm}` only |
| GET | `/api/v1/capture/consents/:consentId/dispatch` | creator + read access; `{dispatch}` while consented |
| POST | `/api/v1/capture/previews/:id/cancel` | creator + write access; body `{reason?}` |
| POST | `/api/v1/capture/previews/:id/deny` | same |
| POST | `/api/v1/capture/previews/:id/revoke` | same |
| POST | `/api/v1/capture/previews/:id/complete` | same (no body required) |
| POST | `/api/v1/capture/previews/:id/fail` | same, body `{reason?}` |
| GET | `/api/v1/capture/audit?previewId=&type=&afterSeq=&limit=` | creator's own preview events; instance owner also sees global `opt_in_changed` |
| GET | `/api/v1/capture/opt-in` | any session → `{optIn, owner}` |
| PUT | `/api/v1/capture/opt-in` | **instance owner only**; body `{finder?,screenshots?}` booleans only |
| POST | `/api/v1/capture/revoke-all` | **instance owner only**; body `{reason?}` |

Status mapping for `CapturePolicyError.code`: `capture/not-found` → 404; `authorization-denied` /
`authorization-revoked` → 403; `invalid-state` / `expired` / `preview-changed` → 409;
`confirmation-required`, `permission-required`, `feature-disabled`, `user-action-required` → 400;
everything else `capture/*` → 400; non-capture errors → 500 `capture/route-failed` (generic
message). Error bodies are `{ error, code }` with `previewId` and/or `reason` when the policy
supplies them. Unknown request fields are rejected with 400 `capture/invalid-request` rather
than silently ignored. Bodies are capped at 2 MiB (`capture/body-too-large`, 413).

## 3. Authorization model (two-account boundary)

- **Principal = verified session only.** `withCaptureAuth` wraps every handler; it needs
  `ctx.kind === 'session'` and a non-empty `ctx.principal.accountId`. No body field influences it.
- **Account check:** `captureAccountActive(ctx)` re-reads `shall_accounts.status` + `users.status`
  from the DB on every preview/dispatch/mutation authorization and in the hook.
- **w58:** `principalAuthz.check(ctx, {type:'workspace', id, action})`, with an explicit
  **project-level** fallback via `principalAuthz.accessibleIds(ctx, {type:'project', action})`
  for principals admitted only through an explicit project share (migration 0064).
  - preview + all state changes + consent need `write`.
  - lookups (get/list/audit/dispatch) accept `read` **or** `write` on the workspace or on a
    project inside it.
  - list/audit/by-id are further restricted to previews **this account created**
    (`captureOwners` map previewId→accountId). A preview created by account B is 404 for the
    instance owner too; a former share grantee loses access on the very next request (404, no
    existence oracle) because the w58 check is re-run per request.
- **Roots** are filtered to projects the current principal may write in the requested
  workspace: `projects.repo_path` + `repositories.local_path` of those projects only.
  A project-level share therefore grants its repo roots but not another owner project's roots
  in the same workspace. Roots are re-read at preview and at consent; removing them revokes.
- **Opt-in is process-wide** (the policy owns one `{finder,screenshots}` pair) and therefore
  **instance-owner-only** through `PUT /opt-in` / `POST /revoke-all`. Both families default off.
  The opt-in is in memory only; a restart resets to off.
- **Previews are in memory** (service instance) and lost on restart. `captureOwners` /
  `captureConsents` are bounded maps (4000 entries; oldest evicted).

### 3.1 Owner settings for origins

No route accepts origins. Sources (merged, exact strings only, `*` entries discarded):

1. `createApp({ captureAllowedOrigins: [...] | {wsId:[...]} | fn })` — server code/tests.
2. `SHALL_CAPTURE_ALLOWED_ORIGINS` env — comma separated exact origins (e.g.
   `https://app.example.com,app:com.dsh.shall`).
3. `<dataDir>/capture-settings.json` — owner-written `{ "allowedOrigins": ["https://…"] }`
   (read fresh on each lookup; a missing/malformed file simply adds nothing).

With no configured origin, screenshot previews fail closed with `capture/origin-not-allowed`
(that is intentional).

### 3.2 Audit sink

`auditSink` inserts the policy's redacted event into the existing `audit_events` table:

```
id = capture_<random>; ts = event.at; tenant_id/user_id = session principal;
project_id = NULL; action = 'capture.<event.type>'; payload_json = JSON.stringify(event)
```

Events are the redacted ones from `capturePolicy` (ids/codes/counts + sanitized reason). No path,
file name, digest, image metadata, pixel or prompt is included. A sink failure is caught and
counted by the service (state transition still succeeds); a `createApp({ captureAuditSink })`
hook, when supplied, is called after the DB insert with the same event. `audit_events` rows are
not exposed by any new capture route (the `GET audit` route reads the service's in-memory ring
only).

## 4. Settings → Capture & consent UI

- A supplemental Settings card `data-settings-card="capture"` (`#v3-capture-section`,
  "Capture & consent") next to Sharing & access. It uses the non-canonical namespace, so the
  **canonical 15-section count, ids and search are untouched** (asserted). Clicking
  "Open Capture & consent…" or the palette entry opens a wide modal.
- Search: a new `captureMatch` flag (like `sharingMatch`) with English/Arabic keywords.
  Status totals include it only when it matches; existing queries keep their exact text
  (`logo motion` → `1 of 15 sections`, `sharing` → `1 of 16 sections`, `capture` → `1 of 16 sections`).
- Modal (`#v3-capture-surface`):
  - **capture opt-in** checkboxes for Finder / screenshots (owner only, disabled otherwise;
    the current state is read with `GET /opt-in` when the modal opens — **no preview POST**);
  - **Finder form**: Workspace ID (prefilled from the current route), action select (9 actions),
    absolute selected paths (one per line), optional relative destination →
    button **"Preview Finder selection"**;
  - **Screenshot metadata form**: exact origin, action select (6 actions), MIME select
    (png/jpeg/webp), width/height/byteLength, optional crop `x,y,width,height`, optional
    redaction rectangles JSON array, permission state select →
    button **"Preview screenshot"**;
  - **Preview** panel shows state, action, preview id, the full 64-hex digest, workspace,
    created/expires, canonical resource paths + kind + size, screenshot origin/MIME/dimensions/
    crop/redaction rectangles, destination, plan target/side effects and the four guarantee
    flags, and the permission state.
  - **Permission**: "Request screen-recording permission (state only)" then
    "I allowed Screen Recording in macOS — record granted" / "Permission was denied — record
    denied". Copy states that **no macOS prompt is triggered here** and no TCC state is verified.
  - **Actions**: "Consent & create dispatch metadata" (disabled until `permission.satisfied`),
    Cancel / Deny / Revoke; in `consented`: Mark complete / Mark failed / Cancel / Revoke /
    "Re-read dispatch metadata". A short optional reason is sent with cancel/deny/revoke/fail.
    Consent sends the **current** digest + literal `confirm:true`; after a refused consent the
    preview is refreshed from the server (new digest / revoked state) and the error + code shown.
  - **Dispatch metadata** block lists dispatchId, previewId, action/kind/workspace, grantId,
    authorizedAt, target, writesWorkspace, requiresDestination, backgroundCapture,
    clipboardPolling, selectedResourcesOnly, resources, screenshot origin/crop/redaction count,
    destination, side effects. It says **"No executor is wired to this plan"** and no image
    bytes/pixels/clipboard text are rendered.
  - **Audit** section (redacted events for the current preview, or the latest 20 for the owner)
    with a manual "Refresh audit" button.
- All dynamic values go through `esc()`. No `localStorage`, `console.*`, timers, clipboard API
  or image bytes in the capture UI block.
- CSS is appended under a new `V6.4 §9 U04 — Settings → Capture & consent` section: theme
  tokens only, `overflow-wrap:anywhere`, `min-width:0`, 2→1 column responsive grid at
  ≤720px, single-column detail list at ≤520px.

## 5. Verification

Environment: Node v24.15.0, worktree `.worktrees/worker-133-capture-routes`, branch
`swarm/v64-capture-routes`, base `a81a7df`.

```
node --test apps/local-runtime/test/v64-capture-routes.test.js
  tests 9 · pass 9 · fail 0 · skipped 0

node --test apps/local-runtime/test/v64-shares-ui.test.js \
  apps/local-runtime/test/v65-settings-registry.test.js \
  apps/local-runtime/test/v65-rtl-settings-ui.test.js \
  apps/local-runtime/test/v64-repair-ui.test.js
  tests 36 · pass 36 · fail 0 · skipped 0   (existing Settings/search/sharing/repair UI untouched)

node --test apps/local-runtime/test/*.test.js    (same as npm test --workspace=@shall/local-runtime)
  tests 861 · pass 844 · fail 0 · skipped 17 · exit 0
  (an earlier run of the same suite had one existing v64-my-shares.test.js slice assertion fail
   because the new Settings card sat between the sharing panel and the local-models card; the
   card was moved after local-models and the full suite was re-run to the green numbers above)

npm test --silent                                (root, all workspaces, after the final edit)
  exit 0 · 26 workspace summaries · tests 1810 · pass 1791 · fail 0 · skipped 19
```

The new test file has 9 top-level tests:

1. **signed-out 401 + opt-in + roots** — every route 401 signed out; default opt-in both false;
   non-owner opt-in 403; owner PUT enables both; missing/false/'true'/1 `userInitiated` → 400
   `capture/user-action-required`; body `roots` → 400 `capture/invalid-request`;
   `projects.repo_path` and `repositories.local_path` both usable; outside root, symlink escape
   (`capture/path-escape`), foreign-workspace repo, cross-account preview (404 `authz/not-found`)
   rejected; account B can preview its own workspace root.
2. **finder preview → consent → dispatch → complete + isolation** — wrong digest 409,
   missing confirm 400 `confirmation-required`, extra consent field 400; account B cannot
   get/consent/list/audit/dispatch A's preview (404 / absent from list); owner list filter
   validation; consent returns `consented` + dispatch with `selectedResourcesOnly:true`,
   `backgroundCapture:false`, `clipboardPolling:false`, no bytes/pixels/clipboard keys,
   w58 grantId; dispatch GET by consentId; consent replay 409; complete clears dispatch;
   GET dispatch after complete 409 (not 404); audit is redacted (no path, no digest).
3. **state transitions + expiry + opt-in off** — cancel, deny, revoke; consent→fail;
   consent→cancel invalidates dispatch; Finder permission request 400
   `capture/permission-not-needed`; injected clock + 1000 ms TTL → consent 409
   `capture/expired`, state expired, list state filter; `PUT opt-in {finder:false}` revokes an
   outstanding finder consent (`revokedIds`), dispatch 409, family toggles separately.
4. **screenshot metadata + permissions** — server allowlist `['*', origin]` still rejects
   another origin (wildcard discarded); malformed origins 400; request `Origin` header cannot
   self-allowlist (same-origin fence/400); `<dataDir>/capture-settings.json` is a server-side
   origin source; cross-account preview 404; missing image / image with `dataUrl` → 400
   `invalid-image`; svg → `unsupported-format`; crop + redaction rect + reason in preview;
   consent 400 `permission-required`; request → `permission_pending`; resolve non-boolean 400;
   grant → digest changes → old digest 409 `preview-changed` → consent with new digest gives
   dispatch with screenshot origin/crop/redactions and no pixels/bytes/base64; complete;
   resolve `granted:false` → terminal denied, consent 409.
5. **audit sink + post-preview revocation + static purity** — file changed after preview →
   consent 403 `authorization-revoked` reason `path-changed`, state revoked; symlink swapped
   after preview → 403; roots removed from DB → 403 (roots-unavailable/path-outside-roots);
   optional sink hook saw redacted events; `audit_events` rows exist with
   `action LIKE 'capture.%'`, owner user_id/tenant_id, no path/digest/pixels; service
   `status().auditSink` configured, 0 failures; route source slice has no
   setInterval/setTimeout/clipboard/screencapture/execFile/spawn, has the strict
   `userInitiated !== true` check, the two root SQL sources, wildcard filter,
   `captureContext.run` and account check.
6. **per-request w58 project share** — read-only project share → preview 404; write share →
   B can preview both roots of the shared project (`repo_path` + its `repositories.local_path`);
   an unrelated owner project in the same workspace is not a root for B (owner can use it);
   B cannot see A's previews; revoking the share makes the next consent 404 (route gate hides
   existence) and B's list drops the preview; owner cannot read B's preview either; re-granting
   write lets the still-live preview consent; owner consent still works.
7. **UI static + Settings card/search/CSS/open** — the supplemental card renders once,
   15 `data-settings-section` cards remain; capture search matches (`1 of 16 sections`),
   `logo motion` stays `1 of 15`, sharing search still `1 of 16`; Arabic keyword matches;
   filtering keeps all 15 cards; CSS token-only, no hex/url/@import, responsive; the
   Settings click delegation opens the capture modal and opening issues **only**
   `GET /api/v1/capture/opt-in` (no automatic preview); UI block has no timers/storage/
   clipboard/bytes; explicit button labels present.
8. **UI VM finder flow** — PUT opt-in `{finder:true}` only; preview POST body is exactly
   `{userInitiated:true, workspaceId, action, selection}`; digest + canonical path + state
   render; consent POST is exactly `{digest, confirm:true}`; dispatch metadata block shows
   id/grant/flags and "No executor is wired to this plan"; GET dispatch by consentId; cancel
   sends the typed reason, state `cancelled` clears the dispatch display; deny state renders
   with no consent button; a 400 `capture/path-outside-roots` is shown with its code and no
   preview; a 409 `capture/preview-changed` shows the error and refreshes the preview from
   the server.
9. **UI VM screenshot flow** — preview POST body carries literal `userInitiated:true`, origin,
   image metadata, crop object, redactions array and permission state; preview shows
   not-determined + permission-request button; consent disabled until satisfied (client sends
   no consent request early); permission request → `permission_pending`; resolve `{granted:true}`
   → new digest replaces the old; consent posts the new digest; dispatch renders origin, crop
   `0, 0 · 800 × 600`, redaction count 1 and no `data:image`.

## 6. Limits / not done (honest boundary)

- **No real capture.** No screenshot bytes, no clipboard read, no ScreenCaptureKit, no macOS TCC
  prompt, no Finder Quick Action/extension, no native Swift code. `permission/request` and
  `/resolve` only move policy state; `/resolve {granted:true}` records an answer the user
  supplies — it is not proof of TCC. Screenshot `image` metadata is caller-supplied unless a
  `captureScreenshotMeta` host hook is injected; this runtime does not verify image magic bytes
  or dimensions against real pixels.
- **No executor.** Consent returns metadata only. Nothing writes files, copies resources,
  applies crop/redaction rectangles, imports, sends content or attaches anything. `complete` /
  `fail` are the caller's statement about an executor that this build does not provide.
- **In-memory state.** Previews, permission state, opt-in, ownership/consent maps and the audit
  ring are per-process and lost on restart. Opt-in is not persisted; origins are read from
  owner config on every call. The persistent `audit_events` rows duplicate the redacted event
  but are not readable through the capture audit route. Sink delivery is watermark-based and
  bounded by the policy ring (documented in w131).
- **Opt-in is global per process**, not per workspace/account: only the instance owner may
  change it; a non-owner workspace member cannot enable capture. This is the policy's shape.
- **Auth required.** In legacy auth-unconfigured mode (no Google client, no loopback test IdP)
  all capture routes answer 401. The Settings panel then shows the sign-in error. No legacy
  bootstrap owner context is synthesized for capture.
- **Ownership is creator-scoped**: a shared-workspace member (or the instance owner) cannot
  list/read/consent another account's preview even if they can write the workspace. Previews
  remain unavailable to other accounts (there is no collaborative review of a consent sheet).
- **TOCTOU is not eliminated** (same as w131): paths are rechecked at consent, not held open.
  The destination boundary and screenshot metadata are rechecked at consent. An actual
  executor must still verify and open safely.
- **Bounded ownership maps** (4000): an evicted preview id becomes 404 even if the policy
  still holds it; previews expire by TTL (default 5 min) anyway.
- **`GET /api/v1/capture/audit`** is scoped to the caller's own preview events (plus
  `opt_in_changed` for the instance owner); it is not a full security audit search. Rejected
  pre-begin requests (path escapes, missing userInitiated) produce no service event and thus
  no `audit_events` row — the HTTP response code is the only record.
- **Request body size** 2 MiB; selection up to 200 paths each ≤4096 chars (so a maximal request
  fits). Other limits are inherited from the policy (w66/w131 handoffs).
- **UI is not a native capture surface.** Manual typed absolute paths / origin do not prove OS
  selection. The panel is reachable from Settings and the command palette; it is not a Finder
  menu or screenshot shortcut. No real browser/Playwright run was made for this workstream —
  the UI evidence is a VM of the real client source with a mocked fetch boundary.
- **`userInitiated: true` is a contract marker**, not proof of a human gesture: the client
  sends it only from the explicit preview button handlers, but any client could POST it. The
  actual gates are the session + w58 write authorization, the root/origin allowlists and the
  digest-bound consent step.
- **No write of `capture-settings.json`** — the owner edits it (or sets the env/option) to
  allow a screenshot origin. There is no Settings UI for origins.
- Unmerged; the Lead is the integrator. Do not treat anything here as MERGED or DEPLOYED.
