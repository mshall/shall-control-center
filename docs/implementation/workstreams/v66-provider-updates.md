# V6.6 / V7 B2.2 — Provider update manager core

**Status:** BUILT · FIXTURE_TESTED — pure deterministic update manager module + fake-clock unit tests; **no `app.js`, `index.js`, migration, scheduler, provider adapter, download, installer or UI change** (Lead follow-up wiring is required).
**Branch:** `swarm/v7-provider-update` · **Base:** `4e3ebe8` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · task `b2-provider-routing` (V7 B2.2)

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/providerUpdates.js` | NEW — installed inventory, pending offer metadata, eligibility gates, deterministic plan, staged update state machine, rollback, prune and safe resume |
| `packages/shall-product/test/providerUpdates.test.js` | NEW — 28 `node:test` tests covering current/update/ahead, offer metadata, disk/license/checksum/digest/busy/authorization gates, staged apply, smoke gate, checksum mismatch, crash/interruption/resume, rollback, prune, clock/id injection and purity |
| `docs/implementation/workstreams/v66-provider-updates.md` | This handoff |

> **Note:** `packages/shall-product/src/index.js` was not modified (read-only scope for this slice). Until the Lead adds the re-export, import the module directly:
> `import { planProviderUpdate } from '@shall/shall-product/src/providerUpdates.js'`.
> It composes with the existing provider inventory fields (`provider`, `component`, `version`, `digest` from `providerRouting.js`) but does not import, alter or wire that module or `shall-providers`.

---

## 2. What is implemented (V7 B2.2)

### 2.1 Installed inventory — provider/component versions and digests

- `buildUpdateInventory(entries)` normalizes and deep-freezes `{ schema: 'shall.providerUpdates.inventory.v1', entries }`; entries are sorted by id for deterministic output.
- Each installed component is `{ id, provider, component, version, digest }`.
  - `provider` and `component` are required; `id` defaults to `${provider}/${component}`.
  - `version` must be a semantic version (`1.2.3`, `1.2.3-rc.1`); `compareVersions` implements semver precedence and rejects invalid versions.
  - `digest` must be `sha256:<64 hex>` (a bare 64-hex digest is canonicalized to the prefixed lowercase form). Missing/malformed digests throw `provider_updates/invalid_inventory`; duplicate ids throw.
- `checkProviderUpdates` compares the installed version with the highest offered `toVersion` for the matching `componentId`:
  - `current` — latest `toVersion` equals installed version;
  - `update_available` — latest is newer; the pending offer is in `entries[].update` and `updates[]`;
  - `ahead` — installed is newer than the latest offer;
  - `no_offer` — no offer targets that component.
  - Offers for unknown components are listed in `unmatchedOffers`; counts include component totals, total download bytes and total disk required bytes.

### 2.2 Pending update offer metadata

`buildPendingUpdateOffer({ installed, release, id?, diskFreeBytes? })` derives baseline `fromVersion`/`fromDigest` from the installed record and accepts target metadata from a release feed. `normalizeUpdateOffer` / `describeUpdateOffer` validate and expose:

| Field | Meaning |
|---|---|
| `id`, `componentId`, `provider`, `component` | stable offer/component identity; `id` defaults to `${componentId}@${toVersion}` and is injectable |
| `fromVersion`, `toVersion`, `fromDigest`, `toDigest` | explicit baseline and target; no inferred compatibility or baseline |
| `releaseNotes` | string or `null` (never invented) |
| `downloadBytes` | non-negative integer or `null` |
| `diskRequiredBytes` | peak additional staging space required, non-negative integer or `null` |
| `diskFreeBytes` | optional observed free space; `diskImpact` adds `{ downloadBytes, requiredBytes, freeBytes, sufficient, shortfallBytes, projectedFreeBytes }` |
| `license` | `{ name, version, acceptanceRequired }`; top-level `licenseAcceptanceRequired` mirrors the flag; missing flag stays `null` (fail closed at eligibility) |
| `compatibility` | `{ compatible: true|false|null, notes, checkedAt }`; `compatibility` may be supplied as a boolean or object; missing is unknown, never assumed true |
| `checksum` | canonical `sha256:<64 lowercase hex>` or `null`; `checksumSha256` carries the hex; `checksumStatus` is `valid|missing|invalid` |
| `rollbackOption` | `{ available: true, targetVersion: fromVersion, targetDigest: fromDigest, retention: 'until_success' }` |

`checksum` is local artifact verification metadata; this module does **not** download or hash bytes. The caller supplies `actualChecksum` after computing SHA-256 of the downloaded artifact.

### 2.3 Eligibility gates — explicit, fail-closed and non-throwing

`checkUpdateEligibility({ offer, inventory, authorization, activity, diskFreeBytes, licenseAccepted, now })` returns a frozen `{ eligible, blockers, checks, offer }`. Absent gate metadata produces structured blockers; malformed types still throw a `ProviderUpdatesError`.

| Gate | Passes only when | Blocker code |
|---|---|---|
| installed baseline | component exists; installed version and digest equal offer `fromVersion`/`fromDigest` | `not_installed`, `version_mismatch`, `digest_mismatch`, `baseline_digest_missing` |
| newer target | target digest present and `toVersion > fromVersion` | `target_digest_missing`, `not_newer` |
| authorization | `authorization === true` or `{ authorized: true, actor?, authorizedAt? }` | `unauthorized` |
| compatibility | explicit `compatibility.compatible === true` | `incompatible`, `compatibility_unknown` |
| idle | `activity` has both `activeRuns: 0` and `activeModels: []` | `activity_unknown`, `active_runs`, `active_models` |
| checksum | canonical `sha256:<64 hex>` valid checksum | `checksum_missing`, `checksum_invalid` |
| license | explicit `acceptanceRequired` flag; when true `licenseAccepted === true` | `license_metadata_missing`, `license_not_accepted` |
| download | `downloadBytes` is a non-negative integer | `download_size_missing` |
| disk | `diskRequiredBytes` and observed `diskFreeBytes` present with `free >= required` | `disk_requirement_missing`, `disk_free_unknown`, `disk_insufficient` |

Blockers are sorted by the frozen `ELIGIBILITY_BLOCKER_CODES` priority order, deduplicated by code, and carry `{ code, message, details }`. Missing authorization, license text/flag, disk observation, download size or checksum never defaults to allowed. `activity` is strict: both fields are required; unknown idle state is a blocker.

### 2.4 Plan — five ordered stages, no execution

`planProviderUpdate(...)` first runs the full eligibility gate. Ineligible offers return `{ eligible: false, blockers, plan: null }`; eligible offers return a frozen plan with:

1. `stage` — stage the new version alongside the retained previous version (active pointer unchanged);
2. `verify_checksum` — verify the downloaded artifact SHA-256 checksum;
3. `smoke_test` — smoke tests run against the staged version before switching;
4. `switch_active` — the only ordinary stage with `mutatesActive: true` (authorized + idle required);
5. `commit` — mark success after the smoke gate passed.

The plan carries `from`/`to` versions+digests, checksum, download bytes, release notes, disk projection, license snapshot, compatibility, rollback option, `offer` metadata, `invariants`, and `createdAt` from the injected clock. `planId` is injectable (`planId` option); otherwise it is a deterministic SHA-256 content hash `pu_<24 hex>` of offer/component/from/to/checksum. No randomness.

### 2.5 Safe apply state machine

`beginProviderUpdate({ plan, inventory, authorization, activity, diskFreeBytes, licenseAccepted, now })` re-runs the full eligibility gate against the **current** inventory and guards, then creates the frozen state:

- `phase: 'staged'`, `revision: 1`;
- `active` still points at the previous version; `previous` retains the same previous version;
- `candidate` is the staged target (`version`, `digest`, `checksum`, `status`);
- `checksum` (`expected`, `actual`, `verified`), `smoke`, `rollback`, `history`, `from`/`to`, `createdAt`/`updatedAt`.

It throws `provider_updates/not_eligible` (with `details.blockers`) for busy/unauthorized/incompatible/missing-license/insufficient-disk/baseline-changed applies. It accepts either the plan result wrapper or `plan`.

Transition API (all pure; each returns a new deep-frozen state; input state/plan/offer never mutated):

| Function | Required phase | Effect | Active pointer |
|---|---|---|---|
| `verifyUpdateChecksum({ state, actualChecksum, now })` | `staged` | matches expected SHA-256 → `checksum_verified`; mismatch → `rolled_back` (`checksum_mismatch`) | unchanged; mismatch rejects candidate |
| `startUpdateSmokeTest({ state, now })` | `checksum_verified` | `smoke_testing` | unchanged |
| `recordUpdateSmokeResult({ state, outcome, detail?, now })` | `smoke_testing` | `passed` → `smoke_passed`; `failed`/`crashed` → `rolled_back` (`smoke_failed`/`smoke_crashed`) | unchanged; failed/crashed smoke never switches |
| `switchProviderUpdate({ state, authorization, activity, now })` | `smoke_passed` | revalidates **fresh authorization + idle**; `switched` | moves to target; `previous` retained |
| `commitProviderUpdate({ state, now })` | `switched` | `succeeded`; previous still retained and rollback-able | target |
| `rollbackProviderUpdate({ state, activity, now, reason? })` | `switched` or `succeeded` | requires **idle**; restores `previous`; `rolled_back` | restored to previous; rollback unavailable afterwards |
| `prunePreviousVersion({ state, now })` | `succeeded` only | clears retained previous and marks rollback unavailable; idempotent | target |
| `resumeProviderUpdate({ state, activity?, now })` | any interrupted phase | see 2.6 | unchanged or restored to previous |

Guard and immutability invariants:

- `begin` cannot start while a run/model is active; `switch` re-checks authorization and idle immediately before changing the active pointer; `rollback` and the switched-resume path require idle too. A busy refresh is refused without changing state.
- Smoke tests cannot start before checksum verification; switching cannot happen before a passing smoke result; commit cannot happen before switch. Invalid transitions throw `provider_updates/invalid_transition`.
- `previous` stays present from staging through success. Prune is refused before `succeeded`; rollback remains available after commit until prune.
- `rolled_back` and `succeeded` are terminal for resume; repeated rollback/prune/resume is a safe no-op (deep-equal frozen copy). A failed checksum/smoke attempt cannot later switch.
- `history` records revision, timestamp, event, phase, activeVersion and `mutatesActive` (true only for switch/restore paths); `updatedAt` uses the injected `now`.

### 2.6 Crash / interruption / resume semantics

State is plain JSON-serializable data; tests persist via `JSON.parse(JSON.stringify(state))` before resuming. `resumeProviderUpdate({ state, activity, now })`:

| Persisted phase at restart | Resume outcome | Active after |
|---|---|---|
| `staged`, `checksum_verified`, `smoke_passed` | discard candidate; `rolled_back`; reason `interrupted_before_switch` | previous (unchanged) |
| `smoke_testing` | treat smoke as crashed; `rolled_back`; `smoke.status/outcome = 'crashed'`; reason `smoke_crashed` | previous (unchanged) |
| `switched` (not committed) | requires idle `activity`; restore previous; `rolled_back`; reason `interrupted_after_switch`; busy/unknown throws `provider_updates/not_idle` | restored previous |
| `succeeded`, `rolled_back` | frozen no-op | unchanged |

### 2.7 Clock and id injection / purity

- Every check and transition requires `now` (ISO-8601 string, `Date` or epoch ms). Missing → `provider_updates/missing_clock`; invalid → `provider_updates/invalid_clock`. There is no `Date.now()`, timer, randomness, network, filesystem, database or child-process access; the only import is `node:crypto` `createHash` for deterministic plan ids.
- Plan ids are injectable; offer ids are injectable and otherwise derived; state timestamps come from the supplied clock only.
- Inputs are never mutated; outputs are deep-frozen. Tests check byte-identical JSON for repeated calls and unchanged inputs.

---

## 3. Public API (`packages/shall-product/src/providerUpdates.js`)

```js
import {
  // schemas / constants
  PROVIDER_UPDATES_INVENTORY_SCHEMA, PROVIDER_UPDATES_CHECK_SCHEMA,
  PROVIDER_UPDATES_ELIGIBILITY_SCHEMA, PROVIDER_UPDATES_PLAN_SCHEMA,
  PROVIDER_UPDATES_PLAN_RESULT_SCHEMA, PROVIDER_UPDATES_STATE_SCHEMA,
  UPDATE_CHECK_STATUSES, UPDATE_PHASES, SMOKE_TEST_OUTCOMES,
  ELIGIBILITY_BLOCKER_CODES, PROVIDER_UPDATE_STAGES,
  SHA256_CHECKSUM_FORMAT, ProviderUpdatesError,
  // versions / checksums
  compareVersions, parseSha256Checksum,
  // inventory / offers / read-only check
  buildUpdateInventory, normalizeUpdateOffer, describeUpdateOffer,
  buildPendingUpdateOffer, checkProviderUpdates,
  // eligibility / plan
  checkUpdateEligibility, planProviderUpdate,
  // apply / rollback / recovery
  beginProviderUpdate, verifyUpdateChecksum, startUpdateSmokeTest,
  recordUpdateSmokeResult, switchProviderUpdate, commitProviderUpdate,
  rollbackProviderUpdate, prunePreviousVersion, resumeProviderUpdate,
} from './providerUpdates.js';
```

### 3.1 Input shapes

```js
// installed inventory entry
{ id: 'acme-runtime', provider: 'Acme', component: 'runtime',
  version: '1.2.0', digest: 'sha256:<64 hex>' }

// offer / pending update metadata
{ id: 'acme-runtime-1.3.0', componentId: 'acme-runtime',
  provider: 'Acme', component: 'runtime',
  fromVersion: '1.2.0', toVersion: '1.3.0',
  fromDigest: 'sha256:<64 hex>', toDigest: 'sha256:<64 hex>',
  releaseNotes: 'Faster startup.', downloadBytes: 5_000_000,
  diskRequiredBytes: 12_000_000, diskFreeBytes: 100_000_000,
  license: { name: 'Acme Runtime EULA', version: '2026-12', acceptanceRequired: true },
  compatibility: { compatible: true, notes: 'Verified against this host.' },
  checksum: 'sha256:<64 hex>' }

// eligibility inputs
authorization: true | { authorized: true, actor: 'owner', authorizedAt: '...' }
activity: { activeRuns: 0, activeModels: [] }   // both fields required; anything active blocks
licenseAccepted: true                           // owner acceptance is a separate input, not trusted from the feed
diskFreeBytes: 100_000_000                      // caller-observed free space
now: '2026-12-22T10:00:00.000Z'
```

### 3.2 Minimal flow

```js
const inventory = buildUpdateInventory([installedEntry]);
const offer = buildPendingUpdateOffer({
  installed: installedEntry, release, diskFreeBytes: freeDiskBytes,
});
const checked = checkProviderUpdates({ inventory, offers: [offer], now, diskFreeBytes });
if (checked.updates.length === 0) return;

const planResult = planProviderUpdate({
  offer, inventory, authorization: { authorized: true, actor: 'owner' },
  activity: { activeRuns: 0, activeModels: [] }, diskFreeBytes,
  licenseAccepted: true, now,
});
if (!planResult.eligible) return planResult.blockers;

let state = beginProviderUpdate({
  plan: planResult, inventory, authorization, activity: { activeRuns: 0, activeModels: [] },
  diskFreeBytes, licenseAccepted: true, now,
});                                      // stage alongside retained previous
state = verifyUpdateChecksum({ state, actualChecksum: computedSha256, now });
state = startUpdateSmokeTest({ state, now });
state = recordUpdateSmokeResult({ state, outcome: 'passed', now });
state = switchProviderUpdate({ state, authorization, activity: idleActivity, now });
state = commitProviderUpdate({ state, now });
// rollback: rollbackProviderUpdate({ state, activity: idleActivity, now, reason })
// retention cleanup after success only: prunePreviousVersion({ state, now })

// after a crash/restart with persisted JSON state:
state = resumeProviderUpdate({ state: JSON.parse(persisted), activity: currentActivity, now });
```

---

## 4. Verification

| Command (in worktree) | Result |
|---|---|
| `node --test test/providerUpdates.test.js` (in `packages/shall-product`) | **28 pass / 0 fail** |
| `npm test` (in `packages/shall-product`) | **643 pass / 0 fail** |
| `npm test --workspaces --if-present` (repo root) | **exit 0 — 2448 tests, 2404 pass, 44 skipped, 0 fail (26 workspace summaries)** |

Test coverage mapped to the assignment:

- installed inventory normalization/sorting/freeze/duplicates/bad digests, semver precedence, baseline stale version and digest mismatch;
- `checkProviderUpdates`: current, latest `update_available`, `ahead`, `no_offer`, unmatched offers, counts, metadata (release notes, download bytes, required/free disk and impact, license flag, SHA-256 checksum format/values, compatibility, rollback option);
- eligibility: explicit authorization (including `true` and missing/false/spoofed), compatibility/unknown, active runs/models/both/unknown/partial, exact disk boundary/shortfall/missing required/missing free/missing download, license required/accepted/not-accepted/missing flag/not-required, missing/malformed checksum formats and uppercase canonicalization, baseline version/digest/target digest/newer, not installed, multiple blockers priority and dedupe;
- plan: five stages/order/active-mutation flags/requires, injected plan id, content-hash default id, deterministic repeat, input immutability, disk projection;
- apply: begin revalidation (authorization/idle/disk/license/version/digest), staged-alongside-previous, active unchanged through stage/checksum/smoke/pass, checksum match and mismatch, smoke gate, failed and crashed smoke rollback to previous, fresh switch authorization+idle guards, commit, prune only after success, explicit rollback before/after commit, busy rollback refusal, idempotence;
- resume: JSON persistence round trips, interrupted staged/verified/smoke_passed/smoke_testing states, switched restore only when idle, busy refusal, terminal no-ops and idempotence;
- clock/id injection: every check/transition requires valid `now`, no wall clock, injected timestamps/ids, frozen/deterministic outputs, inputs untouched, pure source.

---

## 5. Limits (honest boundaries) and integration notes

- **No wiring.** Nothing imports `providerUpdates.js` yet; `app.js`, `packages/shall-product/src/index.js`, provider discovery/adapters, scheduler, DB, download/install scripts and UI are untouched. No network, download, extraction, process, filesystem, signature verification or actual install exists here.
- **Caller supplies verified observations.** Inventory digests, free disk, authorization, idle activity, license acceptance, compatibility verdict, downloaded-artifact checksum and smoke outcomes are trusted inputs. The module compares and gates them but does not independently probe providers, verify code signatures, measure disk or run smoke tests. Misreported observations will be treated as supplied.
- **Checksum vs digest.** `fromDigest`/`toDigest` are installed component digests; `checksum` is the artifact download checksum. `verifyUpdateChecksum` compares the caller's computed `actualChecksum` to the offer checksum. The module does not hash downloaded bytes itself.
- **Checksum format is strict.** Canonical `sha256:<64 lowercase hex>`; parsing accepts uppercase input and object form `{ algorithm:'sha256', value|sha256|hex }` but refuses bare hex for the `checksum` field and any other algorithm. Missing/invalid checksum blocks; no MD5/SHA-512 fallback.
- **Disk is a peak-requirement gate, not a live measurement.** `diskRequiredBytes` is the caller/release-supplied peak additional staging+retention space; `diskFreeBytes` is an observation at check/apply time. The module does not free space or predict future usage.
- **Planning is not execution and apply-time state can change.** `planProviderUpdate` checks the gates at plan time; `beginProviderUpdate` re-runs the full gate against current inputs; `switchProviderUpdate` re-checks authorization and idle state. Compatibility/license/checksum/disk are evaluated at plan/begin time and are not re-probed after staging.
- **Status is an abstract pointer.** `switchProviderUpdate` changes only the module's `active`/`previous` records; it does not touch an actual model, provider process, file or installation. A real wiring layer must make the switch atomic and call this module only when its own on-disk state matches the state records.
- **Interrupted pre-switch work is discarded, not resumed mid-download.** After restart, staged/checksum-verified/smoke-passed attempts are rolled back to the previous version (the new attempt must be planned again); smoke testing is marked crashed and rolled back. Resume after a switch restores the previous version only when idle. This is intentionally conservative; there is no auto-retry or partial download resume.
- **One update state per component/attempt.** This core returns one state object per plan; a caller persisting multiple components must keep a map keyed by component id and serialize switches. There is no global lock or multi-component transaction here.
- **Rollback is state-only and requires idle when changing the active pointer.** Failed checksum/smoke rollback happens before a switch (active pointer never changed); explicit rollback from switched/succeeded and interrupted-switch resume change the active pointer and refuse busy/unknown activity.
- **Previous version cleanup is explicit.** After `succeeded`, the previous version is still retained; call `prunePreviousVersion` to drop it. Once pruned, rollback is unavailable (`provider_updates/rollback_unavailable`). There is no disk reclamation; it only updates the state record.
- **No signing/authentication boundary.** SHA-256 proves byte equality with a caller-supplied checksum, not publisher identity. A real update system still needs trusted metadata/signing and its own authorization boundary.

---

## 6. Timeline / merge notes

- Worktree: `.worktrees/worker-256-provider-update` · branch `swarm/v7-provider-update` · base `4e3ebe8`.
- Timeline tree `tree-5b69afa374319480` · task `b2-provider-routing`.
- Only the three NEW files above are in scope; no existing file (including `packages/shall-product/src/index.js` or `app.js`) was modified.
- Lead follow-up: re-export from `packages/shall-product/src/index.js` if desired, then wire a real storage/install layer that supplies verified observations and executes the atomic switch only after `planProviderUpdate`/`beginProviderUpdate` gates pass.
