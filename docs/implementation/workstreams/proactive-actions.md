# Proactive actions — owner-authorized policy delivery (V5 gap increment)

> **Status:** BUILT + SCOPED-TESTED (service layer only, not API/UI wired) · **Scope:** `packages/shall-product/src/proactive.js` (+ test, this doc) · **As of:** 2026-12-21 (Asia/Dubai) · **Impact:** Medium
>
> Adds `ProactivePolicyRunner`: an explicit, bounded, audited way to turn selected active findings into in-app notification records or linked Action Required review items according to the stored `response_policy`. **No auto-remediation, no backlog work items, no queued prompts, no external delivery.**

## 1. Gap closed vs. remaining

| | In this increment | Remaining / explicitly out of scope |
| --- | --- | --- |
| Policy-driven delivery | Owner invokes `runOnce` with an explicit `authorizedPolicies` allowlist + bounded `limits`; eligible active findings are delivered automatically. | No HTTP route, no UI, no background/scheduled trigger yet (see §7). |
| Notification delivery | In-app `notifications` row (`type = proactive_finding`, `ref_id = projectId`) — visible through the existing project-scoped `GET /api/v1/notifications?projectId=…`. | No email, SMS, webhook, browser push or OS notification, no external channels. |
| Action conversion | `create_backlog` → open Action Required **review** item (kind `review`, `requested_by = proactive_policy`) linked through the existing `linkFindingAction`. | No backlog `work_items`, no prompt run, no code change, no auto-remediation. |
| Dedupe / idempotency | Deterministic audit id `pdel_<channel>_<findingId>` is the idempotency key, written in the same SQLite transaction as the notification/action. | No re-notify on recurrence after resolve/reopen (strictly one delivery per finding per channel for the finding's lifetime). |
| Audit | `audit_events` rows `proactive.policy_run` (run + counts + decisions) and `proactive.policy_delivery` (per delivery/failure: evidence, reason, ids, status). | No dedicated delivery table/index migration yet; queries filter `audit_events.action` (local-scale, see §8). |
| Limits | `maxDeliveries` (default 10, 0–100 per run), `minSeverity` (default `low`), `maxAgeDays` (optional 1–365 by `last_seen_at`), explicit project/finding selection, `dryRun`. | No per-finding re-delivery quota beyond channel dedupe, no persisted owner settings row, no rate limit across runs other than dedupe. |
| Auto-remediation boundary | `auto_remediate` / `remediate_and_verify` are **never executed**: findings with those policies are skipped with `auto_remediation_not_implemented`, and passing either policy in `authorizedPolicies` throws before any write. | Generic remediation/verification automation remains unimplemented. |

Existing scan, acknowledge, dismiss, snooze, resolve, reopen, response-policy and manual finding→action behavior are unchanged.

## 2. Policy matrix

| `response_policy` | Result when owner-authorized | Channel / dedupe key | Notes |
| --- | --- | --- | --- |
| `observe` | skipped `policy_observe` | — | never delivers |
| `notify` | in-app notification | `notification` / `pdel_notification_<findingId>` | title `Proactive finding: …`, severity critical→critical, high→warning, medium/low→info |
| `recommend` | in-app notification including `Recommended response: …` | `notification` / `pdel_notification_<findingId>` | shares the notification channel with `notify` (switching between them does not re-notify) |
| `create_backlog` | open Action Required review item linked to the finding | `action` / `pdel_action_<findingId>` | `kind=review`, `options=[investigate,acknowledge,dismiss]`, `requested_by=proactive_policy`; no work item, prompt or backlog entry |
| `auto_remediate` | skipped `auto_remediation_not_implemented` | — | cannot be passed in `authorizedPolicies` (throws `…automatic remediation is refused`) |
| `remediate_and_verify` | skipped `auto_remediation_not_implemented` | — | cannot be passed in `authorizedPolicies` |

`authorizedPolicies` is **mandatory** on every `runOnce` call. A stored `response_policy` alone never triggers delivery: only policies named by the owner for that run can deliver. `observe` and the two remediation policies are rejected as authorization entries.

## 3. Service API (`@shall/shall-product`, exported from `src/index.js` via existing `export * from './proactive.js'`)

```js
import { ProactivePolicyRunner } from '@shall/shall-product';
const runner = new ProactivePolicyRunner({ service: proactive, db, now: () => new Date() });

const run = runner.runOnce({
  trigger: 'manual',                 // <= 60 chars, default 'manual'
  actor: 'owner',                    // <= 120 chars
  projectId: 'p1',                   // optional explicit project; must exist
  findingIds: ['pf_…'],              // optional explicit selection (bypasses active-only prefilter; each is gated)
  authorizedPolicies: ['notify'],    // REQUIRED: subset of notify | recommend | create_backlog
  limits: { maxDeliveries: 10, minSeverity: 'low', maxAgeDays: null },
  dryRun: false,
});
runner.status();                              // { lastRun, recentRuns, recentDeliveries, totals }
runner.listDeliveries({ findingId, outcome }); // audit rows (delivered | failed)
export const DEFAULT_POLICY_LIMITS = { maxDeliveries: 10, minSeverity: 'low', maxAgeDays: null };
```

`runOnce` returns (and persists for non-dry-runs) a run record:

```
{ runId, trigger, projectId, actor, dryRun, authorizedPolicies, limits, startedAt, finishedAt,
  status: 'completed' | 'partial' | 'failed', error,
  counts: { examined, delivered, notifications, actions, skipped, failed, alreadyDelivered, previewed },
  decisions: [{ findingId, fingerprint, title, category, severity, policy, channel,
                outcome: 'delivered' | 'failed' | 'skipped' | 'preview', reasonCode, reason,
                notificationId, actionItemId, error }] }
```

Validation (throws, no writes): missing/unknown `authorizedPolicies` entries, non-integer or out-of-range limits, unknown limit keys, unknown `projectId`, non-boolean `dryRun`, malformed `findingIds`.

## 4. Gate order (per finding)

1. missing id → `not_found`
2. project mismatch (when `projectId` given) → `outside_project`
3. not active (`open`/`acknowledged`/`snoozed`) → `inactive_status`
4. snoozed with `snoozed_until > now` → `snoozed_until_due` (an expired snooze is eligible again)
5. `observe` → `policy_observe`
6. `auto_remediate` / `remediate_and_verify` → `auto_remediation_not_implemented`
7. not a deliverable policy → `unsupported_policy`
8. policy not in this run's `authorizedPolicies` → `policy_not_authorized`
9. severity below `minSeverity` → `below_min_severity`
10. `last_seen_at` older than `maxAgeDays` → `stale_last_seen`
11. finding has no project → `project_scope_required` (notifications/actions must be project-attributable)
12. delivery audit already exists → `already_delivered`
13. `create_backlog` and finding already linked to any action item → `already_linked_action`
14. run budget `maxDeliveries` already used → `run_limit_reached`

Candidates without `findingIds` are read from `proactive_findings` active statuses (optionally project-filtered), ordered severity (critical → low), `last_seen_at DESC`, `id ASC`, capped at 500 examined per run. Skipped decisions are persisted only inside the run record's `decisions` (no per-skip audit row, so repeated runs do not grow unbounded skip rows).

`dryRun: true` runs the same gates and budget accounting, returns `outcome: 'preview'` decisions, and writes **no** notification, action item or audit row (no `lastRun` update).

## 5. Audit model (existing `audit_events` table, no migration)

| Row | id | Payload / meaning |
| --- | --- | --- |
| run | `prun_<uuid12>` | the full run record above (`action = proactive.policy_run`, `ts = finishedAt`, `project_id`) — status `completed` (no failures), `partial` (some delivered + some failed), `failed` (all attempted deliveries failed or an unexpected execution error; `error` set) |
| delivered notification | `pdel_notification_<findingId>` | `action = proactive.policy_delivery`; fields: `runId, findingId, fingerprint, projectId, category, severity, title, policy, channel, outcome:'delivered', reasonCode:'policy_delivery', reason, evidence[], notificationId, actionItemId:null, actor, findingStatusBefore, findingStatusAfter, deliveredAt` |
| delivered action | `pdel_action_<findingId>` | same shape, `channel:'action'`, `actionItemId`, `notificationId:null`, `reason` states no remediation/backlog work item |
| failed attempt | `pfail_<uuid12>` | `outcome:'failed'`, `reasonCode:'delivery_failed'`, `error` (≤500 chars), `evidence[]`, `failedAt`; the delivery channel is **retryable** (the `pdel_*` key is only written on success) and the partial transaction is rolled back |
| failed unexpected run | same `prun_*` row | `status:'failed'`, `error`, decisions recorded so far |

Status notes:
- Delivery does **not** change the finding status (`findingStatusBefore === findingStatusAfter`, typically `open`); a created action item is `open`. Existing ack/dismiss/snooze/resolve/reopen/scan auto-resolve flows still work afterwards.
- `status()` reads the latest 20 runs/deliveries by default and aggregates lifetime delivery totals `{ delivered, notifications, actions, failed }` — failed audit rows are retained after a successful retry.
- `already_delivered` skips are counted in `counts.alreadyDelivered`; they are persisted only in the run's decisions.

## 6. Idempotency / concurrency

- The delivery key `pdel_<channel>_<findingId>` is checked before delivery and inserted inside the same `BEGIN IMMEDIATE … COMMIT` transaction that inserts the notification/action (and links the action). A duplicate run (same or a new runner instance) therefore cannot emit a second notification/action.
- On any error the transaction rolls back (no orphan notification or action item/link), a `pfail_*` audit row is written, the decision is `failed`, and the run is `partial`/`failed`. A later run retries only the failed channel; already-delivered channels stay deduped.
- Notification body includes the finding id, policy, summary, evidence summary (≤1200 chars), and the line `No automatic remediation was performed; review the finding to decide the response.` (`recommend` also includes the recommended response). Action detail mirrors the manual conversion plus `No automatic remediation, backlog work item, queued prompt or code change was performed.`

## 7. API / UI wiring still needed (out of this worker's scope: `app.js`, `v3-client.js`, shared docs)

1. `apps/local-runtime/src/app.js`: import `ProactivePolicyRunner` and construct it next to the scheduler: `const proactivePolicyRunner = new ProactivePolicyRunner({ service: proactive, db });` (the runner reads the same store; `db` may be omitted).
2. Routes (suggested):
   - `POST /api/v1/intelligence/policies/run` — body `{ projectId?, findingIds?, authorizedPolicies, limits?, dryRun?, actor?, trigger? }` → `200` run record; validation errors via `productError` (400), unknown project 404.
   - `GET /api/v1/intelligence/policies/status` → `runner.status()`.
   - `GET /api/v1/intelligence/policies/deliveries?findingId=&outcome=&limit=` → `{ deliveries }`.
   - Optional per-finding view: `runner.listDeliveries({ findingId })`.
3. UI (`v3-client.js` Proactive view): an owner-triggered "Policy delivery…" modal (project selected), with checkboxes for `notify`, `recommend`, `create_backlog` only (never an executable `auto_remediate` option), numeric `maxDeliveries` (0–100), `minSeverity` select, optional `maxAgeDays`, a `Dry run preview` button showing decisions/reason codes, and an audit list of `recentDeliveries` (evidence, reason, linked action/notification). The notification center already lists delivered notifications for the active project because `ref_id = projectId` matches the existing project-scope SQL; the raw type `proactive_finding` is shown in its footer.
4. Scheduled trigger (not built): only call the runner from `ProactiveScanScheduler.runOnce` (or a timer) after an explicit persisted owner enable/settings gate exists; do not auto-invoke from scans by default. Current scheduler behavior is untouched.
5. Optional follow-up migration: add an index on `audit_events(action, ts)` (and/or a dedicated `proactive_policy_deliveries` table) if policy audit volume grows; add re-arm/re-notify semantics for a resolved-then-reopened finding if the owner wants a new notification per occurrence.

## 8. Verification

Run from the worktree root:

```bash
node --test packages/shall-product/test/proactive.test.js
node --test packages/shall-product/test/*.test.js
node --test apps/local-runtime/test/v5-product-api.test.js apps/local-runtime/test/app.test.js
```

- `packages/shall-product/test/proactive.test.js`: **10/10 pass** — 4 existing tests unchanged + 6 new tests covering explicit authorization gating (`observe` / `policy_not_authorized` / `auto_remediation_not_implemented`), notification content/severity (`recommend` includes recommended response, no remediation claim), `notify`→`recommend` channel dedupe and separate `action` channel, create_backlog → linked Action Required review item only (no work items/prompts), rerun duplicate suppression across runner instances, `dryRun` no-write preview, `maxDeliveries` (including 0) / `minSeverity` / `maxAgeDays` limits, snooze-due/inactive/not-found gating, project-scope requirement, failed-attempt rollback `partial`/`failed` run status + `pfail` audit + retry, and audit payload evidence/reason/status fields.
- `packages/shall-product/test/*.test.js`: **85/85 pass**.
- `apps/local-runtime/test/v5-product-api.test.js` + `apps/local-runtime/test/app.test.js`: **20/20 pass** (existing Proactive HTTP behavior preserved).

**Limits of this evidence:** service-layer unit/integration tests only; no browser/UI evidence, no HTTP route exists for this capability yet, no external delivery channel, no scheduled invocation, and no evaluation of real OS notifications.
