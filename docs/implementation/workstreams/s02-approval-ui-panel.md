# S-02 — Dedicated approval management panel

**Tree:** `tree-5b69afa374319480` · **Worker:** `w750-approval-ui` · **Branch:** `swarm/s02-approval-ui`
**Base:** `origin/main` at `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae` (local-only; no push, PR or fetch)

## Scope

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | New `approvals` view/panel, Action Required + Mission Control links, shared redaction/filter/gating helpers, visibility-aware list polling |
| `apps/local-runtime/test/s02-approval-panel-ui.test.js` | New synthetic VM/static tests (12 cases) |
| `docs/implementation/workstreams/s02-approval-ui-panel.md` | This evidence note |

No backend, route, `app.js`, Help JSON, schedule or approval-policy file was changed. `v3-style.css` was out of scope, so the panel's scoped responsive CSS is injected once from `v3-client.js` as `#v3-approvals-style` using existing Vanthor tokens (`--line`, `--surface-2`, `--muted`, `--red`, focus tokens) with no hex/rgb literals.

## Existing backend contract used (unchanged)

- `GET /api/v1/approvals` — `{ approvals: [...] }`, decorated rows from `missionControlUseCases.listApprovals`. No status query is sent so every returned status group and count is available.
- `POST /api/v1/approvals/:id/decide` — body is limited to fields the existing handler accepts:
  `decision` (`approved` | `rejected`), optional `digest` (only when the row carries a valid 64-hex `payload_hash`), optional `revision`, `goalId`, `stepId`, `criterionHash` when the row recorded them, and optional `reason` (trimmed, max 2000 chars). No actor/`decidedBy` value is sent; the existing route derives the actor.
- No new route, websocket, scheduler or approval store was added. The only timer is a 15 s `setTimeout` re-reading the existing list endpoint while the view is open and the page is visible; it is cleared on hidden, `pagehide`/`beforeunload`, leaving the view, and auth-memory reset.

## Implemented experience

- **Status filters:** All, Pending, Approved, Rejected, Expired, Invalidated with live counts. `revoked` is not a status of the approvals table/API; it is shown as a disabled, honestly labelled control ("Revoked — not recorded") plus an explanatory note. Unknown statuses are counted as "other" and remain visible in All. A `pending` row past `expires_at` is treated as expired for display and action gating.
- **Search:** live, multi-token, case-insensitive over IDs, kind, scope, requester, status, operation/impact/cost/alternatives/rollback/environment and binding/digest fields — operating on redacted text so raw emails/credentials cannot be matched back.
- **Workspace / scope filters:** workspace is derived from recorded `workspaceId` or a `workspace`-scoped target; explicit "Workspace not recorded" bucket. Scope filter matches the exact `scope` + target pair. Clear filters + search Escape reset work.
- **Item detail:** existing labelled modal (`role=dialog`, `aria-modal`, focus trap, Escape) shows operationDetail, kind/action, requester, workspace, exact scope, requested permission (not recorded), risk classification (`highImpact`), execution source (not recorded), environment, affected external target (not recorded), relevant parameters (raw payload never returned; only hash + recorded context), impact, cost, alternatives, rollback, expiry, decision actor/time, digest, binding (goal/step/schedule, revision, criterion hash), context-audit presence, and a timeline built only from returned fields (no audit endpoint queried).
- **Safe rendering:** explicit allow-list normaliser copies only known display fields; raw `payload`/`payload_json` and arbitrary extra keys are dropped. Free text is redacted (private-key blocks, Authorization/Bearer/Basic credentials, password/token/secret/api-key key/value forms, common token prefixes, URL credentials/query secrets, emails) before HTML escaping. Raw payload secrets never enter state.
- **Decisions:** approve/reject controls exist only for `canDecide === true` + effective `pending` + not expired (+ a 2000-char reason limit). The buttons open a confirmation naming operation, exact scope, expiry, risk, digest/revision and the reason; submitting re-checks the last loaded row, sends only existing API fields, refreshes the list after success *and* after refusal, and never paints optimistic state. `canDecide` is treated only as a read-only UI capability hint: the server re-checks auth, expiry, finality and binding.
- **States / accessibility:** loading placeholder, empty inbox, no-match, initial error + Retry, stale-list error after failed refresh, success notice, failed-decision alert. Native buttons/inputs/selects, labels, `aria-describedby`, group/region labels, `aria-pressed` status chips, arrow/Home/End chip navigation, `aria-live` result/meta region, `aria-busy`, `data-view` route links. Responsive grid stacks at 720 px; logical properties and existing tokens are used.
- **Integration:** Action Required header gets an "Approval inbox" link; approval-source rows become "Review in Approvals" instead of the old bare decision button (other action sources unchanged); `resolveAction` on an approval source routes to the dedicated view and never posts a bare decision. Mission Control's runtime approvals block gets "Open the dedicated Approvals inbox"; the command palette gets an Approvals entry. Existing `data-view` routing handles deep links (`view=approvals`). The approvals view was not injected into the frozen sidebar IA model (`sidebarModel.js` was out of scope); legacy NAV/mode visibility includes it.

## Verification (local, synthetic only)

| Command / test | Result |
|---|---|
| `node --test apps/local-runtime/test/s02-approval-panel-ui.test.js` | **12 pass, 0 fail** |
| `node --check apps/local-runtime/src/v3-client.js` | pass |
| `v7-approvals-ui.test.js` + `v10-h03-ui-copy-accuracy.test.js` | **9 pass, 0 fail** |
| Combined: new test + `v7-approvals-ui` + `v10-h03-ui-copy-accuracy` + `v7-mission-ui` + `v62-nav-ui` + `v65-sidebar-ui` + `v10-ux-v3-integration` + `v65-a11y-matrix` | **68 tests: 67 pass, 1 skipped (opt-in Chromium a11y matrix), 0 fail** |
| `git diff --check` | pass |
| `node scripts/secret-scan.mjs` | pass (2571 tracked text files, 0 findings; v3-client is >2 MB and is not scanned by this script) |

`v3-client.js`: `33954 lines / 2882080 bytes / sha256 51a6a020…c262bf` → `34805 lines / 2937681 bytes / sha256 5c9922dd…6eaa55`.
`app.js` is unchanged. No dependency install succeeded in this worktree: `npm ci --offline` stopped at `ENOTCACHED simple-icons`; the backend approval tests that import `@shall/*` (for example `v7-approvals.test.js`) could not be run here. No network install was attempted.

## Expected pinned failures (not edited — w678 refresh later)

- `v10-help-new-ui-triggers.test.js` — only the SW-527 pin fails: expected old v3-client sha `51a6a020…`, actual `5c9922dd…`.
- `v10-h08-help-ui-inventory-validation.test.js` — 1 pin failure (v3ClientSha256 current actual); 1 skipped. Evidence/inventory unchanged.
- `v10-h03-help-reaudit.test.js` — the F-006 finding assertion pins `VIEW_META` at 48 keys (23 unmapped); adding the new `approvals` view makes it 49 (24 unmapped), so that one assertion fails. `v10-h03-ui-copy-accuracy.test.js` stays green. The help/UI inventory (including F-006 wording) needs the w678 refresh; Help JSON/docs were not edited per scope.
- Other files still containing the old v3-client sha (from a source grep, not all executed here): `v10-qa01-faultlab-wiring-independent-audit.test.js`, `v10-help-pwr-v145-independent.test.js`, `v7-help-pwr-v144.test.js`, `v10-qa01-permission-rehearsal-wiring-independent-audit.test.js`, plus evidence/report JSON and PIN blocks. All are expected downstream pin refreshes.

## Limitations

- Verified by Node VM/static tests only in this worktree; no real browser/Playwright run was possible (no installed `node_modules`), so visual/mobile behaviour is validated statically (CSS grid breakpoints, labels, focus/trap semantics inherited from the existing modal).
- The approvals list route does not return an execution-source, requested-permission or external-target field; those rows say **not recorded** and never infer a value. There is no per-approval created-at timestamp in the approvals table, so "Requested at" is **not recorded** unless the row was given a `createdAt`; the timeline says so explicitly.
- `invalidated` is a distinct table status; it is never relabelled as `revoked`.
