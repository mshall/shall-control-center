# V7 D1 follow-up — read-only morning-report + notification-plan projection

**Status:** BUILT · FIXTURE_TESTED — owner-only GET route over synthetic temp
SQLite + loopback IdP; focused and pin tests pass. **No UI, sending, delivery,
scheduler, notification-state persistence, migration or v3-client change.**
**Branch:** `swarm/d1-missioncontrol-slice` · **Base:** `18387cd442c7bc4267b5bbd87a8e731f5b612656`
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0
**Timeline:** tree tree-5b69afa374319480 · leaf `d1-mission-control`

## What was not exposed before

The existing pure module `packages/shall-product/src/missionControl.js` already
builds Mission Control rows, a morning report and a notification plan
(dedupe / quiet hours / digest / lock-screen copy), and the existing
`GET /api/v1/v7/morning-report` route exposes the report. `buildNotificationPlan`
was not called by any runtime code, and there was no owner-readable projection
that derived candidates from persisted goal events. This slice exposes that
read-only preview without adding a send path or persisting state.

## Route contract

`GET /api/v1/v7/notification-plan`

The central auth gate in `app.js` still runs first: signed-out → `401
auth/not-signed-in`; signed-in non-owner → `403 authz/route-not-wired`; the
instance owner is admitted. No non-GET method is registered, so owner
POST/PUT/PATCH/DELETE reach Hono's `404`.

Allow-listed query parameters (anything else, a repeated key, or a bad value
gets a fixed `400` code and a fixed message; raw input is never echoed):

| Parameter | Rule | Default |
|---|---|---|
| `limit` | integer 1..50; caps every returned list | 20 |
| `timezone` | valid IANA time zone, max 64 chars | the orchestration timezone (UTC by default) |
| `since` / `until` | ISO-8601 date/time; a time must carry `Z` or `±HH:MM`; span ≤ 7 days | `until` = injected now; `since` = until − 24 h |
| `windowMs` | integer 0..604800000; cannot be combined with since/until | 24 h |
| `quietHours` | `HH:MM-HH:MM` (24-hour), enables quiet hours; normal urgency is deferred, digest still includes it | disabled |
| `dedupeWindowMs` | integer 0..86400000 | 10 min (pure default) |

Fixed `400` codes:
`missionControlNotificationPlan/invalid-limit`,
`.../invalid-timezone`, `.../invalid-window`,
`.../invalid-quiet-hours`, `.../invalid-dedupe-window`,
`.../unknown-query`, `.../duplicate-query`, `.../invalid-query`.

## Projection shape

Top level (`shall.missionControl.notificationPlanProjection.v1`): `schema`, `id`
(deterministic hash), `generatedAt`, `timezone`, `viewerId`, `window`,
`readOnly: true`, `actionsAvailable: false`, `morningReport`,
`notificationPlan`, `limits`, `limitations`, `redaction`.

* **morningReport** — `id`, counts, summary, cost, pending owner-decision
  counts, and each section (`finished`, `evidence`, `changed`, `failed`,
  `skipped`, `inFlight`) capped at `limit` with per-section `truncated` flags.
  Full decision detail is deliberately omitted (the existing morning-report
  route still exposes it).
* **notificationPlan** — the pure plan's `id`, `quietHours`, bounded
  `notifications`, `suppressed`, `deferred`, `digest` (its `items` capped),
  `proposedState` (preview only, `seen` capped) and per-list `truncated` flags;
  `counts` keeps the full totals separately.
* **limits** — `limit`, `maxLimit=50`, `maxCandidateEvents=200`,
  `maxWindowMs=604800000`, `sourceEventsInWindow`, `candidatesEvaluated`,
  `sourceEventsTruncated`, and an overall `truncated` flag.
* **redaction** — aggregated counts/kinds from the two pure builders.

## How candidates are derived (pure module)

`packages/shall-product/src/missionControlNotificationPlan.js` is pure: no
filesystem, network, timers, environment, child-process, randomness or database
access; it imports only `node:crypto` and `missionControl.js`. `options.now` is
**required** (the module never reads the wall clock).

1. `buildMorningReport(snapshot, …)` runs first with the injected viewer /
   `authorize` hook and the validated window; its `window` is authoritative.
2. Goal `events` inside that window are mapped to notification candidates using
   an explicit whitelist: `id`, `type` (normalized `kind`), `urgency: 'normal'`,
   `at`, `goalId`, optional `stepId`, `title` (≤500 chars) and `body` from
   `summary` (≤4000 chars). Extra input fields are never copied. Candidates are
   deadline-sorted newest-first and the newest 200 are kept; the source-event
   count and truncation flag are reported.
3. `buildNotificationPlan({...snapshot, notificationEvents: candidates}, …)` is
   called with an empty prior state so the preview is deterministic and never
   reads or mutates persisted notification state. Its default semantic dedupe
   key (`type:goalId:stepId`) applies; IDs remain deterministic hashes.
4. Both pure builders whitelist output fields and deep-redact secret, email,
   phone, identifier, financial and patient-shaped text. No raw event field,
   secret, SQLite error, stack or filesystem path is returned.

The projection does not send, deliver, queue for delivery, mutate quiet-hours
preferences, write notification state, or create any row/table. The only clock
is the injected `v7Now` value in the existing orchestration snapshot collector.

## Files

| File | Change |
|---|---|
| `packages/shall-product/src/missionControlNotificationPlan.js` | NEW pure bounded projection builder |
| `packages/shall-product/test/missionControlNotificationPlan.test.js` | NEW 8 pure tests |
| `apps/local-runtime/src/missionControlNotificationPlanRoutes.js` | NEW GET-only route + strict query parser |
| `apps/local-runtime/test/v7-mission-notification-plan.test.js` | NEW 2 runtime tests (owner/loopback IdP, strict query, bounds, no writes, redaction) |
| `apps/local-runtime/src/missionControlRoutes.js` | +6 lines: import + register call from the existing composition function |
| `apps/local-runtime/src/v7Orchestration.js` | +23 lines: `notificationPlan(query)` over the existing `collect()` snapshot + export |
| `docs/implementation/workstreams/v7-mission-control-notification-plan.md` | this handoff |

**`app.js` is untouched:** 16,374 lines, sha256
`d4d284c23e450403db620d08bbffb0770c0da92293724f6516d34c4d815eaadb`.
No pin or R01 file was edited.

## Verification (all local, no network service, synthetic temp SQLite)

```
node --test packages/shall-product/test/missionControl.test.js \
  packages/shall-product/test/missionControlNotificationPlan.test.js \
  packages/shall-product/test/notificationPolicy.test.js \
  apps/local-runtime/test/v7-orchestration-wiring.test.js \
  apps/local-runtime/test/v7-p002-mission-extraction.test.js \
  apps/local-runtime/test/v64-native-notifications.test.js \
  apps/local-runtime/test/v7-mission-notification-plan.test.js
→ 90 tests, 90 pass

node --test apps/local-runtime/test/v7-mission-ui.test.js \
  apps/local-runtime/test/v7-approvals.test.js \
  apps/local-runtime/test/v7-overnight-exercise.test.js
→ 9 pass, 1 opt-in skipped

node --test <7 app.js pin test files: workspace-tree, offline-outbox, project-graph,
  help-pwr v144/v145, release build observation, watchdog quota>
→ 80 tests, 80 pass, 0 pin failures

npm run secret-scan
→ passed: 2555 tracked text files, 0 findings

node scripts/local/security-scan.mjs --no-history
→ exit 0, blocking secret-scan PASSED; privacy advisory (pre-existing);
  dependency-installed-tree advisory exit 1 because this worktree only installed
  runtime+product workspaces offline (simple-icons 12 tarball absent from cache).
```

The new runtime test asserts: deterministic byte-equal response for the same
injected clock; `limit=1` caps every array with visible totals/flags; strict
query 400s for unknown/repeated/out-of-range parameters without echoing raw
values; redaction of email/password-shaped event text; owner 404 for
POST/PUT/PATCH/DELETE; and equal DB table counts, `total_changes()`,
`PRAGMA data_version` and main DB file SHA-256 before/after all requests.
The loopback IdP test asserts signed-out 401, non-owner 403 (even with a bad
query), owner 200, and owner non-GET 404.

## Remaining / deliberately not done

* No UI consumes `/api/v1/v7/notification-plan` yet (no v3-client edits allowed).
* No notification/email is sent and no delivery transport is wired; this is a
  dry-run preview only. `proposedState` is not persisted and no quiet-hours
  preference store exists.
* Candidate urgency is always `normal` (goal events persist no notification
  urgency); critical/high bypass semantics remain available to future callers
  of the pure builder, not invented here.
* No migration, audit write, scheduler, network call or full L4 run.
