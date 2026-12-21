# V6.4 §9 — Finder selection and screenshot shortcut capture policy — handoff

**Worker:** w66-capture-policy · **Branch:** `swarm/v64-capture-policy` · **Worktree:** `.worktrees/worker-66-capture-policy`
**Base:** `c9943629af64bf03bb45fec788311359042a9d31` · **Date:** 2026-12-21 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch. **Not merged, not pushed.** No existing file was edited.

**Scope files (NEW only — the commit contains exactly these three):**

- `packages/shall-product/src/capturePolicy.js`
- `packages/shall-product/test/capturePolicy.test.js`
- `docs/implementation/workstreams/v64-capture-policy.md` (this handoff)

No `src/index.js`, runtime route, Swift/macOS host, Finder extension, UI, migration or other test/doc was touched.

At base `c994362`, the checkout contains the V6.4 priority-7 Finder/screenshots line in
`docs/implementation/V6_4_ROADMAP.md` and acceptance row **U04** (`Finder selection, screenshot
preview/cancel/redaction/denial; no passive capture`); the fuller §9 narrative is not in the
checkout. The lead confirmed no shared API contract exists and approved this standalone
fail-closed module.

## 1. What this adds

A pure, deterministic preview/consent state machine for exactly the requested user-triggered
capture actions. It models what the host is allowed to do next; it never captures a screenshot,
reads the clipboard, touches files, sends content or imports anything itself.

| Requirement | Delivered |
|---|---|
| Opt-in Finder selection actions | `FINDER_ACTIONS` = **Open with Shall, Add to Workspace, Analyze Project, Review Code, Explain Folder, Generate Documentation, New Coding Session, Import Game Project, Ask Shall**. Both families default **off** in `new CapturePolicy()`; `begin()` throws `capture/feature-disabled` until the owner explicitly opts in (`optIn` / `setOptIn`). |
| Opt-in screenshot shortcut actions | `SCREENSHOT_ACTIONS` = **Ask about, Improve UI, Identify issue, Extract text, Create task, Attach**. Screenshot family is separately opt-in. |
| Explicit preview before consent | `begin(request)` returns a complete preview: exact selected resources (sorted, normalized), screenshot image/origin/crop/redactions, destination, permission state, `plan` metadata and `previewDigest`. No dispatch exists at this point (`snapshot.dispatch === null`). |
| Explicit consent before dispatch | `consent(id, {digest, confirm: true})` must echo the current `previewDigest` and literal `confirm: true`. The only dispatch description is exposed on the resulting `consented` snapshot. Missing confirmation, stale/changed digest, missing permission and every invalid state fail closed. |
| Selected resources only | `begin()` requires an explicit non-empty `selection`. The normalized array is the only resource set ever shown or dispatched. `consent` accepts **only** `digest` + `confirm`; extra/changed resources or fields are rejected (`capture/invalid-request`). Mutating returned snapshots does not change internal state. |
| File boundaries / workspace authorization hooks | `workspaceRoots` resolves absolute roots for the workspace; paths outside (segment-aware, e.g. `/proj-evil` is not under `/proj`) fail `capture/path-outside-roots`. Optional `canonicalizePath` real-path hook blocks symlink escape at preview and detects retargeting at consent. Injected `authorize(payload)` is called for `operation:'preview'` and again for `operation:'dispatch'`; it is re-run immediately before consent succeeds. Any deny/throw/Promise/non-boolean answer denies. |
| Allowed origin/path validation | Screenshot `origin` must be an exact normalized `https?://host[:port]` origin or `app:<bundle-id>`, and must equal an entry from `allowedOrigins` (exact allowlist, no wildcards). Origin allowlist is re-resolved at consent, so revoking it blocks dispatch. Paths reject traversal, encoded separators, backslashes, relative/`~` paths, NUL/control characters, empty segments; destinations are relative only and must stay under the workspace root. |
| Cancellation / denial / revocation | `cancel`, `deny`, `revoke`, `revokeAll`, `setOptIn({family:false})`, permission `resolvePermission(id,{granted:false})` and expiry all produce terminal blocked states and never expose a dispatch. Permission is only requested on demand: `requestPermission(id)` moves a `not-determined` screenshot to `permission_pending`; host asks macOS, then reports `resolvePermission(id,{granted})`. `begin`/`getPreview` never log `permission_requested` or invoke anything. |
| No background capture / clipboard polling | No timers, no clipboard API, no filesystem/network/child-process imports, no capture function. The only import is `node:crypto` for ids/digests. `CAPTURE_GUARANTEES` and the preview `plan` carry `backgroundCapture:false`, `clipboardPolling:false`, `selectedResourcesOnly:true`, `requiresExplicitConsent:true`. |
| Redaction / crop / plan metadata | `screenshot` = `{image:{mimeType,width,height,byteLength,pixelCount}, origin, crop, redactions}`; `plan` repeats `crop`, `redactionCount`, `sideEffects`, `target`, `writesWorkspace`, `requiresDestination`, `destination`, `resourceCount`, permission state and TTL. Default crop is the full image; redaction rectangles are normalized integer rects in source-image coordinates that must lie inside the crop. They are part of the digest, preview and dispatch; metadata only — the host must apply them to pixels. |
| No silent send/import | Every action (including local-looking ones) requires the preview + permission + consent sequence. Nothing is performed by the module; `dispatch` is produced only for the `consented` state and must be executed exactly as returned, then closed with `complete()` or `fail()`. |
| Redacted event audit | `listEvents(filter)` exposes ordered, filterable events (`preview_created`, `authorization_denied`, `permission_requested`, `permission_resolved`, `preview_denied`, `consent_granted`, `dispatch_completed`, `dispatch_failed`, `preview_cancelled`, `preview_revoked`, `preview_expired`, `authorization_revoked`, `opt_in_changed`). Events carry ids, action/kind/workspaceId, sequence, timestamp and safe detail (codes/counts/redacted reason) only: **no paths, resource names, image bytes, digest or prompt text**. Reasons strip control characters and common secret shapes and truncate to 200 chars. The audit is a bounded in-memory ring (default 2000, configurable 10–100000). |

## 2. Public API

```js
import {
  CapturePolicy, createCapturePolicy, CapturePolicyError,
  CAPTURE_POLICY_VERSION, CAPTURE_PREVIEW_SCHEMA,
  CAPTURE_KINDS, CAPTURE_STATES, CAPTURE_TERMINAL_STATES, CAPTURE_PERMISSION_STATES,
  CAPTURE_LIMITS, CAPTURE_GUARANTEES,
  CAPTURE_ACTION_CATALOG, CAPTURE_ACTION_IDS, CAPTURE_ACTION_LABELS,
  FINDER_ACTIONS, SCREENSHOT_ACTIONS,
  sanitizeReason, normalizeAbsolutePath, isPathWithinRoot,
  normalizeFinderSelection, normalizeDestination, normalizeOrigin,
  normalizeCrop, normalizeRedactions,
} from '../packages/shall-product/src/capturePolicy.js';
// (or, from inside packages/shall-product: '../src/capturePolicy.js')
```

`src/index.js` was intentionally **not** edited (new-files-only scope), so there is no package root re-export yet — import the file directly.

### 2.1 Constructor

```js
const policy = new CapturePolicy({
  optIn: { finder: true, screenshots: true },           // default: both false
  workspaceRoots: { ws_1: ['/Users/owner/Projects/Demo'] },
  // or: ({ workspaceId, action, operation, kind }) => string[] (sync; called at preview + dispatch)
  allowedOrigins: ['https://app.example.com', 'app:com.apple.Safari'],
  // or: Record<workspaceId, string[]> | ({ workspaceId, action, operation, kind }) => string[] (sync)
  authorize: ({ operation, previewId, digest, action, kind, workspaceId, resources, screenshot, destination, permission }) =>
    ({ allowed: true, grantId: 'grant-1' }),
  // optional, strongly advised for symlink safety:
  canonicalizePath: (absolutePath) => realPathInsideWorkspace(absolutePath),
  now: () => new Date(),                                 // injectable clock: Date | epoch ms
  previewTtlMs: 300_000,                                 // 1_000..86_400_000; default 5 min
  maxAuditEvents: 2_000,                                 // 10..100_000 ring buffer
  idFactory: (prefix) => makeId(prefix),                 // optional; default crypto.randomUUID-based
});
```

- An absent/empty `workspaceRoots` entry is **deny** (`capture/roots-unavailable`). The filesystem root `/`
  is rejected as a boundary.
- An absent/empty `allowedOrigins` is likewise **deny** (`capture/origin-not-allowed`). No wildcard origins.
- An absent `authorize` hook is **deny** (`capture/authorization-denied`).
- Hooks are synchronous and receive defensive copies. Return `true` or `{allowed:true, grantId?}` to
  allow; everything else (including a Promise, an exception, `1`, a bad `grantId`) is denial and the
  thrown error/audit never echoes the hook's error text.
- Unknown constructor options and wrong types throw `CapturePolicyError` (`capture/invalid-options` / `capture/invalid-opt-in`).
- `createCapturePolicy(options)` is a thin factory around `new CapturePolicy(options)`.

### 2.2 Actions

`CAPTURE_ACTION_CATALOG[id]` is frozen and has: `id`, `kind` (`finder` | `screenshot`), `label`,
`accepts` (`['file','folder']` subsets; screenshot actions accept `['screenshot']`), `target`,
`writesWorkspace`, `requiresDestination`, `description`, `sideEffects[]`.

| id | label | accepts | requiresDestination / writesWorkspace |
|---|---|---|---|
| `open_with_shall` | Open with Shall | file, folder | no |
| `add_to_workspace` | Add to Workspace | file, folder | **yes** / yes |
| `analyze_project` | Analyze Project | file, folder | no |
| `review_code` | Review Code | file | no |
| `explain_folder` | Explain Folder | folder | no |
| `generate_documentation` | Generate Documentation | file, folder | **yes** / yes |
| `new_coding_session` | New Coding Session | file, folder | no |
| `import_game_project` | Import Game Project | folder | **yes** / yes |
| `ask_shall` | Ask Shall | file, folder | no |
| `ask_about` | Ask about | screenshot | no |
| `improve_ui` | Improve UI | screenshot | no |
| `identify_issue` | Identify issue | screenshot | no |
| `extract_text` | Extract text | screenshot | no |
| `create_task` | Create task | screenshot | no |
| `attach` | Attach | screenshot | no |

### 2.3 `begin(request)` inputs

Common exact fields: `kind`, `action`, `workspaceId` (trimmed, 1–200 chars, no control chars).
Any other field is rejected (`capture/invalid-request`).

**Finder** (`kind:'finder'`): `selection` required; optional `destination` only for the three
write actions.

- `selection`: non-empty array, max 200, of path strings or `{path, kind?:'file'|'folder', sizeBytes?}`.
  Paths are absolute POSIX, normalized (trailing slash dropped), sorted, duplicate paths rejected.
  `sizeBytes` is optional integer 0..1 GB; total ≤ 2 GB. `kind` defaults `file`.
  `review_code` accepts files only; `explain_folder`/`import_game_project` accept folders only.
- `destination`: relative POSIX path only (non-empty, no `.`/`..`, no empty segments, no leading `/`
  or `~`, no `\`, no NUL/control, no `%2e`/`%2f`/`%5c`, max 1024). Required for
  `add_to_workspace`, `generate_documentation`, `import_game_project`; forbidden otherwise.
  It resolves to `{relative, root: roots[0], path: join(root, relative)}`.

**Screenshot** (`kind:'screenshot'`): `image`, `origin` required; `crop`, `redactions`, `permission`
optional.

- `image` exactly `{mimeType, width, height, byteLength?}`. Allowed MIME: `image/png`,
  `image/jpeg`, `image/webp` only; `image/svg+xml`, GIF, HTML etc. → `capture/unsupported-format`.
  width/height integers 1..32768, pixels ≤ 100,000,000; byteLength optional integer 1..25 MiB.
  Extra fields (e.g. `dataUrl`, `bytes`) → `capture/invalid-image`.
- `origin`: exact URL origin (`https://host[:port]` — no path/query/fragment/credentials) or
  `app:<bundle-id>` (normalized lowercase). Must match `allowedOrigins`.
- `crop`: `{x,y,width,height}` integer rect inside the image; default full image.
- `redactions`: array max 100 of `{x,y,width,height,reason?}` integer rects in source-image pixels,
  each fully inside the crop. `reason` optional short string (sanitized, ≤200).
- `permission`: only for screenshots, one of `granted`, `not-determined` (default), `denied`,
  `restricted`. Finder previews report `{id:null, required:false, state:'not-required', satisfied:true, requestable:false}`.

`begin()` throws before creating a preview for validation failures. If the `authorize` preview
hook denies, a `denied` preview record is kept for audit and the thrown error has
`error.code === 'capture/authorization-denied'` and `error.previewId`.

### 2.4 Preview snapshot (plain JSON-serializable)

```
{
  schema: 'shall.capture-policy.preview.v1',
  previewId, state, action, kind, label, description, workspaceId,
  createdAt, updatedAt, expiresAt, previewDigest,          // 64-hex SHA-256
  resources: [{path, name, kind, sizeBytes, canonicalPath?}],   // screenshot: []
  screenshot: {image:{mimeType,width,height,byteLength,pixelCount}, origin, crop, redactions} | null,
  destination: {relative, root, path} | null,
  permission: {id, required, state, satisfied, requestable, requestedAt, resolvedAt},
  plan: {action, label, target, summary, sideEffects, writesWorkspace, requiresDestination,
         destination, selectedResourcesOnly:true, resourceCount, requiresExplicitConsent:true,
         backgroundCapture:false, clipboardPolling:false,
         permission:{id,required,state,satisfied,requestable}, previewTtlMs, crop, redactionCount},
  authorization: {preview:{checkedAt,grantId}, dispatch:{checkedAt,grantId}|null} | null,
  consent: {digest, grantedAt} | null,
  dispatch: {...} | null,       // non-null ONLY while state === 'consented'
  outcome: {status, at, dispatchId, reason?} | null,
  closed: {state, at, code, by?, reason?} | null
}
```

The snapshot is rebuilt on every read; every nested object is a defensive copy. Mutating a
snapshot, preview result or dispatch result cannot alter policy state.

### 2.5 `dispatch` (available only from a `consented` snapshot)

```
{
  dispatchId, previewId, previewDigest, action, kind, label, workspaceId,
  resources, screenshot, destination, grantId, authorizedAt,
  target, writesWorkspace, requiresDestination, sideEffects,
  selectedResourcesOnly:true, backgroundCapture:false, clipboardPolling:false
}
```

`resources` / `screenshot` / `destination` are exactly the previewed values. The host must
execute exactly this description (apply these crop/redaction rects, use only these resources and
this destination), then call `complete(id)` or `fail(id,{reason})`. A second `consent` is
`capture/invalid-state`. Any later state change (cancel/revoke/expire/fail/complete) removes
`dispatch` from snapshots.

### 2.6 Methods

| Method | Result / transition |
|---|---|
| `getOptIn()` | `{finder:boolean, screenshots:boolean}` copy. |
| `setOptIn(patch)` | Validate booleans/keys; returns `{optIn, revokedIds}`. Turning a family **off** immediately revokes that family's active previews (`closed.by:'opt_in'`, code `capture/feature-disabled`) and logs `preview_revoked` + `opt_in_changed`. |
| `begin(request)` | Validate, authorize preview, return snapshot in `previewed` (or throw as above). Logs `preview_created`. |
| `getPreview(id)` | Snapshot or `null`; lazily expires an overdue preview and logs `preview_expired` once. |
| `listPreviews()` | Snapshot array (expires overdue previews first). |
| `requestPermission(id)` | Only `previewed` screenshot with `permission.state==='not-determined'`; sets `permission_pending`, returns snapshot with `permission.requestedAt`; logs `permission_requested`. If already granted / Finder → `capture/permission-not-needed`; denied/restricted → `capture/permission-denied`; wrong state → `capture/invalid-state`. |
| `resolvePermission(id,{granted})` | Only from `permission_pending`, boolean required. `true` → `granted` + back to `previewed` (digest changes → re-read it); `false` → `denied` + `preview_denied`. Logs `permission_resolved`. |
| `consent(id,{digest,confirm})` | Only from `previewed`; permission satisfied; `confirm===true`; 64-hex digest equals the current `previewDigest`; live recheck passes; then state `consented`, returns snapshot **with dispatch**, logs `consent_granted`. Errors: `capture/confirmation-required`, `capture/preview-changed`, `capture/permission-required` (permission ungranted), `capture/authorization-revoked` (recheck failed), or `capture/invalid-state`. |
| `complete(id)` | Only from `consented` → `completed`, `outcome.status='completed'`, dispatch removed, logs `dispatch_completed`. |
| `fail(id,{reason?})` | Only from `consented` → `failed`, `outcome.reason` sanitized, dispatch removed, logs `dispatch_failed`. |
| `cancel(id,{reason?})` | From `previewed`/`permission_pending`/`consented` → `cancelled`, dispatch removed, logs `preview_cancelled`. |
| `deny(id,{reason?})` | From `previewed`/`permission_pending` (user declines) → `denied`, logs `preview_denied` with `by:'user'`. |
| `revoke(id,{reason?})` | From any non-terminal state including `consented` → `revoked`, dispatch removed, logs `preview_revoked`. |
| `revokeAll({reason?})` | Revokes every non-terminal preview (expiring overdue ones instead); returns `{revokedIds, revokedAt, reason}`. |
| `pruneExpired()` | Expires all overdue previews, returns `{expiredIds, at}`. |
| `listEvents(filter?)` | Filter keys: `previewId`, `type`, `afterSeq`, `limit`; returns defensive copies in sequence order, newest `limit` last. Unknown/invalid filter → `capture/invalid-request`. |

### 2.7 States

`previewed | permission_pending | consented | completed | failed | cancelled | denied | revoked | expired`

Terminal: `completed, failed, cancelled, denied, revoked, expired`. All terminal states reject
further state changes with `capture/invalid-state` (expired uses `capture/expired`).

```
new ──begin(authorize allowed)──▶ previewed ──consent(all checks)──▶ consented ──complete──▶ completed
 │                                   │   ▲                                  └──fail────────▶ failed
 │                                   ├──requestPermission──▶ permission_pending
 │                                   │                         └──resolvePermission(true)──▶ previewed
 │                                   │                         └──resolvePermission(false)──▶ denied
 │                                   ├──deny──▶ denied
 │                                   ├──cancel──▶ cancelled
 │                                   ├──revoke / revokeAll / opt-in off──▶ revoked
 │                                   └──now ≥ expiresAt on any touch──▶ expired
 └─authorize denied──▶ denied record kept; thrown error.previewId
```

`consent` from `permission_pending` is `capture/invalid-state`; consent from `previewed` without
a granted permission is `capture/permission-required`. `consent` from `consented`/terminal states
is `capture/invalid-state`.

### 2.8 What is re-checked on consent (dispatch gate)

1. state is `previewed`, not expired, `confirm === true`, permission satisfied;
2. supplied `digest` equals recomputed `previewDigest`;
3. for Finder: `workspaceRoots` is resolved again; every previewed path is still inside a root;
   if `canonicalizePath` was supplied, every real path is re-resolved and must equal the previewed
   `canonicalPath` and still be inside a root; the destination recomputes to the same
   `{root,path}`;
4. for screenshots: `allowedOrigins` is resolved again and still contains the exact origin;
5. `authorize({operation:'dispatch', ...})` returns allowed (and may supply `grantId`);
6. only then is `dispatch` created and state set to `consented`.

Any failure in 3–5 sets state `revoked`, clears `dispatch`, logs `authorization_revoked` with an
operation/reason code (`roots-unavailable`, `path-outside-roots`, `path-changed`,
`destination-changed`, `origins-unavailable`, `origin-revoked`, `hook-denied`), and throws
`CapturePolicyError` code `capture/authorization-revoked` with `previewId`.

### 2.9 Digest

SHA-256 over canonical JSON of: policy version, action, kind, label, workspaceId, normalized
`resources` (including `canonicalPath` when supplied), `screenshot` (image metadata, origin, crop,
redactions), `destination`, and `permission {id, required, state}`. It excludes `previewId`,
timestamps and state. Equal preview content gives equal digests (tested for selection order);
any change to the shown crop/redaction/origin/permission/resource set changes it. After
`resolvePermission(granted:true)` the permission state changes, so the pre-permission digest is
rejected as `capture/preview-changed` until the user is shown the updated preview.

### 2.10 Error codes

`capture/invalid-options`, `invalid-opt-in`, `invalid-request`, `invalid-path`, `invalid-resource`,
`invalid-selection`, `invalid-image`, `invalid-origin`, `invalid-crop`, `invalid-redaction`,
`invalid-destination`, `invalid-clock`, `unknown-action`, `kind-mismatch`, `feature-disabled`,
`resource-kind-not-allowed`, `duplicate-resource`, `selection-too-large`, `path-traversal`,
`path-outside-roots`, `path-escape`, `roots-unavailable`, `origin-not-allowed`,
`unsupported-format`, `destination-required`, `permission-required`, `permission-not-needed`,
`permission-denied`, `not-found`, `invalid-state`, `expired`, `preview-changed`,
`confirmation-required`, `authorization-denied`, `authorization-revoked`, `id-conflict`.
Every one is a `CapturePolicyError` with `.code`; errors may carry `.details` and `.previewId`.

### 2.11 Audit

Each event: `{seq, at (ISO), type, previewId|null, action|null, kind|null, workspaceId|null, detail?}`.
Event types are listed in §1. `detail` holds only safe values: permission id, `granted`
boolean, operation, reason code, `resourceCount`, `dispatchId`, `grantId`, `from` state,
`by:'user'|'permission'`, opt-in booleans. There are no paths, names, contents, image metadata,
digests or prompts. User-supplied reasons are control-stripped, common credential shapes
(Bearer/sk-/password=/token=/api_key=/URL userinfo) replaced with `[redacted]`, whitespace
collapsed and truncated to 200 chars. Filters and limits never mutate the stored events.
Ring buffer evicts oldest events; `seq` stays monotonic.

## 3. Verification

Environment: Node v24.15.0, worktree `.worktrees/worker-66-capture-policy`, branch
`swarm/v64-capture-policy`, base `c9943629af64bf03bb45fec788311359042a9d31`.

```
node --test packages/shall-product/test/capturePolicy.test.js
  tests 22 · pass 22 · fail 0 · skipped 0

npm test --workspace=@shall/shall-product --silent
  tests 326 · pass 326 · fail 0 · skipped 0

make test
  tests 1253 · pass 1250 · fail 0 · skipped 3

npm test --workspace=@shall/local-runtime --silent
  tests 456 · pass 455 · fail 0 · skipped 1
```

`capturePolicy.test.js` has 22 top-level tests covering:

- exact 9 Finder + 6 screenshot catalog labels, descriptor metadata;
- opt-in default off per family, explicit enabling, opt-in withdrawal revocation;
- every Finder action and every screenshot action through preview → consent → complete;
- consent: `confirm:true`, digest match, extra/mutated resources rejected, dispatch shape, selected-resource-only;
- denial / cancellation before and after consent, completion, failure, terminal-state rejection;
- on-demand permission: default `not-determined`, no request on preview, pending→granted digest change, pending→denied, denied/restricted, permission-not-needed;
- expiry at exactly TTL, single `preview_expired`, prune, no consent for stale previews;
- path traversal (`..`, `.`, encoded dot/slash, backslash, relative, NUL, overlong), sibling-prefix root escape, outside roots, duplicate/too many selection, sorted selection and digest equality;
- missing/empty/`/`/traversal roots, workspace root itself selectable, dynamic root lookup;
- symlink canonicalization escape at preview, root escape, retarget detection at consent;
- authorize hook called `preview` + `dispatch` with selected resources and screenshot metadata; missing/throw/async/non-boolean/bad-grant deny; no hook text leaks;
- hook denial before dispatch and dynamic root revocation → `revoked`, no dispatch;
- origin malformed (path/query/credentials/javascript/file/data/not URL/app bad), not allowlisted, exact allowlist (incl. port/uppercase/app), function allowlist, allowlist revocation, no allowlist;
- crop/redaction normalization and bounds, metadata in plan and dispatch, digest changes with metadata;
- unexpected MIME types (SVG/GIF/HTML/empty/number), bad dimensions/pixel count/bytes, extra image fields, bad permission strings;
- destination-required, relative-only destination, traversal/encoded/backslash/empty, forbidden on non-write action, resolved destination in plan + dispatch;
- malformed request shapes/kinds/actions, resources, extra fields, malformed filters/options;
- audit order/seq/time/filters/limit/copies, ring eviction, reason redaction, no paths/digests in events;
- snapshot/dispatch immutability, injected resources rejected;
- static purity check: only `node:crypto` import; no `setInterval`/`setTimeout`/clipboard/fs/net/child_process/fetch/spawn/WebSocket;
  guarantees flags + preview plan flags (`backgroundCapture:false`, `clipboardPolling:false`, `requiresExplicitConsent:true`).

**Root-runner note (honest evidence):** two direct `npm test --silent` runs at the repo root
(`npm test --workspaces --if-present`) each reported one failure in the existing live test
`apps/local-runtime/test/v63-diagnostics-api.test.js` → `V6.3 runtime diagnostics live:
CLI-managed runtime reports 6 pass + 4 honest Untested on loopback`, with CLI start
`exited-during-start` (exit status 1). The same file passes 5/5 alone, and the whole
`@shall/local-runtime` workspace passes 456 tests (455 pass, 1 skip, 0 fail); the canonical repo
`make test` command passes 1253 tests (1250 pass, 3 skip, 0 fail). No file this workstream added
is imported by that test or any runtime file; the failure is outside this scope and should be
re-run by the integrator before merge.

## 4. Limits / not done (honest boundary)

- **Pure policy only. Not wired.** No Finder Quick Action/extension, macOS `ShallHost` call,
  ScreenCaptureKit/`CGPreflightScreenCaptureAccess` prompt, menu item, runtime API/route, UI,
  Python/HTTP endpoint, database table or migration exists for this module. No real macOS
  screen capture, TCC prompt, Finder click or E2E browser run was performed.
- **No OS permission prompt is made here.** `requestPermission` only transitions policy state
  and returns the snapshot; the host is responsible for asking macOS for Screen Recording and
  then calling `resolvePermission(id,{granted:true|false})` with the real answer. A `denied` or
  `restricted` preview can only be resolved in System Settings by the host/user; the policy
  refuses to re-prompt (`capture/permission-denied`). Finder file access uses the host's
  user-selected-file access; only screenshot `screen_recording` is modelled.
- **Screenshot bytes are never touched.** MIME/width/height/byteLength are caller-supplied
  metadata, not a content inspection. The host must verify the actual file format and size,
  apply crop/redaction masks to pixels before any use, and enforce its own payload transport
  limits. `image/heic`, GIF and SVG are rejected; a screenshot in another format must be
  converted to PNG/JPEG/WebP by the host first.
- **Path checks are lexical unless `canonicalizePath` is supplied.** Without that hook, a symlink
  inside a workspace root could resolve outside it; the host must supply a realpath resolver or
  enforce realpath containment in the `authorize` hook. Destination paths are validated
  lexically and under `roots[0]`; the host executor must still ensure real-path containment of
  the destination's parent directories (no symlinked destination escape) before writing/importing.
- **The `authorize`, `workspaceRoots` and `allowedOrigins` hooks are trusted host code.**
  This module only calls them and fails closed on their answer; it cannot independently verify
  workspace membership, owner identity, grants or allowlist correctness.
- **Consent is the commit point; in-flight execution cannot be recalled.** Once `consent`
  returns `dispatch`, the host should execute immediately. Calling `cancel`/`revoke`/`expire`
  later removes the dispatch from policy state, but cannot undo an OS/file/network side effect
  already started by the host. The host must re-read `getPreview(id).state === 'consented'` and
  act on the exact returned dispatch; there is no background worker to stop.
- **In-memory, volatile audit.** The ring buffer is lost on restart; persist/export it from the
  host if a durable audit trail is required. No durable consent record, no encryption at rest.
- **No content scanning/DLP.** Redaction rectangles are caller-supplied and only metadata; no
  automatic PII/secret detection, OCR, image interpretation, clipboard read or preview render.
  Audit redaction covers only reason-string secret shapes, not arbitrary data.
- **Limits fixed in code:** max 200 selected resources, path 4096 chars, destination 1024 chars,
  individual file metadata 1 GB, total 2 GB, screenshot 25 MiB and 100M pixels, max dimension
  32768, max 100 redactions, max reason 200 chars, preview TTL 1s–24h (default 5 min), audit
  ring 10–100000 (default 2000). Destination uses the **first** workspace root; there is no
  multi-root destination chooser.
- **Opt-in is per family (`finder`, `screenshots`), not per individual action.** Every action
  still needs its own preview and consent; per-action gating is a UI/menu concern left to the host.
- No existing runtime/UI/Swift/docs were changed, no real provider call, no paid service, no
  network, no merge/push. Branch is unmerged; the Lead is the integrator.
