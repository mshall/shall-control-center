# V7.1 W298-D1 fix — direct-execute classification snapshot (P0-11 / R04, P0-03)

**Status:** FIXTURE_TESTED fix — the unchanged independent W298 validation is now **11 / 11 pass**, focused regressions added. **No `app.js` edit.**
**Task:** SW-301 / W298-D1 fix / P0-11 / R04 · **Branch:** `swarm/v7-boundary-d1-fix` · **Base:** `1dfdffb` (includes the w298 failing negative control)
**Worktree:** `.worktrees/worker-301-boundary-fix` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0

**Exclusive source scope changed:** `apps/local-runtime/src/egressRuntime.js`, `apps/local-runtime/src/executionBoundaryFacade.js`.
**New files:** `apps/local-runtime/test/v7-boundary-d1-fix.test.js`, this document. The failing w298 test file is **unchanged**.

## 1. Root cause (three coupled gaps)

1. `executionBoundaryFacade.authorizeDirectExecute` built a synthetic prompt row from the work item's title/description and called
   `resolvePromptClassification(row)` → `egress.promptBoundaryClassification(row)`. That source model is **prompt-only**: the synthetic
   row had no work-item facts, so neither the canonical `work_items.classification` column nor an owner
   `POST /api/v1/v7/egress/classifications { workItemId }` declaration entered the ONE snapshot. A confidential work item
   produced an **`internal`** snapshot.
2. `egress.collectWorkItemSources` (the real egress work-item source) read only **owner declarations**; the authoritative
   `work_items.classification` column was never read anywhere on this path.
3. `egress.applyBoundaryClassification` **replaced** the primary egress source's classification with the boundary snapshot. The
   confidential egress source was therefore overwritten by the lower `internal` snapshot; the ledger recorded `internal` and an
   owner approval for that wrong `internal` digest let the controlled provider runner receive the work-item prompt.

## 2. Fix

### `apps/local-runtime/src/egressRuntime.js` (additive; existing exports unchanged)

| Location | Change |
|---|---|
| `workItemClassificationFact` (L353) | Reads `work_items.classification` for a work item; maps legacy values with the existing `mapLegacyClassification` (`RESTRICTED` → `unknown`); missing/unreadable → `unknown`. |
| `collectWorkItemSources` (L474) | `max(work_items.classification column, owner workItemId/operationId declarations)`. An `unknown` column (restricted / missing / unreadable) **fails closed** and is not resolved by an owner declaration to a concrete class. |
| `applyBoundaryClassification` (L506) | The boundary snapshot is now combined by **MAX**, never replacement: once the primary egress source is concrete, a lower snapshot cannot lower it. The pre-existing meaning of the metadata-only default (`unknown` primary = "no egress class derived") is preserved: the policy view supplies that class; a concrete source is only raised. `unknown` on either side stays the highest rank / quarantine. |
| `workItemBoundaryClassification` (L550) | New pure helper: `max(execution-policy content view, work-item source model)` for one work item. An authoritative `unknown` work-item source returns `unknown` directly (policy content must never resolve restricted/missing facts). Reads state, writes no ledger. |
| `recordWorkItemBoundaryDenial` (L576) | New helper: when the execution-policy layer has already denied a local-only class before dispatch, records the same content-free egress denial decision using the same work-item sources + the same MAX snapshot. Never calls a sink. Exported on the runtime object. |

### `apps/local-runtime/src/executionBoundaryFacade.js`

- `resolveBoundaryClassification(egress, promptRow, { workItemId })` (L80) — the prompt path is unchanged; the direct-execute path
  calls the new `workItemBoundaryClassification(workItemId, { classification: policyClass })`.
- `resolveWorkItemClassification(workItemId, promptRow)` (L168) — additive facade API (no app.js change needed; existing API kept).
- `authorizeDirectExecute` (L385) now computes the ONE snapshot with `resolveWorkItemClassification(workItem.id, row)`; the synthetic row
  also carries `work_item_id: workItem.id`.
- When the policy denies that snapshot **and** the classification is remote-local-only (`confidential`, `highly_confidential`,
  `unknown`), the executor never runs, so the facade records the content-free denial in the egress ledger via
  `recordWorkItemBoundaryDenial` (L408) with the same snapshot (max rule). This is why the unchanged w298 test sees a ledger entry
  classified `confidential`. No provider, context, checkpoint or execution-audit row is written (asserted).

### Why the ledger entry is required on the policy-deny path

W298-D1's test expects the ledger's final egress decision to carry the authoritative classification. With the fixed snapshot the
execution policy itself denies confidential/high/unknown remote work (`classification_remote_prohibited` /
`classification_unknown`) **before** `executor.dispatch`, so the egress provider gate would never run and no ledger entry would exist.
The facade therefore records the denial at the boundary. The ledger entry's content digest binds the boundary attempt text
(`description ?? title`); no provider payload exists for a denied attempt. This is safe because these classes are always
remote-local-only in egress (`EGRESS_LOCAL_ONLY_CLASSIFICATIONS`), independent of any approval, so that digest can never unlock a
provider dispatch. Policy denials for any other reason (`policy_denied`, approvals, grants, …) still write **no** ledger entry
(existing w298/facade "deny before work" assertions stay green).

## 3. Focused regressions — `apps/local-runtime/test/v7-boundary-d1-fix.test.js` (NEW, 2 tests)

Real `createApp` + temp SQLite file through all 67 migrations + temp dataDir + synthetic fixture repo + fake execution runner
(counts calls). No real provider/network/owner data/secret.

| Regression | Assertion |
|---|---|
| `work_items.classification = 'confidential'` | snapshot & ledger `classification = confidential`, policy code `classification_remote_prohibited`, ledger code `deny_classification_remote_prohibited`, 0 provider calls, 0 context/checkpoint/audit rows |
| owner `{ workItemId }` declaration `confidential` on an `internal` column | same as above |
| column `highly_confidential` | snapshot/ledger `highly_confidential`, denied |
| column `restricted` + owner declaration `internal` | snapshot/ledger **`unknown`** (fail closed), policy `classification_unknown`, ledger `quarantine_unknown_classification` — an owner declaration never resolves an authoritative unknown |
| missing work item facts | snapshot `unknown` (never default `internal`) |
| internal positive control | snapshot/ledger stays `internal`; reaches the egress final gate; default local-only policy denies `deny_local_only_policy`; 0 provider calls |
| approval for the correct confidential digest | second direct execute still 403, ledger still `confidential`, 0 provider calls |
| lower boundary resolver at the final gate | egress-only harness with registered resolver `() => 'internal'` for a confidential prompt → dispatch blocked, ledger `confidential`, `deny_classification_remote_prohibited` (MAX not replace) |
| pure snapshot cases | confidential egress source + internal policy view → `confidential`; internal source + confidential policy view → `confidential`; unclassified egress + internal policy view → `internal`; restricted → `unknown`; `unknown` on either side → `unknown` |
| `workItemBoundaryClassification` cross-checks | column confidential beats an `internal`/`public` policy view; a `confidential` policy view raises an internal column; restricted/missing stays unknown |

## 4. Verification (exact commands, from this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js` (UNCHANGED w298 file) | **tests 11 · pass 11 · fail 0 · cancelled 0 · skipped 0** — exit 0. Previously 10/11 with W298-D1 red. |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-d1-fix.test.js` | **tests 2 · pass 2 · fail 0** — exit 0 |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-execution-boundary-facade.test.js apps/local-runtime/test/v7-p003-policy-runtime.test.js apps/local-runtime/test/v7-p004-spending-runtime.test.js apps/local-runtime/test/v7-p004-single-authority.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js apps/local-runtime/test/v7-nightshift-execution.test.js apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v7-runtime-enforcement.test.js apps/local-runtime/test/v64-exec-isolation.test.js` | **tests 78 · pass 78 · fail 0** — exit 0 |
| full local-runtime suite (`node --test --test-reporter=spec apps/local-runtime/test/*.test.js`) | see §6 below |
| `node scripts/secret-scan.mjs` | see §6 below |

The w298 failing test was not modified. Its only failing criterion now passes against the same base test code.

## 5. Deliberately negative controls kept / added

- Lower policy view (`internal`) against a confidential egress source → still `confidential` (MAX).
- Lower registered boundary snapshot (`internal`) against a confidential prompt at the real final gate → ledger still `confidential`
  and the provider sink is not called.
- Authoritative unknown (`restricted` column) plus an owner `internal` declaration → still `unknown` (fail closed) — this is the
  inverse of the old over-permissive resolution.
- Internal work item positive control still reaches egress and is denied only by the default local-only policy (`internal`, not
  inflated) — the fix is not a blanket block.
- Approval for the correct confidential digest still cannot unlock the remote sink.
- Unchanged w298 negative controls (policy deny before work, relaxed rule/adapter, expired/revoked approvals, spending, grants,
  Night Shift, content-free ledger) all still pass.

## 6. Evidence snapshot

| Run | Result |
|---|---|
| unchanged w298 validation (`apps/local-runtime/test/v7-boundary-independent-validation.test.js`) | **tests 11 · pass 11 · fail 0 · cancelled 0 · skipped 0 · duration ~10.6 s · exit 0** |
| new focused regressions (`apps/local-runtime/test/v7-boundary-d1-fix.test.js`) | **tests 2 · pass 2 · fail 0 · duration ~3.8 s · exit 0** |
| related boundary/policy/egress/spending/nightshift/mobile/enforcement/isolation set (9 files, same command as w298 §7) | **tests 78 · pass 78 · fail 0 · exit 0** |
| full local-runtime suite (`node --test --test-reporter=spec apps/local-runtime/test/*.test.js` from `apps/local-runtime`) | **tests 1366 · pass 1321 · fail 0 · cancelled 0 · skipped 45 · todo 0 · duration ~136.8 s · exit 0** |
| `node scripts/secret-scan.mjs` (after writing the new files; current tree, includes untracked) | **passed: 1432 tracked text files, 0 findings** |

> The full suite rewrote the pre-existing unrelated
> `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (known updater-test side effect). It was restored with
> `git checkout --` and is **not** part of this change. No other out-of-scope file changed.

Node v24.15.0 · all commands run from this worktree (`/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-301-boundary-fix`).

## 7. Honest limits

- **FIXTURE_TESTED only:** temp SQLite + synthetic repo + loopback/unauthenticated local-owner path + injected runner. No real
  provider, network, production data or privacy guarantee is claimed.
- **Ledger on policy-deny is new behavior:** a direct-execute attempt denied by policy because its classification is remote-local-only
  now records one content-free egress ledger entry. Its digest binds the boundary attempt text, not a provider prompt (none exists).
  Non-classification policy denials still write no ledger entry. Flag stays default OFF.
- **Prompt-bound rows do not inherit the `work_items.classification` column.** This was tried and reverted: the existing
  `v7-p011-egress-runtime` unknown-quarantine expectation treats a prompt linked to a default-`internal` work item as `unknown`
  when its own prompt sources are unclassified. The direct-execute work-item path (the W298-D1 defect) is fully covered; whether the
  prompt path should inherit the work-item column is a separate policy question for the Lead.
- **`work_items.classification = 'restricted'` fails closed** through the new work-item snapshot (`unknown`). Other legacy/unknown
  column values also map to `unknown` via the existing `mapLegacyClassification`.
- **No change to `app.js`**: public API compatibility is preserved by additive exports/methods only; `resolvePromptClassification`
  behavior for prompt rows is unchanged except its MAX rule at the egress source seam.
- No live provider, hardware, deployment or production verification is claimed.
