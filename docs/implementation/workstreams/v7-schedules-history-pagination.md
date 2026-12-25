# V7 B1 — opt-in bounded schedule history pagination

**Status:** BUILT · LOCAL FIXTURE_TESTED — additive bounded read on
`GET /api/v1/schedules/:id/history?limit=&cursor=`.
**No dispatch, no approval, no tick, no prompt, no network, no DB migration, no `v3-client` change, no
new flag, no default behavior change and no pin/R01 edit.**
**Branch:** `swarm/b1-schedules-next` · **Base:** `4e54aa8eb75a074d53157fc84d192ebf11159bbb`
**Worktree:** `.worktrees/lead-local-first/.worktrees/worker-730-b1-next`
**Timeline:** tree `tree-5b69afa374319480` · leaf `b1-durable`

## 1. What was missing / chosen slice

`docs/implementation/V7_REQUIREMENTS_REGISTER.md` V7-B1-05 residual: **"no history pagination"**.
`ScheduleService.history()` and `GET /api/v1/schedules/:id/history` return the whole append-only
`schedule_events`, `schedule_occurrences` and `schedule_runs` ledgers for a schedule in one unbounded
JSON response. Every tick appends rows, so a long-lived schedule grows the response without limit.

Chosen smallest additive gap: **opt-in keyset (cursor) pagination of the existing history read**.

- No query string => the legacy response (`events`/`occurrences`/`runs` arrays) is **byte-identical**
  to before; existing UI/`v3-client` reads keep working unchanged.
- With `?limit=` / `?cursor=` the same three ledgers are returned as bounded per-ledger slices
  (`limit + 1` probe rows decide `hasMore`; SQL never returns more than `limit + 1` rows).
- It is a pure read: SELECT only, no clock side effect, no ledger write, no tick, no claim, no
  approval, no prompt materialization, no provider/model call, no socket.

This is not a second scheduler and not an approval/manual-run path. It does not duplicate `preview`
(stateless next-N math), `delivery` (queued-run/blocker projection) or the legacy history arrays.

## 2. Scope files

| File | Change |
|---|---|
| `packages/shall-product/src/schedules.js` | **modified (+167/-1 lines)** — new exported `SCHEDULE_HISTORY_*` limits, strict query parser, canonical opaque cursor encode/decode, `history()` opt-in paged branch + private `#historyPage()` |
| `apps/local-runtime/src/app.js` | **modified (2 same-line edits, +0 lines)** — the existing GET history route passes `new URL(c.req.url).searchParams`; one route-list comment line updated |
| `apps/local-runtime/test/v7-schedules-history-pagination.test.js` | **NEW (591 lines)** — 5 synthetic tests |
| `docs/implementation/workstreams/v7-schedules-history-pagination.md` | **NEW** — this handoff |

No migration, no `v3-client`/CSS change, no flag catalogue, no R01/pin file, no dependency change and
no new route (the existing route and its central w58 gate branch are reused).

## 3. HTTP contract

`GET /api/v1/schedules/:id/history` (existing route, existing auth)

- **Auth** — unchanged central-gate branch `scheduleMatch`: persisted schedule row decides the
  target (project when project-bound, else workspace), `authzRequire(..., action: 'read')` through
  the existing w58 `principalAuthz`. Signed-out ⇒ **401** `auth/not-signed-in`; cross-tenant /
  non-member / missing schedule ⇒ **404** (the gate resolves the schedule before query validation);
  same-workspace observer with read ⇒ **200**; observer write (POST) ⇒ **403**; owner
  POST/PATCH/PUT/DELETE ⇒ **404** (no route). `ScheduleService.#accessible` re-checks DB membership
  on the same row.
- **No query** (or an empty query) ⇒ legacy docs: `{ scheduleId, status, revision, events: [],
  occurrences: [], runs: [] }` exactly as today.
- **Query** — only `limit` and `cursor` are accepted, each at most once. `limit` matches
  `^[1-9][0-9]{0,3}$`, `1..200` (`SCHEDULE_HISTORY_MAX_LIMIT`), default `50`
  (`SCHEDULE_HISTORY_DEFAULT_LIMIT`). `cursor` must be the unpadded base64url token from a previous
  page's `nextCursor`, at most `SCHEDULE_HISTORY_CURSOR_MAX_LENGTH` (512) chars. Unknown/repeated
  keys, empty/invalid/oversized values, more than 4 pairs or a raw query longer than 512 chars =>
  **400** `schedules/invalid-input` with `details.field` (`limit` | `cursor` | `query`). Raw values
  are never echoed.

Response when a query is present (fixed clock => deterministic):

```json
{
  "readOnly": true,
  "scheduleId": "sched_…", "status": "active", "revision": 1,
  "generatedAt": "2026-01-01T20:00:00.000Z",
  "limit": 5,
  "events":      { "total": 13, "returned": 5, "hasMore": true,  "items": [ … ] },
  "occurrences": { "total": 14, "returned": 5, "hasMore": true,  "items": [ … ] },
  "runs":        { "total": 12, "returned": 5, "hasMore": true,  "items": [ … ] },
  "nextCursor": "eyJ2IjoxLCJl…"
}
```

- Each `items` slice is the **first `limit` rows after the cursor in the legacy history order**
  (same ORDER BY: `events.created_at, rowid`; `occurrences.nominal_at, rowid`;
  `runs.queued_at, rowid`). The keyset predicate is
  `sort > ? OR (sort = ? AND rowid > ?)` — no OFFSET, so equal sort keys are not skipped or repeated.
- `total` is the all-rows count for that ledger; `returned = items.length <= limit`;
  `hasMore` comes from the `limit + 1` probe. `limit` is the effective page bound.
- `nextCursor` is an opaque unpadded base64url JSON token
  `{ v:1, e:[sortValue,rowid]|null, o:…, r:… }` holding only the last position seen per ledger.
  It is `null` when no ledger has more. It contains no schedule id, no row content and is not a
  capability: a cursor used on another schedule only walks that schedule's own rows (the query is
  always `WHERE schedule_id = ?`).
- `readOnly: true` + `generatedAt` (from the injected clock) make the projection explicit; the
  legacy no-query shape is not changed.

### Cursor validation

Exact canonical shape only: base64url alphabet, `Buffer.from(token, 'base64url').toString('base64url')
=== token` (rejects non-canonical trailing bits), JSON object with exactly `e,o,r,v`, `v === 1`,
each state `null` or a 2-tuple `[non-empty string <= 64 chars with no control chars, positive safe
integer rowid]`. Anything else => 400 `schedules/invalid-input` `details.field: 'cursor'`; malformed
input is never reflected in the message.

## 4. Ordering / stability / non-mutation

- Page order is exactly the legacy `history()` order (verified by tests: the cursor walk deep-equals
  the legacy arrays item-for-item, id-for-id).
- Rows appended between pages (including a row inserted with the same `created_at` as the cursor's
  last row) are reached by the rowid tie-break and never duplicate earlier rows.
- Read-only: `#historyPage` issues only `SELECT COUNT(*)` + `SELECT … LIMIT ?` statements; there is
  no `INSERT`/`UPDATE`/`DELETE`, `.run(`, transaction, tick, begin/finish, clock mutation,
  `Date.now`, `Math.random`, fetch or timer. Tests snapshot `schedules`, `schedule_occurrences`,
  `schedule_runs`, `schedule_events`, `audit_events`, `prompt_runs` before/after service-level and
  HTTP-level reads (valid and rejected) and assert the snapshot is byte-identical; no prompt is
  created and no run is claimed.
- The only bounded work a request can do is: ≤3 `COUNT(*)` + ≤3 keyset `SELECT … LIMIT limit+1`
  (limit ≤200), with a ≤512-char query.

## 5. Tests and evidence

New **`apps/local-runtime/test/v7-schedules-history-pagination.test.js`** — 5 tests, all synthetic
(temp SQLite, deterministic clock, no network/provider/live data):

1. **Bounded page slices** — 12 hourly ticks seed events/occurrences/runs; `?limit=5` gives
   `readOnly`, `generatedAt`, `limit`, per-ledger `total/returned/hasMore/items` equal to the legacy
   arrays' first 5; the 3-page cursor walk reconstructs all three legacy ledgers exactly
   (no duplicate/skip); `nextCursor === null` at the end; repeated read is identical; DB snapshot is
   unchanged; cursor-only default limit 50; `limit=1` and `limit=200` accepted; empty query is the
   legacy read; non-member and missing id are 404 and write nothing.
2. **Strict validation** — `limit` 0/201/abc/1.5/-1/empty/leading-zero/repeated/plus-sign => 400
   `limit`; unknown/repeated/overlong/object query => 400 `query`; empty, non-base64url, non-JSON and
   9 structurally wrong cursor payloads (wrong version, extra key, wrong tuple type, non-integer or
   0 rowid, non-string sort value) => 400 `cursor`, and the raw token is never echoed.
3. **Keyset stability** — an event inserted with the `created_at` equal to the page's last row is
   reached by the rowid tie-break; a tick appended after the cursor is included; no event/run is
   repeated; the walked events/runs equal the post-append legacy arrays; a cursor from schedule A
   used on schedule B only returns B's rows (position, not capability).
4. **HTTP API** (loopback test IdP env) — signed-out 401; owner legacy GET still returns arrays;
   `?limit=2` returns the paged shape whose slices equal the legacy arrays and a cursor walk
   reconstructs them; repeated reads identical and DB snapshot unchanged; owner non-GET 404;
   invalid query strings / bad cursor 400 `schedules/invalid-input`; limit 1 and 200 accepted;
   missing id 404 in both modes (gate resolves before query validation); observer paged GET 200 and
   observer POST 403; cross-tenant 404; schedule `revision/state/deleted_at` unchanged.
5. **Static wiring** — the history route is registered exactly once, passes the raw searchParams
   (no body, no individual `c.req.query(` flags); the `#historyPage` method slice has no SQL
   mutation token / `.run(` / fetch / `Date.now` / `Math.random`, uses `LIMIT ?`, `limit + 1` and
   `rowid > ?`, and has no OFFSET; the parser accepts only `limit` and `cursor`.

Verification (local, synthetic only):

- new test file: **5/5 pass**
- `v66-schedules.test.js`: **12/12 pass**
- `v7-schedule-executor.test.js`: **16/16 pass**
- `v7-schedules-defect-fixes.test.js`: **7/7 pass**
- `v7-schedules-delivery-projection.test.js`: **6/6 pass**
- `v7-schedules-executor-independent.test.js`: **22/22 pass**
- `v7-schedules-ui.test.js`: **7/7 pass**
- combined schedule focused run (6 files, excludes UI file): **68/68 pass**
- `node --check` on both changed source files: clean; `git diff --check`: clean.

## 6. app.js pin stats (for w678 refresh)

- before: `16374` lines · `1010622` bytes · sha256
  `af7a80b79c30f8679dc3d506b2a88db2e581e6ac4fc5329dc7bd4b77f7b7530a`
- after: `16374` lines (+0) · `1010714` bytes (+92) · sha256
  `adb170e1bc2ed30ecac455427fe834788445d5dc0b854294f6aca937cbf120e4`

Expected pin failures until a w678-style refresh (no pin/budget/R01 file was edited here):

- app.js sha pin: `v10-help-pwr-v145-independent.test.js` (2 tests),
  `v10-r05-additional-fault-evidence.test.js` (1), `v10-r05-watchdog-quota-validation.test.js` (1),
  `v7-help-pwr-v144.test.js` (2), `v7-p010-release-runtime-build-observation-validation.test.js` (1),
  `v7-p108-project-graph-route-wired-validation.test.js` (2).
- R01 real-source manifest: `v10-r01-real-source-manifest.test.js` (1 test — tracked-tree manifest
  re-hash no longer matches until the manifest is regenerated for the new app.js digest).

Line count is unchanged (16374), so line-budget assertions still hold; only the byte/sha-derived
pins and the manifest re-hash fail.

## 7. Residual B1 gaps (unchanged by this slice)

- Executor remains default OFF with no UI toggle.
- No approval workflow/route for `external_write`/`requires_approval` runs — they stay queued.
- No manual "run now" admission endpoint, no per-schedule mode/tool payload.
- Retries remain immediate (no backoff); single-process only.
- No `v3-client` rendering of the paged response (API-only; legacy history UI untouched).
- `GET .../history` without a query is still the legacy unbounded read (kept for compatibility); a
  client must opt in to the bounded form with `?limit=`.

## 8. Next safe operations

1. w678: refresh the app.js byte/sha pins for `1010714` bytes / sha `adb170e1…` and regenerate the
   R01 real-source manifest; no pin was changed here.
2. Lead: review the diff, rerun focused + full local suites on the integration branch.
3. Optional follow-up (separate owner/threat model): approval flow, manual run admission, UI toggle
   — none are added by this slice.
