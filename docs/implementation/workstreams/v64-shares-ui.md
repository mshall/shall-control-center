# V6.4 A06 — Settings → Sharing & access UI (handoff)

**Worker:** `w96-shares-ui` · **Branch:** `swarm/v64-shares-ui`
**Worktree:** `.worktrees/worker-96-shares-ui` · **Base:** `9a622bb`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-shares-ui`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT · FIXTURE_TESTED (10 static + real-source VM tests; mocked fetch) on the swarm branch. **Not** LIVE_BROWSER_TESTED. Not merged, not pushed.

**Scope files (the commit contains exactly these):**

- `apps/local-runtime/src/v3-client.js` — additive: supplemental sharing search entry + filter match, `shareUi` state and share functions, `sharingSettingsHtml` card mounted by `renderSettings`, `bindShareSettings`, Settings click delegation, one Arabic `UI_TEXT_AR` title key.
- `apps/local-runtime/src/v3-style.css` — additive V6.4 A06 `.share-*` rules appended at the end.
- `apps/local-runtime/test/v64-shares-ui.test.js` — new, 10 static contract + real-source VM tests with a mocked `fetch`.
- `docs/implementation/workstreams/v64-shares-ui.md` — this handoff.

No `app.js`, routes, migrations, auth/authz code, `settingsRegistry.js`, other tests or other docs were changed.

---

## 1. What was added

A Settings card **Sharing & access** (`#v3-share-section`, `.share-card`) rendered inside the existing
`#v3-settings-sections` grid immediately after the **Permissions** card. It is full-width
(`grid-column: 1 / -1`) and uses only existing theme tokens.

- Title: English `Sharing & access`; Arabic `المشاركة والوصول` via `uiText('settingsSharingTitle', …)`.
- Explicit copy: **no public links**, no email invites, no wildcard/role targets — one resource, one
  exact account ID, only the listed actions. The server re-checks ownership/account/resource per request.
- **Resource type** select: `workspace`, `project`, `conversation`, `prompt`, `game`, `artifact`.
- **Resource ID** input plus prefill buttons **Use current workspace** / **Use current project** when
  `state.workspaceId` / `state.projectId` are available (they load that exact id immediately).
- **Load shares** / **Refresh** (user-triggered only; *rendering Settings never fetches*).
- **Create an account share**: exact account ID, allowed-action checkboxes, optional expiry,
  **Create share** button.
- **Shares list** of the loaded resource: account id, share id, active/expired/revoked state badge,
  granted actions (label + canonical code), expiry (shown raw + local time), created/revoked times,
  creator id. Counts: Active / Expired / Revoked; `Inactive` shown if the runtime reports `active:false`
  without a revoked/expired reason. Rows are server-returned; nothing is invented locally.
- **Revoke…** per unrevoked share opens an inline confirmation requiring an explicit **Confirm revoke**
  click and a non-empty reason (max 500). Already-revoked rows have no revoke button and the JS refuses
  a second revoke before any request. After success the list is reloaded with history.
- **Audit trail** per share: selecting a row issues `GET /api/v1/shares/audit?shareId=…&limit=50`
  and renders event, time, actor account id, entry id, reason, actions and expiry from the entry.
  A **Close audit** button clears the selection. Audit is never auto-fetched by Load or Refresh.

Form values live in `shareUi` (state-backed) and input/change listeners write them back, so the full
Settings re-render after a request keeps the user's draft. Expiry uses `datetime-local`; client-side
validation converts it to ISO UTC (`toISOString()`).

### Search + localization (important nuance)

The V6.5 RTL settings test pins `SETTINGS_SEARCH_SECTIONS` to **exactly the existing 15 ids** and
counts `data-settings-section=` occurrences (15) in every rendered Settings view. To preserve all 15
existing sections and that suite unchanged:

- The sharing card does **not** add a 16th `data-settings-section` attribute. It is
  `data-settings-card="sharing"` and is hidden/shown with the native `hidden` attribute.
- A separate `SETTINGS_SHARING_SEARCH` entry (English + Arabic title and keyword lists) is matched by
  `filterSettingsSections()` and exposed as `filter.sharingMatch`. `matchedIds` remains the canonical
  15 ids only.
- `settingsSearchStatusText()` counts the sharing card **only when it matches**: e.g. `sharing` →
  `1 of 16 sections`; `logo motion` → the original `1 of 15 sections` (so existing tests pass).
  An Arabic sharing query renders the Arabic title/status (`المشاركة والوصول`, `1 من 16 أقسام`).
- Clearing search (button / Escape) restores the sharing card and all 15 canonical sections.
- Existing search, updates, emergency, repair, account, queue, connections sections were not
  modified (regression-tested by their existing suites).

If the Lead prefers a 16th canonical settings section, the two pinned V6.5 test assertions would
need an intentional update in the integration step; this workstream avoided touching those tests
because they were outside its file scope.

## 2. Contract calls (only these four; exact request shapes)

Assumed w95 HTTP contract (the backend routes are **not present in base 9a622bb**; everything below is
exercised against a mocked `fetch` in the VM tests):

| Action | Request | Success handling |
|---|---|---|
| Load / refresh list | `GET /api/v1/shares?resourceType=<type>&resourceId=<id>&includeInactive=true` | requires `{shares: [...]}`; otherwise an honest "unexpected shares response" error and no loaded rows |
| Create | `POST /api/v1/shares` body `{ accountId, resourceType, resourceId, actions }` and, only when set, `expiresAt` (ISO UTC) | requires a 2xx body with an object `share`; notice is shown only after that; form account/expiry cleared and actions reset to `['read']`; list reloaded |
| Revoke | `POST /api/v1/shares/<encoded id>/revoke` body `{ reason }` (trimmed, required in UI) | requires an object `share`; notice only after that; list (and an open audit) reloaded |
| Audit | `GET /api/v1/shares/audit?shareId=<id>&limit=50` | requires `{entries: [...]}`; otherwise an honest error (never shown as "empty") |

`includeInactive=true` is always sent for the list so active, expired and revoked history is visible.
`actions` are sent in canonical authz order (`read, write, delete, execute, approve, manage, share,
export, cost`) and de-duplicated. Client validation mirrors the server enums/limits but the server
is authoritative:

- resource type must be one of the six UI types; resourceId trimmed, 1–500 chars
- accountId trimmed, 1–200 chars; no client-side identity guessing
- at least one action; action must be offered for the chosen type; unknown/invalid values rejected
- optional expiry must parse and be strictly in the future (server rechecks)
- no `expiresAt` key at all when the field is blank
- revoke requires an opened confirmation for the exact loaded share and a non-empty reason ≤ 500

**Type-scoped action lists** (labels shown: View/read, Edit/write, Delete, Execute, Approve, Manage,
Share again, Export, Cost / spend):

| Resource type | Offered actions |
|---|---|
| `workspace` | all 9 (`read write delete execute approve manage share export cost`) |
| `project` | all 9 |
| `conversation` | `read write delete execute approve manage share export` |
| `prompt` | `read write delete execute approve share export` |
| `game` | all 9 |
| `artifact` | `read write delete share export` |

## 3. Honest failure states

`shareErrorInfo()` maps `error.status` / server `code` / optional `details.shareId` into an escaped
`[data-share-error]` alert. Nothing is shown as created/revoked/loaded on failure; no notice is set.

| Condition | What the user sees |
|---|---|
| 401 | "Sign-in required — the session is missing, expired or ended. Nothing was changed." |
| 403 | "Forbidden — this account is not allowed to manage shares for this resource. Nothing was changed." |
| 404 | not found / sharing unavailable for this resource (load wording differs) — nothing changed |
| 409 | Conflict — e.g. an active share already exists; if `details.shareId` is present it is shown in `<code>` with "revoke it first" |
| 400 / 422 | "The runtime rejected this request as invalid. Nothing was changed." |
| 5xx | "The runtime could not complete this request (HTTP n). Nothing is claimed about changes; refresh to verify." |
| network failure | "Could not reach the local runtime. Nothing is claimed about changes; refresh to verify." |
| unexpected 2xx shape | explicit "unexpected shares response" / "did not return the created share" / "did not return the revoked share" / "unexpected audit response" — never a success notice |
| already revoked / unknown share | client validation message; no request |

The HTTP status badge (or `Unavailable`), server code, and a trimmed 200-char runtime detail are
rendered when present, all escaped. No tokens, cookies, headers or resource content are ever read,
stored, logged or displayed. `localStorage` / `console` are not used by the share block.

**Concurrency guards:** a sequence counter (`loadSeq` / `auditSeq`) ignores late responses after a newer
load/audit or a close; the busy flag blocks overlapping create/revoke actions.

## 4. Verification evidence (this worktree, base `9a622bb`, Node v24.15.0)

Node modules were copied from the parent checkout so relative `@shall/*` workspace symlinks resolve
inside this worktree (node_modules is ignored/untracked).

- `node --check apps/local-runtime/src/v3-client.js` — pass
- `node --test apps/local-runtime/test/v64-shares-ui.test.js` → **10 tests · 10 pass · 0 fail**
- `node --test test/v64-shares-ui.test.js test/v65-rtl-settings-ui.test.js test/v64-repair-ui.test.js`
  → **31 tests · 31 pass · 0 fail** (existing search/RTL and repair suites still green)
- `node --test test/v65-rtl-settings-ui.test.js test/v64-repair-ui.test.js test/v64-emergency-ui.test.js test/v64-account-ui.test.js`
  → **52 tests · 52 pass · 0 fail**
- Full local-runtime suite (`node --test test/*.test.js` from `apps/local-runtime`):
  **676 tests · 668 pass · 0 fail · 8 skipped · exit 0** (≈41 s; Node v24.15.0). The 8 skips are the
  pre-existing opt-in E2E gates that need env vars (`SHALL_V64_CHANNEL_ISOLATION`,
  `SHALL_V64_EMERGENCY_E2E`, `SHALL_V64_REPAIR_E2E`, `SHALL_V64_COLD_GUI`, `SHALL_V64_UPDATES_E2E`,
  `SHALL_V65_CONNECTIONS_E2E`, `SHALL_V65_LIVE_UI_E2E`, `SHALL_V65_QUEUE_E2E`); none is a new skip.
  (Log: `/tmp/w96-shares-ui-local-runtime.log` in the worker session only — not committed.)

### Test coverage map (`apps/local-runtime/test/v64-shares-ui.test.js`, 10 tests)

1. **Static contract** — card mounted in `renderSettings` + bound, search entry en/ar, 15 existing
   section ids/attributes unchanged, existing settings/emergency/repair/queue/account surfaces kept,
   exactly 4 `/api/v1/shares` route references, no localStorage/console/timers, no public-link/invite
   route, `includeInactive=true`.
2. **Static escape/CSS** — dynamic values escaped, client validation branches, canonical action
   order, sequence guards; `.share-*` CSS is theme-token only (no hex / url / import), wraps and has
   a ≤620px rule, full-width grid span.
3. **VM Settings/search (en+ar)** — renders card + 15 canonical cards; sharing visible by default;
   English/Arabic title/keywords; `sharing` → `1 of 16`; unrelated query → original `1 of 15` and the
   card hidden; Arabic title + query; clearing restores all 15.
4. **VM type scoping + wiring** — action sets per type, invalid action pruning on type change,
   checkbox + input state listeners, full re-render preserves values, workspace/project prefill
   buttons load exact ids with exact query params, `handleViewClick` delegation reaches a share action.
5. **VM load/list** — no fetch on render; validation for empty id/unsupported type; exact GET query;
   active/expired/revoked rows + counts + actions/expiry; revoke offered for active/expired only;
   malformed body → error; 401/403/404/409/400/500/network → distinct honest errors, no rows.
6. **VM late response** — older GET response ignored after a newer load.
7. **VM create validation** — 10 bad drafts rejected pre-network with rendered messages; exact body
   key order + canonical deduped actions + ISO expiry; no `expiresAt` when blank.
8. **VM create flow** — exact POST body, 201 `{share}` required, success notice only then, form
   reset, GET reload with `includeInactive=true`, ISO expiry body; 409 with `details.shareId` shown;
   401/403/404/400/500/network honest with no success notice; malformed 201 is a failure.
9. **VM revoke flow** — unknown/already-revoked/open-not-confirmed/empty-reason refused with no POST;
   exact `/revoke` path + `{reason}` body; list reload; success notice + revoked row; 404 and
   malformed 200 are honest failures (no success notice).
10. **VM audit flow** — no audit fetch on load; requires a loaded share; exact `shareId`+`limit=50`
    query; entries render event/time/actor/actions/reason; script/img payloads escaped; switching
    share replaces entries (no stale); 403/404/500 honest, malformed `{entries}` not shown as empty;
    close clears selection; audit reads never POST.

## 5. Limits / integration notes (honest)

- **No HTTP routes in this base.** w95's `/api/v1/shares` backend is being implemented separately;
  this workstream verified every request against a mocked `fetch` boundary using the supplied
  contract only. There is no live-route/browser E2E, no screenshot/report artifact, and no real
  account/session/share was exercised. Once w95 is merged, one live smoke flow is still needed
  (load → create → list → audit → revoke) to claim E2E for A06.
- **Search integration is a deliberate additive mechanism** (see §1): the sharing card is the 16th
  searchable card but not a 16th canonical `data-settings-section`. If the Lead wants it as a
  canonical section, the pinned V6.5 RTL test assertions (15 ids / 15 occurrences / "of 15" text)
  must be updated in integration; not done here because that file is outside this workstream's scope.
- **Request shape assumptions** not fully pinned by the sent contract: audit entry field names were
  taken from the w94 `ResourceShareService.listAudit()` view (`id, at, event, shareId, accountId,
  actorAccountId, detail:{actions, expiresAt, reason}`); error `code` is read from `error.data.code`
  and `details.shareId` from `error.data.details.shareId` (or `error.data.shareId`). If w95 wraps
  errors differently the status badge/message still work; the code/existing-share hint may be absent.
- **Expiry is query-time** (w94): the UI displays revoked/expired state and relies on the server's
  `active`/timestamps; there is no background refresh. A row that expires while the page is open
  updates only on the next load/refresh. A share that is still `active:true` on the server but whose
  `expiresAt` has passed is shown `Expired` locally by date comparison.
- **Reason is required by the UI** for revoke (server allows `reason?`); the request sends only the
  trimmed `{reason}`. There is no in-place edit of actions/expiry (server has no edit API) — revoke
  and create again.
- **No email/name lookup, no public link, no invite, no re-share UI**: the only grantee input is an
  exact account ID; authorization/ownership remains wholly server-side.
- **Client-side action/type lists are a UX allow-list, not an authorization decision.** The server
  remains authoritative; if its enums change, update these constants (and the new tests).
- **Not merged, not pushed.** Commit SHA is reported in the Lead-completion message and is
  `git log -1` on `swarm/v64-shares-ui`.
