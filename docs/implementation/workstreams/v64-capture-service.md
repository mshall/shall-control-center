# V6.4 §9 — capture host service (U04): Finder/screenshot preview → consent → metadata plan

**Worker:** w131-capture-wire · **Branch:** `swarm/v64-capture-wire` · **Worktree:** `.worktrees/worker-131-capture-wire`
**Base:** `3d2cb462b54ac03fe0041dcdf3fce1e3a952e9c7` · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree-4f4d64d567ae884a · task `v64-capture-wire`
**Status:** BUILT + FIXTURE_TESTED on the swarm branch. **Not merged, not pushed.**

**Scope files (NEW only — the commit contains exactly these three):**

- `apps/local-runtime/src/captureService.js`
- `apps/local-runtime/test/v64-capture-service.test.js`
- `docs/implementation/workstreams/v64-capture-service.md` (this handoff)

No existing file was edited. In particular `apps/local-runtime/src/app.js`, `v3-client.js`,
`v3-shell.js`, any Swift/macOS source, `packages/shall-product/src/index.js`, package.json,
migrations and the pure `capturePolicy.js` / its tests are untouched. `app.js` and the two
existing capture-policy files were read only.

## 1. What this adds

`capturePolicy.js` (worker w66, `docs/implementation/workstreams/v64-capture-policy.md`) is a
pure, deterministic preview/permission/consent state machine. It explicitly left the host
boundary to a later worker. This module is that bridge: it wires **real** filesystem facts,
**approved** workspace roots, the **host authorization hook**, the **screenshot origin
allowlist**, trusted **screenshot metadata** and an **audit sink** to the unchanged pure policy.

It still captures nothing. It does not take screenshots, read the clipboard, write files,
start a timer/watcher, call the network or send/import anything. A `dispatch` returned on
consent is **metadata/plan only** (resources, screenshot metadata + crop/redaction rectangles,
destination, side effects, grant id, flags). Executing it — and applying crop/redaction pixels
— is the host/native executor's job.

| U04 requirement | Delivered by this module |
|---|---|
| Finder selection preview | `previewFinder(request)` builds a policy preview over **canonical** `fs.realpath` paths; each selection is `lstat`'ed and must be a regular file or directory inside an approved root; size/kind are read from the filesystem and never trusted from the request. |
| Screenshot preview / origin | `previewScreenshot(request)` normalizes the exact origin, requires it in the per-workspace allowlist, and uses `screenshotMeta` (when injected) as the authoritative image metadata source. |
| Cancel / denial | `cancel`, `deny` delegate to the policy; `revoke`, `revokeAll`, `setOptIn(patch)` (turning a family off) and `pruneExpired` are exposed. Every state change above invalidates `getDispatch(...)` immediately. |
| Redaction | Crop + redaction rectangles stay preview/digest/dispatch metadata; the service never reads pixels and the host must apply them. `screenshotMeta` mismatch or crop/redaction change alters the digest. |
| Permission | On-demand only: `requestPermission(id)` → host asks macOS → `resolvePermission(id,{granted})`. Preview never requests or logs a permission request. Granting changes the digest; the old digest is rejected with `capture/preview-changed`. |
| No passive capture | Both families start opted **out**; every preview requires `userInitiated: true`; no timers, polling, startup hook, clipboard or capture API exists in the module. All methods are synchronous and only run when called. |
| Real path / symlink safety | `filesystem.realpath`/`filesystem.lstat` hooks (defaults: `node:fs` sync functions) are injectable. Symlinks whose real target escapes the root are denied; in-root symlinks preview as their canonical target; a file replaced/deleted/resized/symlink-swapped after preview is caught immediately before consent by a host recheck. Destination ancestors are realpath-checked for symlink escape. |
| Workspace authorization | The host `authorize(payload)` hook is wired to the policy: called for `operation:'preview'` and again for `operation:'dispatch'` (the policy fails closed on throw, Promise, non-boolean or a bad grantId). No hook = deny. |
| Digest / consent | `consent(previewId,{digest,confirm})` only forwards when the supplied digest equals the current preview digest and `confirm === true`; the service adds a host preflight (below) then calls the policy's own recheck. |
| Audit redaction + injectable sink | `audit(filter)` returns the policy's redacted event copies. An optional `auditSink` (function or `{write(event)}`) receives the same redacted events in sequence order with a watermark: no duplicates after success, retried after failures; sink failure never blocks the state transition. Service status exposes failure count/last error code only. |
| Idempotence | Replayed `consent`/`complete` are `capture/invalid-state` (policy); `getDispatch(id-or-previewId)` is a stable read while the preview is still `consented`, and returns `null` after complete/fail/cancel/revoke/expire/opt-in-off. |

## 2. Public API

```js
import {
  createCaptureService, CAPTURE_SERVICE_VERSION, CAPTURE_SERVICE_ERROR_CODES, CAPTURE_SERVICE_METHODS,
} from './captureService.js'; // from apps/local-runtime/src/captureService.js
```

`createCaptureService(options = {})` → frozen service object (all methods synchronous).

### 2.1 Options

| Option | Type / default | Meaning |
|---|---|---|
| `policy` | optional `CapturePolicy` instance, or the `capturePolicy` module namespace | When omitted the service constructs its own `CapturePolicy` wired to the options below. An injected instance is trusted to carry its own policy hooks; the service still does its own real-path / roots / origin / destination checks around it. Passing the module namespace lets a host swap the pure implementation; the default is the merged `packages/shall-product/src/capturePolicy.js` imported directly (no index.js edit). |
| `roots` | `Record<workspaceId,string[]>` or `({workspaceId,action,operation,kind}) => string[]` | **Approved** workspace roots. Never accept these from a request body. Every root is `normalizeAbsolutePath`'d, `realpath`'d and `lstat`'d as a directory at preview and again by the policy/consent; `/` is rejected; empty/missing/throwing roots = `capture/roots-unavailable`. A symlinked root alias is accepted and the canonical root is enforced. |
| `origins` | `string[]` or `Record<workspaceId,string[]>` or `({workspaceId,action,operation,kind}) => string[]` | Screenshot origin allowlist (exact normalized `http(s)://host[:port]` or `app:<bundle-id>`; no wildcards). Re-resolved by the policy at consent and by the service preflight. Missing/empty = `capture/origin-not-allowed`. |
| `authorize` | `(payload) => boolean \| {allowed:boolean, grantId?:string}` | Host workspace/spend/any authorization hook. Called by the policy for preview and dispatch; Promise/throw/non-allow = deny. Absent = deny (`capture/authorization-denied`). |
| `clock` | `() => Date \| epochMs`; default `() => new Date()` | Injectable clock for TTL/expiry and audit timestamps (via the policy). |
| `screenshotMeta` | optional `({operation, workspaceId, action, origin, image, previewId?}) => {mimeType,width,height,byteLength?}` | Trusted image metadata provider. Called synchronously at screenshot preview (`operation:'preview'`) and again immediately before consent (`operation:'dispatch'`, with `previewId`); a changed MIME/dimension/byteLength revokes (`capture/authorization-revoked`, reason `screenshot-changed`). Throw/Promise/null/invalid → `capture/metadata-unavailable`. If omitted, the policy validates caller-supplied metadata. |
| `filesystem` | `{realpath, lstat}`; defaults `node:fs` `realpathSync`/`lstatSync` | Injectable filesystem hooks. Both are called on explicit service calls only. |
| `auditSink` | optional `(event) => void` or `{ write(event) }` | Receives **redacted** policy event copies in sequence order (same stream as `audit()`), on a watermark. Sink throw is caught/counted, watermark stays, next explicit service call retries; state transitions still succeed. |
| `optIn` | optional `{finder?:boolean, screenshots?:boolean}`; default both `false` | Initial policy opt-in. Both families are off until the owner explicitly enables them. |
| `previewTtlMs` | optional (policy default 5 min; 1 s–24 h) | Preview lifetime. |
| `maxAuditEvents` | optional (policy default 2000; 10–100000) | Policy audit ring size. |
| `idFactory` | optional | Policy id factory (tests). |

Unknown options, wrong hook types, an invalid `policy` object and an unknown `filesystem` key
throw `CapturePolicyError` with `code: 'capture/invalid-options'`.

### 2.2 Service methods

| Method | Behaviour / return |
|---|---|
| `previewFinder(request)` | Validates + canonicalizes the Finder selection, approves destination boundary, calls `policy.begin`. Returns the **preview snapshot** (state `previewed`; `dispatch:null`, `consentId:null`). Requires `request.userInitiated === true`. |
| `previewScreenshot(request)` | Same for screenshot actions: origin allowlist + optional trusted metadata, then `policy.begin`. Requires `request.userInitiated === true`. |
| `consent(previewId, {digest, confirm})` | Host preflight (see §3.3) then `policy.consent`. On success returns the `consented` snapshot with `dispatch` and `consentId` = dispatch id. Throws the policy code on failure (`confirmation-required`, `preview-changed`, `permission-required`, `invalid-state`, `expired`, `authorization-revoked`). |
| `getDispatch(consentId)` | Accepts a dispatch id (`snapshot.consentId`) **or** a preview id. Returns a deep copy of the dispatch **only while state is `consented`**; otherwise `null` (after complete/fail/cancel/revoke/expire/opt-in-off). Read is stable/idempotent; mutation of the returned object cannot alter internal state. |
| `getPreview(previewId)` | Snapshot (decorated with `consentId`) or `null`; lazily expires overdue previews. |
| `requestPermission(previewId)` | Only after an explicit user "grant" action: transitions a `not-determined` screenshot preview to `permission_pending` (state only; the host now asks macOS). Finder → `permission-not-needed`. Never called implicitly. |
| `resolvePermission(previewId, {granted})` | Reports the host's real answer. `true` → `granted` + back to `previewed` with a **new digest**; `false` → `denied` terminal state. Unknown id → `not-found`; wrong state → `invalid-state`; non-boolean → `invalid-request`. |
| `cancel(previewId, {reason?})` | `previewed`/`permission_pending`/`consented` → `cancelled`; removes dispatch. |
| `deny(previewId, {reason?})` | `previewed`/`permission_pending` → `denied` (`by:'user'`). |
| `revoke(previewId, {reason?})` | Any non-terminal → `revoked`; removes dispatch. |
| `revokeAll({reason?})` | Revokes every non-terminal preview. |
| `complete(previewId)` | Only from `consented` → `completed`; removes dispatch. Host calls after executing exactly the dispatch. |
| `fail(previewId, {reason?})` | Only from `consented` → `failed`; reason is sanitized. |
| `list(filter?)` | Preview snapshots (defensive copies, decorated with `consentId`). Optional exact filter keys: `workspaceId`, `kind` (`finder`/`screenshot`), `state`. Invalid filter → `invalid-request`. **Unfiltered for its caller** — the route must scope it to authorized workspaces. |
| `audit(filter?)` | Pure policy audit event copies; filter keys `previewId`, `type`, `afterSeq`, `limit` exactly as the policy defines. Invalid filter → `invalid-request`. Events are redacted; no structured path/name/digest fields. |
| `getOptIn()` / `setOptIn(patch)` | Get/copy; enabling is explicit, disabling a family immediately revokes its active previews (`revokedIds`). Invalid patch → `capture/invalid-opt-in`. |
| `pruneExpired()` | Expires all overdue previews (`{expiredIds, at}`). Expiry is otherwise lazy on next read (`getPreview`, `list`, `consent`, `getDispatch`, ...). |
| `status()` | Safe diagnostics: `{schema,policyVersion,optIn,previews:{total,byState},auditSink:{configured,delivered,failures,watermarkSeq,lastErrorCode}}` (no paths/secrets). |

Every snapshot returned by the service is a defensive copy with the extra top-level field
`consentId`: the `dispatchId` while `state === 'consented'`, else `null`.

### 2.3 Request shapes

**`previewFinder(request)`** — exact fields:

```js
{
  userInitiated: true,                 // required literal; see §3.1
  kind?: 'finder',                     // optional; anything else is kind-mismatch
  workspaceId: 'ws_...',               // trimmed 1–200 chars
  action: 'open_with_shall',           // any FINDER action id
  selection: [
    '/abs/approved/root/file.txt',     // string or { path, kind?:'file'|'folder', sizeBytes? }
    { path: '/abs/approved/root/dir', kind: 'folder' },
  ],
  destination?: 'relative/path',       // required only for add_to_workspace / generate_documentation / import_game_project
}
```

- Selection max 200; paths are absolute POSIX, normalized, no `..`/`.`/encoded traversal/backslash/NUL.
- `sizeBytes` / `kind` (when supplied) must match what `lstat(realpath(path))` reports; otherwise
  `capture/resource-metadata-mismatch` / `capture/resource-kind-mismatch`.
- The returned `resources` contain the **canonical** path and `canonicalPath`, actual `kind`,
  actual `sizeBytes` (files) / `null` (folders), sorted by path, deduplicated; aliases of the
  same real path are `capture/duplicate-resource`.
- Unknown fields → `capture/invalid-request`. `destination` on a non-write action →
  `capture/invalid-request` (from the policy); missing destination → `capture/destination-required`.

**`previewScreenshot(request)`** — exact fields:

```js
{
  userInitiated: true,
  kind?: 'screenshot',
  workspaceId: 'ws_...',
  action: 'ask_about',                 // any SCREENSHOT action id
  origin: 'https://app.example.com',   // or app:<bundle-id>, must be allowlisted
  image?: { mimeType:'image/png', width:800, height:600, byteLength:2048 }, // required unless screenshotMeta supplies it
  crop?: { x, y, width, height },      // default full image
  redactions?: [{ x, y, width, height, reason? }], // max 100, inside crop
  permission?: 'granted' | 'not-determined' | 'denied' | 'restricted',  // default not-determined
}
```

With `screenshotMeta` configured the hook's return value becomes the image metadata (the
request's `image`, if any, is passed through to the hook as context only).

### 2.4 Dispatch (plan, no execution)

Available only on a `consented` snapshot / `getDispatch(consentId)` while still `consented`:

```
{
  dispatchId, previewId, previewDigest, action, kind, label, workspaceId,
  resources,                    // exactly the previewed canonical selection
  screenshot,                   // normalized { image:{mimeType,width,height,byteLength,pixelCount}, origin, crop, redactions } | null
  destination,                  // { relative, root, path } | null
  grantId, authorizedAt, target, writesWorkspace, requiresDestination, sideEffects,
  selectedResourcesOnly: true, backgroundCapture: false, clipboardPolling: false,
}
```

There are no bytes/dataUrl/pixels/clipboard fields. The host must execute **exactly** this
plan (crop/redaction rectangles included), then call `complete(previewId)` or
`fail(previewId,{reason})`.

### 2.5 Error codes added by the service

All errors are the policy's `CapturePolicyError` (`.code`, `.details`, `.previewId` where
applicable). New codes on top of the policy's own vocabulary:

| Code | When |
|---|---|
| `capture/user-action-required` | `previewFinder` / `previewScreenshot` called without `userInitiated: true`. No preview/event is created. |
| `capture/resource-unavailable` | Lexical path is inside an approved root (or a valid root) but `realpath`/`lstat` fails, or the stat is unusable. |
| `capture/resource-kind-mismatch` | Selected entry is not a regular file/folder, or declared `kind` differs from the filesystem. |
| `capture/resource-metadata-mismatch` | Declared `sizeBytes` differs from `lstat.size`, or a folder carries a size. |
| `capture/destination-escape` | Deepest existing destination ancestor realpaths outside the canonical root; destination parent is not a directory; boundary cannot be verified. |
| `capture/metadata-unavailable` | `screenshotMeta` threw, returned a Promise, null or a non-object. |

The existing policy codes also surface unchanged (`capture/path-traversal`,
`capture/path-outside-roots`, `capture/path-escape`, `capture/roots-unavailable`,
`capture/origin-not-allowed`, `capture/invalid-origin`, `capture/unknown-action`,
`capture/kind-mismatch`, `capture/feature-disabled`, `capture/permission-required`,
`capture/invalid-state`, `capture/expired`, `capture/preview-changed`,
`capture/confirmation-required`, `capture/authorization-denied`,
`capture/authorization-revoked`, `capture/not-found`, ...).

## 3. How the host boundary works

### 3.1 Explicit action and opt-in

- Both families start **off**. `preview*` first checks the family opt-in; off → `capture/feature-disabled`
  (before any filesystem probe).
- Every preview request must include literal `userInitiated: true`. Absence/false →
  `capture/user-action-required`, no preview and no audit event. This flag is a **contract
  marker, not a security boundary**: the route must set it only from a real user gesture
  handler (Finder Quick Action / screenshot shortcut / preview button), never from a timer,
  watcher, boot hook, clipboard change or background poll. Do not trust a client-supplied
  `true` as proof.
- There is no scheduler, timer, interval, listener or implicit capture anywhere in the module
  (asserted by a static source test). All methods are synchronous.

### 3.2 Real paths, roots, symlinks

At preview for every Finder selection (after the policy's lexical normalization):

1. `lexical = normalizeAbsolutePath(path)` rejects `.`/`..`/encoding/relative/`~`/NUL.
2. `canonical = filesystem.realpath(lexical)`; if this fails: `capture/resource-unavailable`
   when the lexical path was under an approved root's lexical form, else
   `capture/path-outside-roots`.
3. `canonical` must be inside one of the **canonical** approved roots. A lexical path inside
   a root whose real path is outside → `capture/path-escape` (symlink escape). Otherwise
   outside → `capture/path-outside-roots`.
4. `filesystem.lstat(canonical)` decides kind (`file`/`folder`) and true size. Other file
   types are rejected. Declared kind/size must match.
5. Duplicate canonical paths (including two aliases of the same file) → `capture/duplicate-resource`.
6. **The preview shows `canonical`, not the symlink alias.** So a later symlink retarget does
   not redirect dispatch: the dispatch names the canonical file that was previewed.
7. A selection through a symlinked alias of the approved root (e.g. `/tmp` → `/private/tmp`)
   resolves to the canonical root and is accepted.

Approved roots are canonicalized the same way: `normalizeAbsolutePath` → `realpath` →
`lstat` must be a directory; `/` and empty lists are rejected; max 64 roots; duplicate
canonical roots are dropped. Root order is preserved (the destination uses `roots[0]`, the
same convention as the pure policy).

### 3.3 Consent-time host preflight and revocation

`consent()` first applies the policy's cheap checks (state, `confirm === true`, permission
satisfied, exact 64-hex digest). Only when those pass does the service run its own live
recheck using the injected filesystem / providers:

| Situation | `details.reason` returned in `capture/authorization-revoked` |
|---|---|
| roots provider now throws/empty/missing | `roots-unavailable` |
| a previewed path is no longer inside the approved roots | `path-outside-roots` |
| path deleted / `realpath` changed / kind or file size changed | `path-changed` |
| destination root changed | `destination-changed` |
| destination ancestor realpath escapes the root (e.g. new symlink) | `destination-escape` |
| origin allowlist lookup fails | `origins-unavailable` |
| origin was removed from the allowlist | `origin-revoked` |
| `screenshotMeta` throws / returns invalid | `screenshot-meta-unavailable` |
| `screenshotMeta` metadata changed | `screenshot-changed` |

On any of these the service calls `policy.revoke(previewId, {reason})` (state `revoked`,
dispatch cleared, audit `preview_revoked` with the reason), then throws
`CapturePolicyError('capture/authorization-revoked', ..., {previewId, reason})`.

If the preflight passes, `policy.consent` re-runs the pure policy's own recheck: roots
re-resolved, canonical path still equal to the previewed `canonicalPath` (via the
`canonicalizePath` hook), origins re-resolved, destination recomputed, and
`authorize(payload, operation:'dispatch')` called again. Its failures throw the same
`capture/authorization-revoked` code with reasons `roots-unavailable`, `path-outside-roots`,
`path-changed`, `destination-changed`, `origins-unavailable`, `origin-revoked`, `hook-denied`
and log an `authorization_revoked` audit event.

If the preview's state is not `previewed`, the approval is malformed, the digest is not a
64-char hex string, or the permission is not satisfied, the service does not preflight and
simply lets the policy throw its precise error (`invalid-state`, `confirmation-required`,
`preview-changed`, `permission-required`).

### 3.4 Destination boundary

Relative destinations are first validated lexically by `normalizeDestination` (no `..`/`.`/
absolute/`~`/encoded traversal/empty segments). The service then walks from
`canonicalRoot + '/' + relative` upward to the first path that exists, `realpath`s it, and
requires it to be inside the canonical root. If that deepest existing ancestor is not the
destination itself it must be a directory (via its real `lstat`). Consequences:

- a symlinked directory or file target escaping the root → `capture/destination-escape`;
- an existing non-directory parent → `capture/destination-escape`;
- a non-existing destination under the root (the normal case) → allowed;
- an in-root symlink to an in-root directory → allowed;
- the same check runs again at consent (a symlink created after preview is caught).

The lexical destination is what is put in the dispatch (`{relative, root, path}`); the host
executor should re-check containment / open safely right before writing (TOCTOU remains).

### 3.5 Screenshot origin and metadata

- `origin` is normalized with the pure policy's `normalizeOrigin` (lowercased, exact origin
  only; no path/query/fragment/credentials; `app:<bundle-id>` lowercased) and must be an exact
  entry of `origins` for that workspace. Allowlist presence and containment are checked both
  at preview and (via the policy + service preflight) again at consent.
- `screenshotMeta` is the host's chance to supply/verify **real** metadata instead of trusting
  the client. The service calls it only after origin/opt-in/user checks succeed. It must be
  synchronous. Its result image is what the policy normalizes/validates; at consent it is
  called again with `operation:'dispatch'` + `previewId` and the normalized
  MIME/width/height/byteLength must be unchanged or the preview is revoked
  (`screenshot-changed`).
- The service does **not** decode image bytes, verify magic bytes, read screenshot files, or
  apply crop/redaction rectangles. The host must do that in `screenshotMeta`/the executor.

### 3.6 Authorization and audit

- `authorize(payload)` receives the pure policy payload:
  `{operation:'preview'|'dispatch', previewId, action, kind, workspaceId, digest, resources,
  screenshot, destination, permission}`. Return `true` or `{allowed:true, grantId?}` to allow;
  anything else (including throw, Promise, non-boolean) is denial. The service never re-asks
  the hook itself; the policy calls it at preview and at consent (dispatch gate).
- Audit events are exactly the pure policy's redacted events (`preview_created`,
  `permission_requested`, `permission_resolved`, `preview_denied`, `consent_granted`,
  `dispatch_completed`, `dispatch_failed`, `preview_cancelled`, `preview_revoked`,
  `preview_expired`, `authorization_denied`, `authorization_revoked`, `opt_in_changed`).
  Structured fields carry ids/codes/counts only — no paths, resource names, image metadata,
  digests or prompts. User reasons are sanitized by the policy (credentials redacted,
  control chars/whitespace normalized, ≤200 chars). **A user-supplied reason can still
  contain an arbitrary path or word**; do not stuff sensitive text into reasons, and do not
  treat reason text as a safe field for display without escaping.
- `auditSink` mirrors the same event stream via a sequence watermark:
  `listEvents({afterSeq: watermark})` → for each event `sinkWrite(structuredClone(event))` on
  success advance watermark. A sink throw is caught, counted (`status().auditSink.failures`),
  stores only the error `code`/`name` (`lastErrorCode` — never the message), and the next
  explicit service call retries from the same watermark. Delivery is at-least-once if the
  sink fails after accepting an event, at-most-once per healthy write sequence. Sink failure
  never throws from the service and never changes a policy decision. If events are evicted
  from the policy ring before a failing sink recovers, they cannot be redelivered (bounded).
- Previews rejected before `policy.begin` (path escape, traversal, missing user action,
  invalid metadata provider, etc.) produce **no** policy preview and **no** audit event —
  same as the pure policy's own pre-begin validation failures. Route-level logging may add
  those error codes if a durable rejection trail is wanted.
- Service status never includes paths or secrets.

## 4. Verification

Environment: Node v24.15.0, worktree `.worktrees/worker-131-capture-wire`, branch
`swarm/v64-capture-wire`, base `3d2cb462b54ac03fe0041dcdf3fce1e3a952e9c7`.

```
node --test apps/local-runtime/test/v64-capture-service.test.js
  tests 22 · pass 22 · fail 0 · skipped 0

node --test packages/shall-product/test/capturePolicy.test.js
  tests 22 · pass 22 · fail 0 · skipped 0   (unchanged pure policy; ran at base/worktree)

npm test --workspace=@shall/local-runtime --silent
  tests 847 · pass 830 · fail 0 · skipped 17 · exit 0   (includes the 22 new tests in this file)

node --test apps/local-runtime/test/v64-capture-service.test.js packages/shall-product/test/capturePolicy.test.js
  (same two files: 22 + 22 pass; the pure policy file was run unchanged at its own path)
```

The full local-runtime suite was run from this worktree after the node_modules copy from the
main checkout (`node_modules` is git-ignored and is not part of the commit); no file in the
commit is imported by any other suite test. The suite includes this workstream's 22 tests
(v64-capture-service.test.js), all passing.

The new test file has 22 top-level tests (all pass):

- **opt-in**: default off, separate family enable, feature-disabled before FS work, invalid patches;
- **explicit action**: missing/false/non-boolean `userInitiated` → `user-action-required`, no preview/audit; unknown request fields;
- **finder preview**: canonical paths, actual kind/size/name, sorted resources, plan flags, preview digest, no dispatch, authorize payload, defensive copies;
- **traversal/outside**: `..`, relative, `~`, percent-encoded traversal, `/`, outside root, sibling-prefix path, missing file;
- **symlinks**: file/dir escape rejected; in-root symlink resolves to canonical target; root alias accepted;
- **metadata**: kind/size mismatch, folder with size, kind not accepted by action, duplicate via alias, unknown action, kind mismatch;
- **destinations**: relative-only, traversal, absolute, missing, non-write action, symlinked dir/file escape, in-root link, non-directory parent;
- **consent/digest**: confirm required, wrong/short digest, extra fields, dispatch shape & flags, `consentId`, `getDispatch` by both ids, no replay, defensive copies;
- **permission**: not-determined → pending → granted digest change → old digest rejected → consent; pending → denied terminal; denied preview refuses re-prompt; Finder permission-not-needed; invalid decision; not-found;
- **origin**: normalization (uppercase/app), exact allowlist, invalid origin shapes, allowlist revocation at consent;
- **screenshotMeta**: preview/consent calls, authoritative metadata, crop + redactions in preview/digest/dispatch, metadata change revokes, throwing/async/null provider fails closed;
- **cancel/deny/revoke/revokeAll/opt-in off**: dispatch invalidated (null) immediately, terminal states reject transitions;
- **complete/fail**: single transition, outcomes/dispatch ids, sanitized failure reason in outcome + audit;
- **expiry**: exactly TTL, lazy audit once, consent `expired`, dispatch null after expiry, pruneExpired, state filter;
- **idempotence + sink**: repeated `getDispatch` equal/defensive, replay rejected, audit seq unique/ordered, sink receives each event once, status counters;
- **audit redaction/filters**: no paths/names/digests in events, credentials redacted, filters/limit/afterSeq, invalid filter, defensive copies;
- **post-preview FS changes**: delete, content/size change, symlink swap → `authorization-revoked` (`path-changed`) and `revoked`;
- **authorization/roots**: dispatch hook denial (`hook-denied`) logs `authorization_revoked`; root removal/change revokes (`path-outside-roots`/`roots-unavailable`); preview denial leaves denied record + audit; missing hook denies;
- **destination retarget after preview** → `destination-escape` revocation;
- **injection**: failing filesystem hook, policy module namespace, pre-built CapturePolicy instance, invalid options;
- **audit sink failure**: state transition still succeeds, failures counted, lastErrorCode only, retry from watermark without duplicates;
- **purity**: exactly two imports (`node:fs` + capturePolicy), no timer/clipboard/capture/network/write calls, frozen synchronous service, all documented methods present.

`node --test packages/shall-product/test/capturePolicy.test.js` still passes 22/22 (the pure
policy was not edited).

## 5. Integration notes — `app.js` routes and UI next (NOT done here)

This handoff deliberately stops at the host-ready adapter. The following is the wiring plan
for a follow-up worker who owns `app.js`/`v3-client.js`; it is not implemented or tested here.

### 5.1 Where the service goes in `app.js`

- Add a direct source import near the other V6.4 additive imports:
  `import { createCaptureService } from './captureService.js';`
- Construct one service per `createApp` instance (after DB open), e.g. a
  `captureService` const; consider a `createApp({ captureService: captureServiceOverride })`
  seam like `repairRoots`/`repairDiagnostics` for route tests.
- **Approved roots must come from server-side state, never the request.** There is no
  workspace filesystem-root column today: `workspaces` = id/org_id/name/created_at;
  `projects` = id/workspace_id/name/.../repo_path (repo_path added in 0007);
  `repositories` = id/project_id/.../local_path. Good sources for a `roots(workspaceId)` provider:
  the `repo_path` values of projects in the explicitly authorized workspace, and/or
  `repositories.local_path` values for those projects, and/or a future explicit owner-granted
  folder allowlist (native folder picker) stored in settings. Whatever source is chosen,
  return only paths the owner approved for that workspace; do not accept roots via the route
  body. `roots` may be a function `({workspaceId}) => string[]` so lookups are always current
  (removed/changed roots revoke at consent).
- Screenshot origins: an explicit exact allowlist per workspace (e.g. `app:<bundle-id>` for
  the Shall host, plus any approved web app origins). Do not derive from the request's
  `Origin` header automatically without an owner allowlist.
- **Per-request identity binding.** `authorize(payload)` only receives the policy payload, not
  the Hono context. Because service methods are synchronous, either:
  1. wrap the call in `AsyncLocalStorage.run(authContext, () => service.previewFinder(...))`
     and have `authorize` read that context and call
     `principalAuthz.authorize(ctx, { type:'workspace', id: payload.workspaceId, action:'write' })`
     (return false on any throw); or
  2. create a service per session/principal whose `authorize` closure is bound to that
     session's live `authContext` (never share that service across principals unless the hook
     re-reads the session on every call).
  An absent context or missing hook must return deny. Do not put principals/roles in the
  request body.
- `screenshotMeta`: supply the real metadata from the host. If the route accepts screenshot
  bytes, validate the actual format/dimensions/byteLength there (magic bytes/decoder), then
  return that metadata from `screenshotMeta`; do **not** trust client `width`/`height`/
  `byteLength`. If bytes are stored on disk, the host file access is out of scope here.
- `auditSink`: optional; if wired to a durable store make it fast/synchronous-safe and store
  only the event (reason included — escape before rendering). No DDL/queue is added here.
- `clock`: pass a test clock seam (e.g. `captureNow = null`) for route tests; production uses
  the default.

### 5.2 Route sketch (suggested; follow existing Hono style in `app.js`)

All routes under the existing V6.4 §5 session gate (the global middleware already requires a
live session for non-public paths). New `/api/v1/capture/...` routes fall through to the
`authz/route-not-wired` instance-owner-only default in `authGateAuthorizeRequest`, so for
shared workspaces add an explicit branch in that function (or intentionally keep capture
owner-only for now) and mirror the per-workspace check in the handler:

```text
POST /api/v1/capture/finder/preview          -> previewFinder({...picked, userInitiated:true})
POST /api/v1/capture/screenshots/preview      -> previewScreenshot({...picked, userInitiated:true})
POST /api/v1/capture/previews/:id/permission/request -> requestPermission(id)          // only from an explicit button
POST /api/v1/capture/previews/:id/permission/resolve -> resolvePermission(id, {granted: body.granted === true})
POST /api/v1/capture/previews/:id/consent      -> consent(id, {digest: body.digest, confirm: body.confirm})
GET  /api/v1/capture/consents/:consentId/dispatch -> getDispatch(consentId)           // verify it is for an authorized workspace
POST /api/v1/capture/previews/:id/cancel       -> cancel(id, {reason?})
POST /api/v1/capture/previews/:id/deny         -> deny(id, {reason?})
POST /api/v1/capture/previews/:id/revoke       -> revoke(id, {reason?})
POST /api/v1/capture/previews/:id/complete     -> complete(id)
POST /api/v1/capture/previews/:id/fail         -> fail(id, {reason?})
GET  /api/v1/capture/previews?workspaceId=...  -> list({workspaceId,kind,state})
GET  /api/v1/capture/audit?previewId=...       -> audit(filter)
GET  /api/v1/capture/opt-in                    -> getOptIn()
PUT  /api/v1/capture/opt-in                    -> setOptIn(patch)                     // owner-only, explicit toggle
POST /api/v1/capture/revoke-all                -> revokeAll({reason?})               // owner-only
```

Handler rules:

- Pick only the policy request fields from the body (`workspaceId, action, selection /
  origin,image,crop,redactions,permission, destination`), set `userInitiated: true` in the
  handler after it is reached from the explicit UI action, never from a GET/boot/poll path.
- On every by-id route first `getPreview(id)` (or resolve `getDispatch(consentId)`'s
  previewId), read its `workspaceId`, and require authorization for that workspace
  (`authzRequire(c, ctx, {type:'workspace', id, action:'write'|'read'})`); deny with 404
  rather than leaking existence. `list()`/`audit()` are unfiltered at the service layer —
  filter by authorized workspace ids (or restrict audit to owner) before returning.
- Map `CapturePolicyError` via `.code`: `not-found` → 404; `authorization-denied` /
  `authorization-revoked` → 403 (or 404 for unavailable resources); `invalid-state`,
  `expired`, `preview-changed` → 409; `permission-required`, `confirmation-required`,
  `feature-disabled`, `user-action-required` → 400/403; all other `capture/invalid-*`,
  `resource-*`, `path-*`, `origin-*`, `destination-*`, `unsupported-format`,
  `metadata-unavailable`, `kind-mismatch`, `unknown-action` → 400. Always include `code`
  and the safe message; never propagate hook exception text (the policy drops it).
- `GET .../dispatch` returns the plan only while state is `consented`; `getDispatch` returns
  `null` after cancel/revoke/expire/complete/fail/opt-in-off → route should answer 409/410
  and the executor must **not** act. Re-read `getDispatch` immediately before execution.
- `complete(previewId)` / `fail(previewId,{reason})` after the host executor finishes;
  `fail` reasons are sanitized by the policy, but keep reasons short and free of secrets.
- Content type: `application/json`; snapshots are JSON-serialisable.

### 5.3 UI flow (v3-client or native surfaces; not edited here)

1. Settings → Permissions/Privacy: two separate, default-off opt-in switches
   ("Finder quick actions", "Screenshot shortcut actions"). Toggling is explicit owner action;
   turning one off calls `setOptIn` (immediately revoking that family's previews). Do not
   auto-enable at startup or persist enablement without an explicit owner choice.
2. Entry points: Finder context-menu/Quick Action calls `finder/preview` with the selected
   paths; screenshot shortcut captures (native; not this module) and calls
   `screenshots/preview` with origin + metadata (or screenshotMeta on the server). Never
   create previews from a timer, window focus, clipboard watcher, boot or background scan.
3. Preview sheet shows exactly what the digest covers: canonical selected resources
   (path/kind/size), screenshot metadata + origin + crop + redaction count/rectangles,
   destination, `plan.sideEffects`, permission state. Show **everything** before asking for
   consent.
4. If permission is `not-determined` show an explicit "Allow Screen Recording" button:
   call `previews/:id/permission/request` (service state → `permission_pending`), have the
   native host ask macOS (`CGPreflightScreenCaptureAccess`/`CGRequestScreenCaptureAccess`
   or System Settings — native/Swift work, out of scope here), then call
   `permission/resolve` with the real boolean. On grant the snapshot's `previewDigest`
   **changes** — re-render from that snapshot and use the new digest. If denied/restricted,
   show why and stop; do not re-prompt from policy state.
5. Confirm sends `{digest: <current previewDigest>, confirm: true}`. On success the response
   has `state:'consented'`, `dispatch`, `consentId`. Execute the plan exactly (host executor);
   then `complete` or `fail`. Cancel/Deny buttons call the matching routes at any time; a
   response with a revoked/expired state must clear the dispatch UI. If the host is asked to
   act again, call `getDispatch(consentId)` and treat `null` as "do not execute".
6. Screenshot previews must show crop/redaction overlays and the host must apply them to
   pixels before any use; the service only carries metadata. No screenshot bytes are read by
   this service or present in its snapshots.
7. After permission grant/denial, opt-in change, or any preview change, refresh from the
   returned snapshot rather than reusing stale `digest`/state.

### 5.4 Tests to add when wiring (not in this workstream)

- `createApp` route tests under the auth gate: signed-out 401; non-owner without workspace
  access 404/403; workspace member with writer can preview/consent; list/audit scoped;
  opt-in owner-only; body never controls roots.
- UI flow tests (DOM) for preview rendering, digest refresh after permission grant, cancel
  invalidation, denial states, no preview created on non-user code paths.
- Native/Swift tests for actual Finder action/shortcut/ScreenCaptureKit permission prompt,
  actual CSPRNG screenshot capture and redaction pixel application.

## 6. Limits / not done (honest boundary)

- **No app.js route, UI, Swift, package export, migration, settings key or other file was
  changed.** This module is not imported by any runtime file yet; it is a host-ready adapter,
  unmerged and untested end-to-end against HTTP/UI/native.
- **No actual clipboard/screen capture, TCC prompt, Finder click, or screenshot bytes.** The
  service returns metadata/plan; screenshotMeta is caller-provided. The host must verify real
  image format/dimensions/bytes and apply crop/redactions.
- **No TOCTOU-elimination.** Paths are rechecked right before consent, but no file
  descriptors are held; the host executor must re-open safely and fail closed if the path
  changed again during execution. Destination boundaries are checked at preview and consent;
  the writer must still open safely inside the root.
- **In-memory only.** Previews, permission state, opt-in and the audit ring live in the
  service instance (one process, lost on restart). There is no durable consent record or
  durable audit. The sink is optional; delivery is watermark-based and can only retry from
  the policy ring (evicted events cannot be replayed). Sink failures never throw but are
  counted in `status().auditSink`; route-level error logging should record rejected
  pre-begin requests if a trail is required.
- **Trusted host hooks.** roots, origins, authorize, screenshotMeta and filesystem are trusted
  host code. The service cannot verify that a root is truly "approved", that the identity
  behind `authorize` is the right principal, or that `screenshotMeta` is truthful. Route and
  host must bind those correctly (see §5). `userInitiated` is a contract marker, not proof.
- **Preview displays canonical paths** (realpath) rather than the symlink alias the user
  selected. A retargeted symlink therefore cannot redirect dispatch; the UI should show the
  canonical path/name. Aliases of the same real path are rejected as duplicates.
- **Service-level consent preflight revocations** call `policy.revoke` (audit
  `preview_revoked` with reason), not the policy's `authorization_revoked` event. The pure
  policy's own recheck (roots/origins/authorize) still logs `authorization_revoked`. Error code
  is `capture/authorization-revoked` in both cases.
- **Origin allowlist may throw** if its entries are malformed (same as pure policy's
  normalization) — treat as fail closed.
- Limits inherited from pure policy: max 200 resources / 4096-char path / 1024-char
  destination / 1 GB file / 2 GB total / 25 MiB screenshot / 100M pixels / 32768 dimension /
  100 redactions / 200-char reason / TTL 1 s–24 h / audit ring 10–100000 (default 2000).
  Destination always uses the first canonical root. Opt-in is per family, not per action.
- No content scanning/DLP, no OCR, no automatic PII detection. Audit redaction covers only
  the pure policy's credential-shape sanitizer on reason strings; a reason supplied by the
  caller can still include a path/other text. Do not log paths/prompts as reasons.
- Audit/sink event delivery starts after the service constructs; `optIn` passed to an injected
  policy instance is applied with `setOptIn` (which logs `opt_in_changed`), while
  `previewTtlMs`/`maxAuditEvents`/`idFactory` only apply when the service builds the policy.
- No live HTTP, browser, Swift or node:test route tests were run for this workstream; only
  fixture tests with temporary directories, an injected clock and an in-memory sink.
- Branch is unmerged; the Lead is the integrator. Do not treat any item here as MERGED or
  DEPLOYED.
