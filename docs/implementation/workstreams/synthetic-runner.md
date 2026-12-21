# V5 Synthetic Personas — deterministic local journey runner handoff

**Worker:** w20-synthetic · **Branch:** `swarm/synthetic-runner` · **Worktree:** `.worktrees/worker-20-synthetic-runner`
**Date:** 2026-12-21 · **Code commit:** `832eac5e57dde8f914fa479d6049ab740aec36b3`
**Scope files:** `packages/shall-product/src/syntheticUsers.js`, `packages/shall-product/test/syntheticUsers.test.js`, this handoff.
**Status:** BUILT + scoped/package tests passing on the swarm branch. **No HTTP route, UI, migration, or roadmap/traceability edits were made** (out of scope; Lead integration required).

## 1. What this closes (and what it does not)

Documented V5 gap (`docs/implementation/V5_ROADMAP.md`, Synthetic Personas / Journeys row):
“No actual browser/emulator runner or automatic corrective backlog.” The same boundary is recorded in
`docs/implementation/ARCHITECTURE_DECISIONS.md` for migration `0030_synthetic_personas`.

This slice closes the **step-level execution gap that can be closed safely and deterministically**: a
declared journey plan, an explicit step state machine, deterministic evaluation of owner-supplied
observations against declared non-destructive checks, owner-supplied evidence steps, evidence-bearing
failures, derived `taskSuccess`, and denominator-aware step rates. It adds **no migration** (the
existing `evidence` column holds a versioned state envelope) and preserves every existing persona/run
method and response field. The existing `export * from './syntheticUsers.js'` in
`packages/shall-product/src/index.js` already exposes the new exports and methods, so `index.js`
needs no edit.

| Added capability | Delivered | Side effects |
|---|---|---|
| `planJourney(runId, { steps, stopOnFailure })` | Validated, ordered, immutable step plan on a fresh planned run | Writes state envelope to that run's `evidence` column |
| `recordJourneyStep(runId, stepKey, input)` | Deterministic local evaluation of `observed` for a declared op, or records owner evidence; retry failed step | Updates that step + envelope |
| `skipJourneyStep(runId, stepKey, { reason })` | Marks a pending step skipped with required reason | Updates that step + envelope |
| `finishJourney(runId, input)` | Closes the planned run as completed, derives `taskSuccess` from step states, writes human evidence summary + legacy metric fields | Updates run row (existing `recordResult` UPDATE, shared helper) |
| `getJourney(runId)` | Read-only decoded journey aggregate (`getRun(...).journey` is the same object) | None |
| `summary({ projectId }).journeySteps` | Project aggregate over completed journey runs with explicit denominators | None |

**Caps that remain true:** the runner does **not** open a browser, emulator, network socket, URL,
filesystem path, shell or screenshot. It does not generate observations or evidence; those are
owner/agent-supplied inputs and are recorded as unverified claims of the same trust level as the
existing manual `recordResult` evidence. It does not provide a Playwright/DevTools/computer-use
driver, route discovery, visual assertions, screenshots, automatic corrective backlog creation, or
automatic remediation. `applicationUrl` is metadata only and is never fetched. Labels on every
journey aggregate explicitly say `synthetic: true`, `syntheticOnly: true`, `notHumanResearch: true`,
`humanResearch: false`, `browserExecuted: false`, `networkExecuted: false`,
`emulatorExecuted: false`, `localChecksExecuted: true`.

## 2. New exports (from `packages/shall-product/src/syntheticUsers.js`)

```js
SYNTHETIC_JOURNEY_RUNNER = 'local_deterministic_checks'
SYNTHETIC_JOURNEY_STEP_KINDS = ['check', 'evidence']
SYNTHETIC_JOURNEY_STEP_STATUSES = ['pending', 'passed', 'failed', 'skipped']
SYNTHETIC_JOURNEY_CHECK_OPS = ['equals', 'notEquals', 'includes', 'exists', 'atLeast', 'atMost', 'oneOf']
MAX_JOURNEY_STEPS = 20
MAX_JOURNEY_ENVELOPE_CHARS = 8000
```

Existing exports (`SYNTHETIC_EXPERIENCE_LEVELS`, `SyntheticUserService`) and existing methods
(`createPersona`, `getPersona`, `listPersonas`, `createRun`, `getRun`, `listRuns`, `recordResult`,
`closeRun`, `summary`) keep their previous signatures and return shapes; additive fields are noted
below. Legacy runs (created and completed through `recordResult`) have `run.journey === null` and
`run.evidence` exactly as before.

## 3. Step declaration

`planJourney(runId, { steps, stopOnFailure = false })`

- The run must exist, be `planned`, and not already carry evidence (a fresh run). A second plan
  declaration is rejected (`journey run already has evidence; ...`).
- `steps` is a non-empty array of at most **20** objects. Unknown fields are rejected. Each step:
  - `key` (required): starts with a letter, then letters/digits/`_`/`-`, max 48 chars; unique in the
    plan.
  - `title` (required): text, max 200.
  - `kind` (required): `'check'` or `'evidence'`.
  - `description` (optional): text, max 500.
  - `expect` (required for `check`, optional for `evidence`): `{ op, value? }`.
- `stopOnFailure` must be a real boolean.

### Check operations (`expect.op`)

| op | Passes when | `value` |
|---|---|---|
| `equals` | JSON deep equality, object key order ignored | any JSON value ≤ 600 serialized chars |
| `notEquals` | negation of `equals` | same |
| `includes` | `observed` is a string containing string `value`, or an array containing a deep-equal item | string or JSON value |
| `exists` | `observed !== null && observed !== undefined` | not allowed |
| `atLeast` / `atMost` | `observed` is a number and `>=` / `<= value` | finite number |
| `oneOf` | `observed` deep-equals one array item | non-empty array, 1–50 items, ≤ 600 serialized chars |

`observed` must be JSON-serializable finite data (no `undefined`, functions, symbols, bigint,
non-finite numbers, or cycles) and ≤ 1500 serialized chars. Type-mismatched observations fail
deterministically; they never coerce. All evaluation is in-process and synchronous.

## 4. Step record / state machine

`recordJourneyStep(runId, stepKey, input = {})` with allowed input fields
`{ observed?, evidence?, note? }` (unknown fields rejected):

- `check` step: `observed` is required; optional `evidence` (≤ 1500) and `note` (≤ 500).
- `evidence` step: owner-supplied non-empty `evidence` is required. If it also declares `expect`,
  `observed` is then required and evaluated.
- A passing step stores `status='passed'`, the observed value, owner evidence (or null), note, and
  clears any prior mismatch.
- A failing check stores `status='failed'`, attempts incremented, a deterministic `mismatch`
  (`Expected <op> <value>; observed <json>`), and `evidence`: owner-supplied evidence when given,
  otherwise `Expectation not met: <mismatch>`. **Every failure therefore carries evidence text.**
- `attempts` counts evaluations. A `failed` step may be retried; a later pass replaces mismatch/evidence
  and increments attempts. Only the latest attempt's observation/evidence is retained (no history log).
- Transitions: `pending → passed | failed | skipped`; `failed → passed | failed` (retry);
  `passed` and `skipped` are terminal for `recordJourneyStep` (`already passed` / `is skipped`).
- `skipJourneyStep(runId, stepKey, { reason })`: only a `pending` step; required non-empty `reason`
  (≤ 1000) is stored. Skipping is not a pass.
- **Fail-fast:** with `stopOnFailure: true`, once any step is `failed`, recording a *different*
  pending step throws `journey is stopped after failed step <key>; retry it or finish the journey`.
  Retrying the failed step is allowed; if it passes, the stop clears and remaining steps proceed.
  `finishJourney` is allowed while stopped, leaving unrun steps `pending` (reported as “not executed”).
- Without fail-fast (or when stopped), `finishJourney` rejects any remaining pending steps
  (`journey still has pending steps: ...`).

## 5. Finishing and derived result

`finishJourney(runId, input = {})`

- `interactions` and `durationMs` are required non-negative integers (same validation as
  `recordResult`). Optional legacy metric fields: `validationFailures`, `navigationIssues`,
  `missingFeedback`, `unnecessarySteps`, `recoveryNotes`, `accessibilityIssues`, `mobileIssues`,
  `missingPermissions`, `notes`, `recordedBy` (default `local_runner`), and supplementary
  `evidence` text (≤ 2000, prepended to the generated summary).
- Supplying `taskSuccess` throws: it is **derived** as `summary.allStepsPassed` (declared > 0 and
  every step `passed`). Any `failed`, `skipped` or pending step produces `taskSuccess: false`.
- The run moves to `status='completed'` and the usual run columns are populated. `run.recordedBy`,
  `recordedAt`, `notes`, metrics and `validationFailures` behave like `recordResult`.
- `run.evidence` is the human-readable summary text (supplemental evidence, step statuses, per-step
  evidence/mismatch/reasons, note that these are synthetic local checks). It never exposes the state
  envelope prefix. The structured steps remain in `run.journey.steps`.
- If JSON escaping would push the combined envelope past the 8000-char column budget, the human
  summary is trimmed (ending `…`); structured step state is preserved. If state left less than 120
  chars for the summary, `finishJourney` throws a clear storage-budget error and no completion is written.
- `recordResult` on a run with a declared local journey throws
  `journey run has a declared local journey; use finishJourney to complete it` (prevents silently
  overwriting the step state). Legacy runs are unaffected. `closeRun` still works on a planned
  journey run (cancelled/failed) and preserves the decoded journey with `run.evidence === null`
  until finished; completed or closed runs reject further step calls (`only planned runs ...`).

## 6. Run view and journey view

`getRun`, `listRuns`, and the return of every mutation method now include `journey` (`null` for a
legacy run). Shape:

```js
run.journey = {
  runId, projectId, personaId, runStatus, kind: 'local_deterministic_journey', version: 1,
  runner: 'local_deterministic_checks', stopOnFailure, declaredAt, finishedAt,
  taskSuccess: true | false | null, evidence: '<human summary or null>',
  labels: { evidenceType: 'synthetic_persona_journey_steps', synthetic: true, syntheticOnly: true,
            notHumanResearch: true, humanResearch: false, browserExecuted: false,
            networkExecuted: false, emulatorExecuted: false, localChecksExecuted: true },
  capabilities: { localDeterministicChecks: true, ownerSuppliedEvidence: true, browser: false,
                  emulator: false, network: false, filesystem: false, shell: false, screenshots: false },
  steps: [{ key, title, kind, description, expectation, status, attempts, hasObserved, observed,
            evidence, mismatch, note, reason, evaluatedAt }],
  summary: {
    declaredSteps, executedSteps, passedSteps, failedSteps, skippedSteps, pendingSteps,
    attemptsTotal, stepPassRate, completionRate, allStepsPassed, stoppedOnFailure,
    pendingStepKeys, failedStepKeys,
  },
}
```

`run.labels` is unchanged (`{ evidenceType: 'synthetic_persona_result', notHumanResearch: true }`)
for both legacy and journey runs. `getJourney(runId)` returns the same journey object, or `null`
when the run is missing or has no declared plan.

### Denominators (explicit)

- `declaredSteps` = plan length.
- `executedSteps` = `passedSteps + failedSteps`.
- `stepPassRate` = `{ numerator: passedSteps, denominator: executedSteps, value }`, or `null` when
  `executedSteps === 0`. **Skipped and pending steps are excluded from this denominator** and are
  reported separately (`skippedSteps`, `pendingSteps`, `pendingStepKeys`).
- `completionRate` = `{ numerator: executedSteps, denominator: declaredSteps, value }`, or `null`
  when no steps were declared. Skipped/pending steps lower this rate but never count as failures.
- Run-level `taskSuccessRate` in `summary()` is unchanged: `successes / completedRuns`.
- Project `summary().journeySteps` aggregates **completed runs that carry a decoded journey plan
  only** (planned/cancelled/failed runs are excluded): `{ completedJourneyRuns, declaredSteps,
  executedSteps, passedSteps, failedSteps, skippedSteps, pendingSteps, stepPassRate, completionRate,
  note }`. Its `stepPassRate` denominator is the sum of evaluated steps; pending/skipped are reported
  separately. Runs without a plan contribute nothing (and count `0` for an empty project).

## 7. Storage / migration boundary

No migration was added. SQLite `synthetic_journey_runs.evidence` is `TEXT`; a plan or in-progress
journey stores a versioned envelope preceded by the literal prefix `synthetic-journey-state:v1\n`.
Every service view decodes it and exposes only the human summary as `run.evidence` plus the structured
`run.journey`. State writes are capped at **7600 chars** to leave finish-summary room; the final
envelope is capped at **8000 chars**. Plan-level definitions that would exceed the budget are rejected
before any write; a step record that would overflow throws before persisting the rejected step (tests
assert prior state is intact). Limits that keep the budget predictable: 20 steps, title 200,
description 500, `expect.value` 600, observed 1500, step evidence 1500, step note 500. State
persists across `SyntheticUserService` instances on the same DB (tested) and in backup/restore of
the ordinary text column.

> **Integration note:** any raw SQL consumer that reads the `evidence` column directly for a
> journey run while it is planned will see the envelope text. Use the service views/routes instead;
> legacy rows and `recordResult` rows remain plain evidence text.

## 8. HTTP wiring handoff (not implemented — `apps/local-runtime/src/app.js` out of scope)

Mirror the existing `/api/v1/synthetic/runs/:id/result` project check: fetch `syntheticUsers.getRun(id)`;
if missing or `body.projectId`/query `projectId` disagrees with `run.projectId`, return the existing
404 shape **before** calling the service (the service methods are run-id scoped and intentionally do
not take a projectId parameter). Suggested additions next to the current `/api/v1/synthetic` block:

| Route | Body | Returns |
|---|---|---|
| `POST /api/v1/synthetic/runs/:id/journey` | `{ steps, stopOnFailure?, projectId? }` | updated run view (with `journey`) |
| `GET /api/v1/synthetic/runs/:id/journey?projectId=` | — | `{ journey }` (404 when run missing/wrong project; `journey: null` if no plan) |
| `POST /api/v1/synthetic/runs/:id/journey/steps/:key` | `{ observed?, evidence?, note?, projectId? }` | updated run view |
| `POST /api/v1/synthetic/runs/:id/journey/steps/:key/skip` | `{ reason, projectId? }` | updated run view |
| `POST /api/v1/synthetic/runs/:id/journey/finish` | `{ interactions, durationMs, ...finishJourney fields, projectId? }` | updated run view |

Use `productError(c, error)` for validation failures (existing 400/404 conventions). `GET
/api/v1/synthetic/runs/:id`, `GET /api/v1/synthetic/runs`, and `GET /api/v1/synthetic/summary`
need **no route change**: their responses automatically include `journey` / `journeySteps` once this
service is merged. Keep the existing manual `POST .../result` for legacy runs.

## 9. UI wiring handoff (not implemented — `apps/local-runtime/src/v3-client.js` out of scope)

Current Synthetic Journeys view renders planned runs with only the “Record synthetic result…”
button and renders `r.evidence` inside a details block for completed runs. With this service merged:

- For `r.status === 'planned' && !r.journey`: keep the manual result action, add a “Plan local
  journey” modal (key/title/kind/expect rows + `stopOnFailure`) posting to the plan route; then
  render the step list from `r.journey.steps`.
- For `r.journey`: show each step's key, title, kind, `status` badge, `attempts`, `observed`
  (JSON), `evidence`, `mismatch`, skip `reason` and pending/failed report. Offer “Record observed”
  (JSON input + evidence/note) on pending/failed steps, “Skip” with required reason on pending
  steps, and “Finish local journey” with interactions/durationMs and optional legacy metrics/notes.
  Escape all text with existing `esc` (evidence may contain quotes/newlines). Keep fail-fast/pending
  server errors visible via the existing toast pattern.
- Show a summary strip from `r.journey.summary` and `summary.journeySteps`: declared / executed /
  passed / failed / skipped / pending, `stepPassRate` and `completionRate` as explicit
  `numerator / denominator` values (use `—` when null) and the note. Label the whole block
  “synthetic only — not human research”; do not style it as a real browser/emulator run. Show the
  `capabilities` boundary (local checks only, no browser/network) if space allows.
- Legacy completed runs (`r.journey === null`) continue to render exactly as before.

## 10. Tests run (local, Node v24.15.0)

| Command (cwd) | Result |
|---|---|
| `node --test test/syntheticUsers.test.js` (cwd `packages/shall-product`) | **14 tests, 14 pass, 0 fail** — 2 original tests unchanged + 12 new journey tests |
| `node --test test/*.test.js` (cwd `packages/shall-product`) | **159 tests, 159 pass, 0 fail** |
| `node --test apps/local-runtime/test/v5-synthetic-api.test.js` (cwd repo worktree root) | **1 test, 1 pass** — existing HTTP persona/run/result/summary contract unchanged |
| `node --check src/syntheticUsers.js` | pass |

Coverage added by the new tests: zero-denominator plan view; all seven check ops incl. deep object
key-order equality and array inclusion; strict type/null failures; owner-evidence requirement and
trim; optional evidence-step expectations; auto mismatch evidence on failure; retry attempt counts;
fail-fast stop/retry/finish-with-pending; non-fail-fast pending rejection; reasoned skip and its
exclusion from the evaluated denominator; derived `taskSuccess` and rejection of caller-supplied
`taskSuccess`; legacy metric/notes/evidence fields preserved through finish; malformed plan and
step input validation; duplicate plan rejection; `recordResult` guard; state persistence across
four service instances; `closeRun` preserving decoded steps; project `journeySteps` aggregation vs
unchanged `taskSuccessRate`; explicit labels/capabilities; no `fetch` call during a full run;
storage-budget rejection without partial step writes; JSON-escaping/trim-at-finish keeping the
envelope ≤ 8000 chars with structured steps intact.

## 11. Limitations / follow-ups

- No real browser/emulator/network/screenshot execution and no automatic corrective backlog (the
  remaining V5 roadmap gap). Observations and evidence are owner-supplied claims; this service
  does not independently verify their origin.
- No new migration: state rides in the existing evidence TEXT; raw SQL consumers must use the
  service views, and the 8000-char budget bounds plan size (≤ 20 steps, with per-step evidence/notes
  limits). Human summary at finish can be truncated with `…`; structured steps retain full details.
- Only the latest attempt is kept per step (`attempts` is counted; no per-attempt history).
- No plan editing/reordering/removal and no reopening a passed/skipped/closed step; create a new
  run to change the plan. No transaction/optimistic locking around concurrent record calls (same
  single-runtime assumption as existing methods).
- `evaluatedAt`/`declaredAt`/`finishedAt` come from the local clock; check outcomes are deterministic
  for the same declared plan and observations.
- HTTP routes, UI wiring, traceability/roadmap docs and integration into the main checkout remain
  for the Lead Integrator (this branch has not been merged, rebased or pushed).
