# V10 R02 — W683-F1 proactive scanner restored-boot failsafe

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — the
> `W683-F1` absent-`proactive_scan_settings`-row residual is closed at the runtime boot gate.
> **Local commit only; not pushed, not merged, not independently audited and NOT a claim that
> W581-F4 is closed.** No full `npm test`, no browser/Chromium validation, no Keychain/SecureStore,
> no credentials, live data, network, deploy or spend was used.

**Task:** `R02-W683-F1-PROACTIVE-FAILSAFE` · **Worker:** `w691-proactive-restore`
**Branch:** `swarm/proactive-restore-failsafe` · **Base:** `0513f919f1e58dea0c9bc4e582ad439618583466`
**Worktree:** `.worktrees/worker-691-proactive-restore` · **As of:** 2026-12-24 (Asia/Dubai)
**Follows:** audit w683 finding F1 of the w680 26-table restore-hardening slice
(`v10-r02-w581-f4-remaining.md`, `v10-r02-w581-f4-remain-independent-audit.md`).

## 1. Finding and fix

Migration `0044_proactive_scan_controls` creates `proactive_scan_settings` but never seeds the
single optional `id='default'` row. The w680 hardening rule disables a **present** row
(`enabled=0`), but when the table has zero rows the UPDATE changes nothing (it must: the hardening
engine enforces unchanged row counts and `restoreDrill` would treat an inserted row as
`data_row_unexpected`). The old `app.js` boot predicate was:

```js
const proactiveScheduleInitiallyEnabled = savedProactiveSchedule
  ? Boolean(savedProactiveSchedule.enabled)
  : Number(effectiveProactiveInterval) > 0;
```

With `proactiveScanIntervalMs` defaulting to `300000`, a restored target whose source never
stored a settings row evaluated this to **true** and `autoStartScheduler` started the proactive
scanner. Audit w683 recorded this as `W683-F1`.

**Fix (one line, `apps/local-runtime/src/app.js`):**

```js
const proactiveScheduleInitiallyEnabled = Boolean(savedProactiveSchedule?.enabled);
```

The proactive scanner now auto-arms at boot only from an explicit, present `enabled=1` row.
An absent row is disabled regardless of the interval default; the env/option interval is no
longer an enable signal. The `ProactiveScanScheduler` object is still constructed whenever the
effective interval is >0, so the existing owner route
`POST /api/v1/intelligence/scan/schedule` (UI Pause/Resume/Interval control) can explicitly
enable it: the route calls `configure({enabled:true,...})` and persists `enabled=1`.

### 1.1 What stays unchanged

- **Hardening rule**: still UPDATE-only (`enabled=0`, `updated_at` stamped, `interval_ms`
  preserved); it still inserts no row. 26-table policy, row-count/`changes` invariants, digests,
  receipts, report, runtime manifest and `restoreDrill` evidence contract are untouched.
- **Present saved settings**: a present `enabled=1` row still auto-arms at boot (saved settings
  win even when `proactiveScanIntervalMs=0`); a present `enabled=0` row stays off; restored
  present `enabled=1` is first hardened to `enabled=0`.
- **Owner enable path**: `POST /api/v1/intelligence/scan/schedule` persists the row and starts
  the timer; explicit owner opt-in remains possible after a restore.
- **No new marker mechanism**: no file, row, pragma or schema field was added; the boot
  predicate is self-contained and works for any target placement.

### 1.2 Deliberate behaviour change (explicit)

Un-restored **fresh/existing profiles with no `proactive_scan_settings` row** also start
disabled now: they have no explicit owner opt-in either. The env/option interval still defines
the scheduler's interval for a later explicit enable. Profiles that already have a saved row
keep its saved `enabled` value. This is the fail-closed reading of the existing explicit-owner
row; the old `interval>0` fallback was the only place absence meant enabled.

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | one-line boot predicate now `Boolean(savedProactiveSchedule?.enabled)` with inline W683-F1 comment; file remains exactly 14962 lines (existing line-budget pin kept) |
| `apps/local-runtime/src/isolatedRestoreService.js` | `proactive_scan_settings` rule description + `schemaNotes.proactiveScanSettings` updated: absent row is not inserted, boot stays disabled, explicit owner opt-in required (rule SQL unchanged) |
| `apps/local-runtime/test/v10-r02-w683-f1-proactive-restore-failsafe.test.js` | **NEW** 3 focused keychain-free tests using the real `createApp` boot path |
| `apps/local-runtime/test/v10-r02-w581-f4-remaining-hardening.test.js` | absent-row test now asserts the fail-closed predicate (previously pinned the old residual); test title/comments updated |
| `docs/implementation/workstreams/v10-r02-w581-f4-remaining.md` | W683-F1 follow-up wording in table, §2.0, scope, verification and limits |
| `docs/implementation/workstreams/v10-r02-w581-f4-remain-independent-audit.md` | post-audit note only (original findings unchanged) |
| this doc | **NEW** follow-up handoff |

**Not touched:** ledger rows, `CURRENT_CHECKPOINT.md`, `README`, R01, Help/UX source, pins,
migrations, dependencies, historical evidence JSON. No remote/fetch/push/PR/merge/gh; no
credentials/Keychain/real data/network/deploy.

## 3. Focused tests (new file)

`node --test test/v10-r02-w683-f1-proactive-restore-failsafe.test.js` → **3 tests · 3 pass**:

1. **Restored target with NO row boots fail-closed; owner enable works.** Build a temp migrated
   SQLite DB with no `proactive_scan_settings` row, encrypt a real archive, restore to a brand-new
   target, then boot the real `createApp` with `autoStartScheduler:true` and
   `proactiveScanIntervalMs:300000`. Assert report `present=true`/`changedCount=0`, target still
   rows=0, scheduler exists, `status().enabled=false`, `timer=null`, HTTP status `enabled:false`.
   Then `POST /api/v1/intelligence/scan/schedule {enabled:true, intervalMs:60000}` → 200,
   `body.enabled=true`, DB row `enabled=1, interval_ms=60000`, `status().enabled=true`.
2. **Fresh/rowless is fail-closed; saved enabled=1 still works.** A fresh migrated profile with no
   row boots with `enabled=false`/timer null at interval 300000. A separate fresh profile with a
   saved `enabled=1, interval_ms=45000` row boots enabled at 45000 with a timer even when
   `proactiveScanIntervalMs=0` (saved settings win over env fallback).
3. **Restored present enabled=1 is hardened and boots disabled.** Real backup → restore of a
   source with an enabled row: hardening changes exactly `default` (`changedCount=1`), target
   keeps 1 row with `enabled=0` and preserved interval, policy still 26 tables, boot
   `status().enabled=false`/timer null.

All runtimes stop the proactive timer/scheduler and close the DB; roots are temp dirs removed
after each test. No server is launched; only `app.request` is used on the in-process Hono app.

## 4. Verification performed (targeted, keychain-free)

| Command (cwd `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-r02-w683-f1-proactive-restore-failsafe.test.js` | **3 tests · 3 pass · 0 fail** |
| `node --test test/v10-r02-w581-f4-remaining-hardening.test.js` | **2 tests · 2 pass · 0 fail** |
| all non-browser `test/v10-r02-*.test.js` (excludes the 3 browser/account-RTL opt-in files) | **173 tests · 170 pass · 3 skipped (opt-in env-gated) · 0 fail** |
| `node --test test/v5-product-api.test.js test/v5-proactive-os-notify.test.js test/v5-proactive-webhook-api.test.js test/v66-schedules.test.js test/v7-schedule-executor.test.js test/v7-schedules-defect-fixes.test.js test/v7-schedules-executor-independent.test.js test/v7-schedules-ui.test.js ../../packages/shall-product/test/proactive.test.js` | **79 tests · 79 pass · 0 fail** |
| `node --test ../../packages/shall-product/test/restoreDrill.test.js` | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root, staged tree) | **passed: 2423 tracked text files, 0 findings** (current tree only) |
| `git diff --check` | clean |

## 5. Honest limits / remaining gaps

- **W581-F4 is NOT closed**; this is a local follow-up commit awaiting independent audit and Lead
  integration. Ledger/CP/R01/README/Help are deliberately unchanged. W581-F2/F3 boundaries and
  the 15 class-R tables untouched; `goal_approvals` immutable-history residual unchanged.
- The fix is a **behaviour change for fresh/rowless un-restored profiles** (explicit owner opt-in
  now required) as §1.2 states; not silently claimed as "no change".
- No marker/evidence field was added for the boot predicate; the proof is the focused fixture
  test with the real `createApp`. No full suite/browser/full-app packaging validation was run.
- A restored target's *present* settings row is still handled by the UPDATE-only hardening rule;
  absent row is now handled at boot, not in restore evidence.
