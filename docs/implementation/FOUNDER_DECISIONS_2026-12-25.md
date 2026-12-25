# Founder Decision Register — STEER 2026-12-25 (Vanthor)

**Authority:** founder message "FOUNDER DECISIONS — D01–D07 / S01–S03 + VANTHOR DEVELOPMENT CONTINUITY", execution mode STEER, received 2026-12-25 (GST).
**Maintainer:** Lead. Status recorded as decisions arrive; no decision is marked complete until its evidence exists.
**Current references:** local integrated main `4bb6d9cb`; last L4-verified and deployed Dev code `1e87ea34`; Vanthor Dev 0.1.0 (301); Stable installed (not running) at main tree `73515bc7`; R01 gate `blocked / releaseReady:false`. These are development references, not a frozen release candidate.

## Status separation (mandatory)

| Workstream | Status | Evidence / limit |
|---|---|---|
| Development | GO | Authorized STEER work continues; new slices below. |
| Integration | GO | Local commits only; Lead integrates into main; no hosted CI. |
| Local CI | GO | Incremental testing; batched local L4 on integrated code; last green `1e87ea34` 6120/5950/0/170. |
| Local deployment | GO | Dev updated only from L4-verified commit; Stable non-running copy synced to main tree; backups retained. |
| Human review | PENDING (non-blocking for development) | Help RED reviewed:false; final human sign-off requires authorized humans. |
| Operational qualification | DEVELOPMENT OBSERVATION ONLY | Real observation starts now from running Dev; formal 14-day release-candidate qualification not started; 0 formal days. |
| Native platform qualification | PARTIAL / QUEUED | Available local macOS checks continue; Windows/mobile hardware/interactions require availability verification and genuine runs. |
| Commercial release | **NO-GO** | R01 blocked/releaseReady:false; no L5 claim; commercial signing/notarization deferred. |

## Decision register

| ID | Decision | State | Execution rule / evidence required |
|---|---|---|---|
| D-01 | W581-F2/F4: conditional engineering approval | IN PROGRESS — engineering closure only when verified | Close only if original defects resolved, regression tests pass, criteria met, evidence matches integrated implementation, no unresolved material security/data integrity issue, independent QA done. Never fabricate founder manual UX acceptance; track it separately. |
| D-02 | Help RED human sign-off deferred without blocking development | IN PROGRESS | Prepare all 18 critical articles: technical/editorial review, verify behavior, screenshots, Vanthor branding, translations, roles, links. Provide per-article approve/reject/comments/progress. Do not set reviewed:true without genuine authorized human review. Automated vs human review distinct. No commercial sign-off claim. |
| D-03 | Start continuous operational observation immediately | IN PROGRESS | Collect real running-app evidence now (uptime, usage, reliability, recovery, persistence, crashes, CPU/RSS/disk/worktrees, routing failures, connectivity, approvals, drills, integrity, security incidents). Development observation only. Formal 14-day qualification starts only on an identified stable candidate after requirements complete; record SHA/build/scope/start/device/environment. Never invent/simulate days; no freeze for 14 days. |
| D-04 | Native macOS, Windows, mobile/remote qualification: approved | IN PROGRESS (available work only) | Execute available native checks immediately; verify actual device/authorization availability. No purchases/cloud/subscriptions. No false native qualification from mocks. Prepare precise consolidated founder requests for unavailable devices/interactions; continue other work. |
| D-05 | Production signing/notarization: deferred | DEFERRED | Local-only ad-hoc signed distribution continues. No purchases, no production credentials requested now. Do not weaken Gatekeeper/system security; never represent ad-hoc as notarized. |
| D-06 | Safe worktree cleanup + permanent hygiene | IN PROGRESS | Founder conditional approval for individually verified safe worktrees only. Standard non-force removal; no branch deletion; preserve ambiguous. Verify ownership/process/task/dirty/untracked/unique commits/merge state/qualification/PR/locks. Controlled batches; before/after metrics; audit; permanent hygiene automation. |
| D-07 | Frozen SHA / commercial closure | **NOT APPROVED — NO-GO** | Maintain commercial release NO-GO until every release requirement is satisfied. Do not set R01 releaseReady:true; do not declare L5; historical main `4bb6d9cb` / code `1e87ea34` are not automatically the final RC. Development/integration/local validation/deployment continue. Prepare closure request only after all gates. |
| S-01 | Grid-created external_write per-run approval | **APPROVED — START IMMEDIATELY, P0** | Complete per-run approval enforced by authoritative execution layer across manual/grid/scheduled/queued/retry/resumed/agent/remote/swarm execution paths. Default-deny; exact-operation/parameter binding; no reuse; invalidation on material change; expiry; rejection/revocation; duplicate/idempotency/race protection; audit; no privilege/nested bypass; preserve permission-mode semantics. Positive/negative/concurrency/replay/recovery tests. |
| S-02 | Dedicated approval management experience | **APPROVED — P1** | Use existing architecture/backend, integrate existing approval inbox/operationDetail/context; no competing backend. Pending/approved/rejected/expired/revoked, details, requester/workspace/source/external system/risk/permission/scope/parameters/impact, approve/reject/reason/audit, search/filters/live status, keyboard/mobile/remote accessibility, Vanthor design system, redaction, authoritative backend enforcement (no client authz). |
| S-03 | Schedule retry backoff | **APPROVED — START IMMEDIATELY, P0** | Replace immediate uncontrolled retries: configurable exponential backoff, jitter, max attempts, max delay, retry budgets, transient vs permanent/rate-limit classification, Retry-After, circuit breakers where appropriate, dead-letter/terminal failure, manual recovery, cancellation, persistent retry state, restart-safe scheduling, idempotent execution, observability/audit. Never auto-retry auth failures, rejected/revoked approvals, permanent validation failures; operations needing approval remain suspended until correct approval. Prevent retry storms/resource exhaustion; preserve Kiorly priority. |

## Continuous duties

- **L4 skipped-test investigation:** classify all 170 skipped tests by ID/component/reason/environment/security/release relevance/owner/resolution; distinguish legitimate skips from incomplete/disabled coverage; prioritize security/auth/approval/integrity/recovery/remote/device trust/scheduling/migration/install/update. Do not suppress failures or claim complete coverage.
- **Vanthor rebranding:** continue approved identity only (Collective symbol, Custom Futuristic wordmark exact source geometry, Obsidian/Ivory/Graphite/Platinum tokens, tagline, icons, desktop/mobile/remote/CLI/docs, safe compatibility migration). No redesign. Founder must see identity in running app; after validation build/update actual app, shortcuts/Dock, preserve sessions, safely restart, verify revision, capture screenshots. Source changes alone insufficient.
- **Development continuity:** never block whole project for one release gate. Continue independent authorized work; escalate only genuine irreversible-loss/material-security/unavailable-permission/financial/human-acceptance/external-legal blockers.
- **Standing constraints:** ≤8 concurrent agents including Lead; resource-aware; Kiorly priority; preserve data/queues/conversations/state; local-first CI; no automatic GitHub Actions; no unauthorized L5/commercial release; avoid unnecessary docs churn, redundant full suites; incremental tests/batched validation; accurate evidence.

## Immediate execution allocation (Lead record; update on changes)

Seven workers (plus Lead = 8) on isolated worktrees from main `4bb6d9cb`: S-01 grid per-run approval (P0), S-02 approval UI (P1), skipped-test classification, D-06 worktree hygiene, D-03 operational observation, D-02 Help review prep, D-01/D-04/rebrand verification. S-03 retry backoff is queued to start as soon as S-01 releases shared schedule files. Lead owns register, integration, pins/R01 refresh, batched L4 and guarded local deployment.

## Change log

- 2026-12-25: initial STEER register created; statuses above; goal resumed revision 35 after founder removed whole-project block. No commercial release approval.
