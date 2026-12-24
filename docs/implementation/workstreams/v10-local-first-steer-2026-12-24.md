# SHALL LOCAL-FIRST STEER — effective 2026-12-24 (owner: Mohamed)

> **Binding precedence:** this steer supersedes the earlier 6-hour mega-train / four-daily-uploads instruction. It applies to the active goal, every worker and every replacement worker, and is persisted here for context-compressed handoffs. **No hosted workload, routine Actions, timed upload, auto-push, capacity polling, train lease or scheduled dispatch until Mohamed confirms development is closed and explicitly requests final qualification.**

## 1. P0 scope and precedence

- Only `mshall/vanthor` (formerly `mshall/shall-control-center`). **Kiorly has absolute priority on local and hosted resources; no Kiorly access, code, settings, accounts or patient data.**
- Preserve FR-01, existing safety stops and zero spend. No new credentials, live account/device actions, system/network changes, deployment, publication, releases or tags.
- Keychain STOP remains: **no full macOS suite, secure-store prompts, or indirect access by workers**; only verified Keychain-free targeted native tests until cleared; synthetic disposable profiles only.
- Propagate this steer into every worker prompt and handoff; preserve local history and unfinished work.

## 2. P0 stop of routine uploads (what stopped / what happened)

- **Stopped:** the 6-hour train / four-daily-uploads cadence; waiting for the 06:36:45Z upload window (background sleep job killed); no routine Actions trigger, no timed upload, no auto-push, no capacity polling, no train lease acquisition, no scheduled dispatch.
- **No in-flight upload/train at the time of the steer:** remote `main` **`746928e143607aef4ffc38334b93ff5920a5c324`**, **no open PRs**, **no pending checks**. The next local mega branch (`train/mega-next-2026-12-24` at `c66cf6ba…`, cadence default 6h `b680abe8`, CP-346 docs, w656 W653-O1 guard, R01 `748bd9b7…`) is **local-only and preserved, NOT pushed**; its 6h cadence policy is suspended by this steer. Local history/snapshots are not deleted.
- **What already happened before the steer (observed):**
  - Mega PR **#10** merged `746928e1` on 2026-12-24T01:51:48Z; PR run `51478926385` all green; main run `51486217121` success at 02:27:12Z.
  - Reviewed other PRs: #1–#3 Actions v7 integrated/closed superseded; #5 (hono 5.0.3) and #9 (@hono/node-server 2.1.13) MERGED via #10; #7 closed without merge (private Kiorly link policy); #8 already CLOSED unmerged.
  - **Automatic scheduled run observed after the merge and before this steer:** `ci-hygiene` run **`51494314583`**, event `schedule`, head `746928e1`, created **2026-12-24T02:45:41Z**, completed success. This is evidence that the hourly schedule was still active; **do not claim zero automatic runs from intent.** No further GitHub writes/cancellations were performed after the steer.
- No release/deployment run is in flight; preserve releases and unrelated runs. Any unavoidable transition run must be reported, never hidden.

## 3. P0 safe migration (read-only GitHub state at 2026-12-24T03:13:46Z)

- Default branch `main` = `746928e1` (local and remote match); open PRs = none.
- Branch protection on `main`: **not protected (HTTP 404)**; rulesets returned **`[]`**; required status checks = none. Merge queue: **unverified** (no visible configuration found via branch/ruleset reads); merge queue must not be assumed absent or required.
- Workflow triggers on `main` before transition: `ci.yml` = `push branches:[main]`, `pull_request`, `workflow_dispatch`; `ci-hygiene.yml` = hourly `schedule '23 * * * *'` + dispatch; `security.yml` = weekly `schedule '17 3 * * 1'` + dispatch; `release.yml` = `push tags:['v*']` + dispatch. No `workflow_call` callers or `workflow_run` indirect callers found in workflows.
- **Local reversible patches prepared by w657 (not applied remotely):** ci.yml manual `workflow_dispatch` only; ci-hygiene remove hourly schedule; security remove weekly schedule (manual capability retained); release remove tag push trigger, manual frozen-release only with explicit guard; preserve dormant jobs/tooling and reusable checks; offline trigger-matrix validator. Remote application/diff status remains **LOCAL PATCH ONLY** until an authorized transition; no test push and no fake status/bypass/skip-ci/force-push.
- **Decision needed from Mohamed for remote transition:** explicit approval to apply the manual-only workflow patch to the frozen default-branch SHA (and, if desired, a transition run expectation). There are no required-check conflicts (no required checks/rulesets); merge-queue state is unverified. Until then, remain local and continue independent work.

## 4. P0 new order (reproducible local pipeline)

- **L0** fast syntax/format/lint/types/secrets; **L1** affected unit tests per edit; **L2** per-worker module/contract integration in isolated worktrees; **L3** combined batch affected regression/build/migrations/security/browser E2E against integrated SHA; **L4** stable milestone clean disposable checkout, pinned Node 24/toolchain+lockfile install, full regression, packaging smoke, Playwright on isolated Linux VM/container only if engine availability and permissions allow; **L5** only after explicit closure approval on a frozen SHA (clean GitHub verification, full native evidence, packaging/signing readiness, install/upgrade/rollback; no publishing). Never count skipped/simulated coverage as verified.
- Local security before any future integration/push must include dependency, secret and history checks (shared scripts; no network by default; missing prerequisites recorded). During development `security.yml` manual capability only; weekly execution replaced by equivalent local scanning.
- Resource guardrails: 64GB Mac; adjustable budget ~20–30% total CPU, 8–12GB RAM, 2–4 test workers, one heavy suite, at most one container; measure/throttle on memory pressure, heat, battery, disk, Kiorly demand. The local L4 wall clock is adjustable without touching CI: `node scripts/local/pipeline.mjs L4 --plan --budget-seconds <60..7200>` (or env `L4_BUDGET_SECONDS`), default 900, passed into the container as `-e CI_TEST_BUDGET_SECONDS=<n>`; official CI/PR stays at 900. See `v10-local-first-l4-budget.md`. Intel 2019 only separate qualification; no 20 heavy builds. Record commands, versions, durations, exit codes, failures/flakes/skips/prereqs with synthetic/redacted artifacts; native-only needs real OS.
- GitHub remains for history/review within existing permission only once normal updates are safe. Dormant train/admission/capacity tooling is preserved but **not initiated** during local-first mode.

## 5. Rebaseline and recovery leads (historical figures, not qualification claims)

- CP-345 and ledger snapshots are historical leads; re-read actual branch/main/worktrees/installed build before any Done claim. Prior 66/70 with four partial findings **W378-G1/G2 High, W378-G4 Medium, SW-357-F2 Medium** must be rechecked; reopen any unsupported Done. QA read-only wiring progressed to **5/5 pure cores** via #10, but no producer route/UI/CLI for persisted bundles, digests unkeyed, ownerReadinessReport NO-GO → overall pass unreachable; no QA acceptance/GO.
- R02 **W581-F3** content-aware restore scanner + independent audits are merged; **W581-F2 (metadata integrity/unkeyed seals) remains OPEN; W581-F4 (other stateful/session-like rows copied) remains OPEN overall — its preview_sessions slice was fixed by w659 (20 tables) and independently audited PASS_WITH_FINDINGS by w661; the legacy/missing-account path stays blocked exactly 2 account_manifest_missing.** Required recovery proof still: authenticated restore, metadata integrity, legacy/missing account rejection, wrong key, tamper, revocation, cross-user/workspace denial, interrupted migration/rollback; validate current tables/jobs vs prior 19/12, outbox consistency, clean restore with measured RTO/RPO. R05 recheck **9/9 and 31/31** negative cases with disposable-profile operational drills (crash/offline/disk full/timeout/quota/duplicate delivery/stalled workers/partial backup/Stop/Steer/Cancel/restart; idempotency/fencing/bounded retries/auditable recovery; no real pushes).
- Help remains RED (H08 1039/997/42/95.96%, 18 critical pending/0 human review); PWR read-only synthetic only; no production signing/keys/artifact; no full macOS suite (last CP-339 full baseline `6e40b048`); 0 real qualification days; **no GO**.
- Baseline runner metrics (pre-rollout, Shall): 582 runs / 605 jobs / 333 failures / 52 cancelled / 1 active; wallRunnerMinutes 4289.233; jobConcurrency 20; runConcurrency 48; queue p50 7s / p95 957.6s. After-48h is NOT MEASURED and blocked by local-first stop of hosted workload; separate wall time from billable usage and measured from estimated.

## 6. First executable slice (local-only)

1. w657: manual-only reversible workflow patch + offline trigger matrix validator/tests (owned files `.github/workflows/*`, `scripts/ci/verify-workflow-triggers.mjs`, new workflow doc/tests).
2. w658: L0–L4 local pipeline driver + local security scan wrapper (dependency/secret/history, missing-prerequisite semantics) + tests/docs.
3. Lead: this steer persistence, CP-347 local-first rebaseline, integrate valid slices in isolated worktree, run Keychain-free targeted/L0 checks, preserve old branches; no push/PR/remote application.
4. Next: inspect worker diffs, integrate, run `verify-workflow-triggers` offline and local pipeline dry-run; report exact changed vs applied remotely (nothing remote yet), rollback plan, and decision needed for authorized remote workflow transition.

**This document is a local patch only; no remote workflow or GitHub state has been changed by the local-first transition.**
