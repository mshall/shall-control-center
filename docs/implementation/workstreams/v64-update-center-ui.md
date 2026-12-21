# V6.4 §8 — Settings → Updates & Versions UI module — handoff

**Worker:** w59-update-center-ui · **Branch:** `swarm/v64-update-center-ui`
**Worktree:** `.worktrees/worker-59-update-center-ui` · **Base:** `6041055e16e089883079b5171f706dbb4c20f386`
**Code commit:** `53725bfdb76b1498d7f2e8bf6d6e3c14adcb9cbc` · **Date:** 2026-12-21 (Asia/Dubai)
**Status:** **BUILT + FIXTURE_TESTED + REAL_ENGINE_TESTED (temp dirs only)** on the swarm branch. **Not merged, not pushed.**
**Scope files (all new; no existing file was edited):**

- `apps/local-runtime/src/updateCenter.js` — pure, browser-safe state + HTML module (no imports at all)
- `apps/local-runtime/test/v64-update-center-ui.test.js` — 22 `node:test` cases (pure + controller + real engine)
- `docs/implementation/workstreams/v64-update-center-ui.md` — this handoff

No `v3-client.js`, `app.js`, `settingsRegistry.js`, CSS, Swift, packaging or other docs were touched. **This is the UI module + contract only**; HTTP routes, Settings mounting and browser wiring are the lead's integration step (see §7). No live browser/visual test was run.

---

## 1. What it delivers (requirement → evidence)

| Requirement | Implementation | Test evidence |
| --- | --- | --- |
| Installed version + channel | `Installed version` panel (`data-update-installed-version`, `data-update-installed-channel`, `data-update-data-schema`, `data-update-revision`); missing status says so and disables check/channels | `3. installed version/channel…` |
| Channel selection (Stable/Beta/Development) | `fieldset`/`legend` + native buttons with `aria-pressed`; switching warning "drops any pending preview consent and never installs anything"; unknown channel is called out and switching is disabled | `3.`, `12. channel change…` |
| Check now | `Check now` button + hint "local candidate… no network download"; disabled without status | `3.`, `8.`, `22.` |
| Available version / changelog / size / compatibility | Candidate panel: available version, kind, changelog list, payload size + artifact count, released time, compatibility (range, downgrades, data schema from→to with schema-change rollback refusal), candidate id, staged badge. Adapter may enrich engine shape with `notes`/`compatibility`/`releasedAt`; unreported facts say "not reported" / "No changelog was provided" | `4.`, `22.` |
| Staged candidate status | `Staged candidates` panel lists ids per channel, current channel, pending-consent flag; candidate `staged` badge | `4.`, `22.` |
| Preview | `Preview update` → `previewUpdate({candidateId, activeTasks})`; gates list (candidate, compatibility, activeTasks, disk, backup, failureBudget) with accessible pass/block text (not colour-only), size estimate, backup plan (`backupId`, bytes, `app + data`), consent expiry | `5.`, `22.` |
| Active-task / disk / schema blockers | `data-update-blocker="active-task|disk|schema|backup|candidate|failure-budget|channel|consent|other"` + `data-update-code`, runtime message, title and remedy copy. Codes: `active_tasks_unknown`, `active_tasks_running`, `insufficient_disk`, `disk_unknown`, `data_schema_incompatible`, … | `7. active-task, disk and schema blockers…` |
| Explicit consent token | Preview token lives only in `state.consent` (never rendered, never in `data-*`, never in a view/public state); HTML says "One-time consent token issued…not shown"; apply passes `consentToken` to the adapter only after the user opens the confirmation panel (`Install update…`) and presses `Install update now`; token outcome (`accepted/required/invalid/stale/expired`) shown in the last result | `5.`, `6.`, `9.`, `10.`, `14.`, `17.`, `22.` |
| Update when idle | Confirmation group has idle sentence `data-update-idle-state="idle|busy|unknown"`; `Install update now` (`data-update-action="apply"`) is disabled for unknown count and for >0 tasks, with `data-update-install-blocked` reason; never assumes 0 | `6.`, `18.`, `22.` |
| Auto install disabled | Always renders `data-update-auto-install="disabled" aria-disabled="true"` + "Disabled — automatic installation is not supported" + "There is no toggle"; no checkbox/switch/action exists; runtime `autoInstall:true` only raises a warning | `13. automatic installation is always shown disabled…` |
| Install later | `data-update-action="later"` → deferred state; panel `data-update-preview="deferred"` explains the staged candidate stays, consent expiry still applies, `Resume install preview` or `Preview again`; in-memory only | `19. Install later keeps…` |
| Rollback warning + explicit confirmation + refusal | Always-shown rollback warning ("restores the previous app and keeps live owner data… refused if the data schema changed… never automatic"); `Roll back…` → confirmation group with backup id; schema-change refusal (`incompatible_downgrade`) renders as blocked and keeps the backup; success restores installed facts | `11.`, `22.` |
| Last result / audit / errors | `Last result` panel (`data-update-outcome`, `data-update-consent-result`, candidate/version/backup/cause), fallback to newest audit entry, `Recent update activity` list from `status.audit.recent` with "newest N of M", adapter/exception errors in `role="alert"` (`data-update-error`) | `9.`, `10.`, `11.`, `20.`, `18.` |
| Escaped / theme-safe / accessible / keyboard | Every dynamic value passes `escapeHtml` (+ token redaction) in text and attribute contexts; CSS uses only v3 theme vars with neutral fallbacks (`var(--line, rgba(127,127,127,.3))`, `var(--muted, inherit)`, `var(--accent, currentColor)`, transparent surfaces) and existing `card setting-card`/`btn`/`badge` classes; labelled `section`, `h3/h4/h5`, `fieldset/legend`, native `type="button"`, `aria-busy`, `aria-pressed`, `aria-describedby`, `role=status`/`aria-live`, `role=alert`, `role=group`, sr-only "Passed/Blocked", visible focus; `Escape` cancels an open confirmation | `15. every dynamic string is escaped…`, `16. accessible structure…`, `1.`, `14.` |
| No secret token leak | `state.consent` is the only token holder; reducer strips the token out of `state.preview`; `renderUpdateCenter`/`selectUpdateCenter`/`stripSecrets`/`getPublicState()` never contain it; known token and any 64-hex value in free text (runtime messages, notes, errors, audit-derived text) are redacted; no `console.*` in the module | `14. consent token never leaks…`, `17.`, `22.` |
| Data adapters / params | `createUpdateCenterController({ adapters? , getStatus, checkNow, previewUpdate, applyUpdate, rollbackUpdate, setChannel, getActiveTasks, now, initialState })`; reducer `updateCenterReducer(state, event)`; all enable/disable decisions in `selectUpdateCenter(state, {now, activeTasks})` | `17.`, `18.`, `22.` |

---

## 2. API reference (`apps/local-runtime/src/updateCenter.js`)

The module has **zero imports** — no Node builtins, no network, no DOM, no timers, no storage, no logging. It is safe to serve to the browser as a single ES module. 34 named exports:

**Settings registry descriptors (compatible shape, NOT registered — `settingsRegistry.js` is out of scope):**
- `UPDATE_CENTER_SECTION` / `UPDATE_CENTER_SETTINGS_SECTION` — `{ id: 'updates-versions', title: 'Updates & Versions', description, aliases, keywords }`.
- `UPDATE_CENTER_SETTINGS_DEFINITIONS` — one `enum` setting `updates.channel` (`stable|beta|development`, default `stable`, `allowedScopes: ['owner']`, `status: 'proposed'`). There is deliberately **no automatic-install setting**.
- `UPDATE_CENTER_CHANNELS`, `UPDATE_CHANNEL_LABELS`, `UPDATE_CENTER_AUTO_INSTALL_SUPPORTED` (`false`).

**Pure helpers:** `escapeHtml`, `redactSecrets`, `formatBytes`, `formatTimestamp`, `toTimeMs`, `normalizeChangelog`, `normalizeStatus`, `normalizeCheckResult`, `normalizePreviewResult`, `normalizeAuditEntry`, `describeGate`, `describeBlocker`, `blockerKind`, `explainUpdateCode`, `applyConsentResult`, `consentResultLabel`, `buildLastResult`, `stripSecrets`, `channelLabel`.

**State machine:** `createUpdateCenterState(initial?)`, `updateCenterReducer(state, event)`, `handleUpdateCenterKey(state, key)`, `selectUpdateCenter(state, { now?, activeTasks? })`.
State shape: `{ status, statusAt, check, checkAt, preview, previewAt, consent:{token,expiresAt}|null, candidateId, activeTasks:int|null, activeTasksAt, confirm:'install'|'rollback'|null, deferred:boolean, rollback, rollbackAt, lastResult, error, notice, busy }`.

Reducer events: `action/begin {action}`, `action/error {action,error,at}`, `error/clear`, `notice/dismiss`, `status/loaded {result,at}`, `tasks/set {activeTasks,at}`, `confirm/set {value}`, `defer`, `resume`, `check/loaded {result,at}`, `preview/loaded {result,at}`, `apply/loaded {result,at}`, `rollback/loaded {result,at}`, `channel/loaded {result,at}`, `reset`.
Safety rules encoded in the reducer: `confirm/set` install requires a ready preview + consent; `confirm/set` rollback requires `status.backupId`; `apply/loaded` / `rollback/loaded` / `channel/loaded (changed)` / `status/loaded` with a changed revision or installId clear preview+consent; failed status refresh keeps previous status and sets `error`.

**Rendering:** `renderUpdateCenter(state, { now?, activeTasks?, id?='v3-updates-card', includeStyles?=true })` → `<section class="card setting-card update-center" id="v3-updates-card" tabindex="-1" data-update-center data-update-phase="idle|checking|previewing|available|ready|deferred|expired|blocked|installing|rolling-back|switching-channel|failed|error" aria-labelledby="…-title" aria-busy="…">…</section>`. `UPDATE_CENTER_STYLES` / `renderUpdateCenterStyles()` expose the scoped CSS (`includeStyles:false` when the host injects styles once). Unknown state shapes are tolerated; plain engine-shaped `{status, check, preview}` is accepted directly (token in `preview.consent` is redacted from view and HTML).

**Controller:** `createUpdateCenterController(options)` →
`getState()`, `getPublicState()` (token-free clone), `getView(extra?)`, `render(extra?)`, `subscribe(listener)` → unsubscribe, `refresh()`, `checkNow()`, `preview(candidateId?)`, `confirmInstall()`, `confirmRollback()`, `cancelConfirm()`, `installLater()`, `resumeInstall()`, `applyUpdate()`, `rollback(backupId?)`, `setChannel(channel)`, `setActiveTasks(n)`, `resolveActiveTasks()`, `handleKey(key)`, `perform(action, payload?)`, `dismissNotice()`, `clearError()`, `destroy()`.
`perform` accepts the DOM contract values: `refresh | check | preview ({candidateId}) | ask-install | apply | cancel-confirm | later | resume | ask-rollback | rollback ({backupId}) | channel ({channel})`.

**Adapter contract** (flat options or `options.adapters`; aliases in parentheses):

| Adapter | Called with | Expected result |
| --- | --- | --- |
| `getStatus` (`status`) | — | `getStatus()` shape (`ok, version, channel, dataSchemaVersion, revision, stagedCandidates, backupId, previousVersion, pendingConsent, audit{count,recent}, recovery?`) |
| `checkNow` (`check`, `checkForUpdate`) | `{ channel }` | `checkForUpdate()` shape + optional enrichment `notes`/`changelog`, `compatibility`, `releasedAt`, `manifest`/`candidate` object |
| `previewUpdate` (`preview`) | `{ candidateId, activeTasks? }` | `previewUpdate()` shape (`gates, blockers, estimate, backup, consent{required,token,expiresAt}, retryAfter?, recovery?`) |
| `applyUpdate` (`apply`) | `{ candidateId, consentToken, activeTasks }` | `applyUpdate()` shape (`ok, fromVersion, toVersion, backupId, dataPreserved, dataSchemaVersion, revision`, failure `code/cause/rolledBack/retryAfter`) |
| `rollbackUpdate` (`rollback`) | `{ backupId, confirm: true }` | `rollbackUpdate()` shape |
| `setChannel` (`channel`) | `{ channel }` | `setChannel()` shape (`ok, channel, changed, previousChannel, revision`) |
| `getActiveTasks` (`activeTasks`) | — | integer ≥ 0, or null/undefined when unknown (never assumes 0); an object `{activeTasks}` is also accepted |
| `now` (`nowMs`) | — | Date / epoch ms / ISO string (deterministic tests use a fixed clock) |

`getActiveTasks` absent → the controller falls back to `state.activeTasks` (set via `setActiveTasks(n)`); unknown stays `null`. A missing adapter rejects locally with `code: 'adapter_missing'` and is shown as a `role=alert` error; adapter exceptions become errors (no unhandled rejection, no guessed success). `applyUpdate()` is refused locally (no adapter call) before confirmation, when consent is expired (synthetic `consent_expired` result clears preview+consent), and when active tasks are unknown or >0 (error event; consent is kept because the engine token was never presented). Rollback requires `confirm: 'rollback'` state (set by `confirmRollback()`), then passes `confirm: true`.

---

## 3. DOM wiring contract (for v3-client integration)

All controls are native `<button type="button" data-update-action="…">` (no inline handlers; text is escaped). Payload attributes: `data-candidate` (preview) and `data-channel` (channel). Stable hooks for a host: `[data-update-center]`, `[data-update-action]`, `[data-update-phase]`, `[data-update-installed-version]`, `[data-update-available-version]`, `[data-update-size]`, `[data-update-compatibility]`, `[data-update-staged-list]`, `[data-update-preview="ready|blocked|expired|deferred"]`, `[data-update-consent="hidden|expired"]`, `[data-update-consent-result]`, `[data-update-confirm="install|rollback"]`, `[data-update-idle-state="idle|busy|unknown"]`, `[data-update-install-blocked]`, `[data-update-blocker]`, `[data-update-gate]`, `[data-update-outcome]`, `[data-update-error]`, `[data-update-audit]`, `[data-update-auto-install="disabled"]`, `[data-update-rollback-available]`, `[data-update-notice]`, `[data-update-recovery]`.

Suggested host glue (not yet added anywhere):

```js
import { createUpdateCenterController } from './updateCenter.js'; // served as /v3/updateCenter.js
let updateCenter; // one controller per browser session; create lazily

async function mountUpdatesCard(rootEl) {
  updateCenter ||= createUpdateCenterController({ /* adapters: fetch(...) wrappers, getActiveTasks */ });
  if (!updateCenter.__unsub) updateCenter.__unsub = updateCenter.subscribe(() => renderCurrentSettingsView());
  await updateCenter.refresh();
  rootEl.innerHTML = updateCenter.render({ activeTasks: /* verified probe or controller state */ undefined });
}

// event delegation on the Settings view (once)
viewEl.addEventListener('click', (event) => {
  const control = event.target.closest('[data-update-action]');
  if (!control) return;
  const action = control.dataset.updateAction;
  if (action === 'preview') updateCenter.perform('preview', { candidateId: control.dataset.candidate });
  else if (action === 'channel') updateCenter.perform('channel', { channel: control.dataset.channel });
  else updateCenter.perform(action);
});
viewEl.addEventListener('keydown', (event) => { if (updateCenter?.handleKey(event.key)) event.preventDefault(); });
```

After a re-render, restore focus to the equivalent `[data-update-action]` control (plus `data-channel`/`data-candidate`), or to `#v3-updates-card` when the triggering control is gone (e.g. confirmation confirmed). The module exports a `tabindex="-1"` section for that purpose.

---

## 4. Verification evidence

- `node --test apps/local-runtime/test/v64-update-center-ui.test.js` → **22 tests, 22 pass, 0 fail, 0 skipped** (~1.3 s; pure + controller + real engine).
- `node --test apps/local-runtime/test/v64-update-center-ui.test.js apps/local-runtime/test/v64-updates.test.js` → **40 tests, 40 pass, 0 fail** (existing update engine tests unchanged and green).
- `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js` → **413 tests, 413 pass, 0 fail, 0 skipped** (~149 s, exit 0).
- `node --check apps/local-runtime/src/updateCenter.js` and `node --check apps/local-runtime/test/v64-update-center-ui.test.js` → pass.
- `git status` after the code commit: only the three new files (no existing file modified).
- Test-only fixtures: real `scripts/shall-updates.mjs` temp-dir flow in test 22 (creates `mkdtemp` dirs, removes them in `t.after`), everything else is in-memory. No server, port, network, user data dir or installed app is touched.

Coverage map (22 tests):
1. purity/browser-safety static scan (no imports/process/fetch/DOM/timers/storage/logging) · 2. registry descriptor shape + no auto-install setting · 3. installed facts, channel buttons, status-missing fallback, busy/aria-busy · 4. candidate version/changelog/size/compatibility/staged + XSS escaping + "not reported" honesty · 5. ready preview gates/estimate/backup/consent hidden + raw-engine-state tolerance · 6. explicit install confirmation, idle gating (idle/busy/unknown), expiry boundary · 7. active-task/disk/schema blockers + failure-budget retryAfter · 8. failed/unavailable check codes (artifact_sha256_mismatch, no_change, downgrade_not_allowed, data_schema_incompatible, incompatible_current_version) · 9. apply failures + consent outcomes (expired/invalid), `apply_failed_rolled_back`, `rollback_failed` · 10. apply success updates facts/clears consent/shows consumed token · 11. rollback warning, explicit confirm, Escape, no-backup, refusal, success · 12. channel change clears preview/consent, no-op keeps, unknown channel, rejected change · 13. auto-install always disabled/no toggle + runtime `autoInstall:true` warning · 14. token never leaks (HTML/view/public state/error/notes/last result) + redaction helpers · 15. escaping in text & attribute contexts · 16. accessibility structure, native buttons, described controls, busy, Escape · 17. controller full flow with adapters + recorded call payloads + public snapshots + rollback + channel · 18. fail-closed controller: unknown/running tasks, expiry, missing adapters, non-ok status, thrown adapter · 19. install later/resume/expiry/deferred/status-revision invalidation/reset · 20. last result, audit list, errors, formatters · 21. normaliser/view logic · 22. real update-engine temp-dir flow: refresh → check → preview → confirm → apply → rollback → channel switch → blocked preview → idle → apply, with real consent token never rendered.

---

## 5. Integration notes for the Lead

1. **Serve the module.** `app.js` serves `settingsRegistry.js`/`experienceRoute.js` by reading the file and returning a route; do the same for the new file, e.g. `const V3_UPDATE_CENTER = readFileSync(new URL('./updateCenter.js', import.meta.url), 'utf8'); app.get('/v3/updateCenter.js', (c) => c.body(V3_UPDATE_CENTER, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));`. Then `import { createUpdateCenterController, ... } from './updateCenter.js'` from `v3-client.js` (its other relative module imports are served under `/v3/`).
2. **Mount in Settings.** Append `renderUpdateCenter(controller.getState(), { now: Date.now() })` (or `controller.render()`) into the Settings view. Its own root is already `class="card setting-card update-center"` with `id="v3-updates-card"`; don't wrap it in a second card. Keep one controller per client session and call `refresh()` when Settings opens (not on every render). No existing file is edited by this branch.
3. **HTTP/engine routes are still missing** (v64-updates.md says the engine is not wired). The lead must expose loopback routes (or in-process adapters) that call `getStatus`, `checkForUpdate`, `previewUpdate`, `applyUpdate`, `rollbackUpdate`, `setChannel` with the owner-selected `root`/`source`. Map results 1:1 (see table). Make responses `cache-control: no-store`; do not log request bodies (the apply request contains the consent token). The preview response must reach the controller without being embedded in HTML/logs.
4. **Enrich the check result.** `checkForUpdate()` returns `version, kind, manifestDigest, artifacts (count), totalBytes, staged, autoInstall` but **not** `notes` or `compatibility`. The adapter should merge manifest fields (`notes`, `compatibility`, `releasedAt`) into the check result (test 22 does exactly this) — otherwise the UI honestly renders "No changelog was provided…" and "Compatibility details were not reported…".
5. **`getActiveTasks` must be a real probe.** Wire the Cezar/task engine (or an explicitly verified owner-idle count) and return `null`/`undefined` when unknown. Never pass 0 by default. Preview/apply pass that count to the engine, which enforces its own gates.
6. **Settings registry descriptor.** `UPDATE_CENTER_SETTINGS_SECTION` + `UPDATE_CENTER_SETTINGS_DEFINITIONS` are shaped for `settingsRegistry.js` (valid enum options/default, owner-only, keywords/aliases, `status:'proposed'`, non-colliding lookup keys checked locally). The registry currently fixes `CANONICAL_SECTION_IDS` and validates section counts/titles; adding a `updates-versions` section requires editing that file — deliberately left to the lead. The card also works without a registry entry.
7. **Theme/styles.** CSS is inline by default (`includeStyles:true`) and scoped under `.update-center`; it uses only v3 variables (`--line`, `--muted`, `--accent`, `--danger` fallback) with neutral fallbacks, no hard-coded light/dark colours, `background:transparent`/`inherit`, and existing host classes (`card setting-card`, `btn`, `badge`, `muted small`). For a single style injection use `renderUpdateCenter(state, { includeStyles:false })` + `UPDATE_CENTER_STYLES` once.
8. **Escape/focus.** Attach the keydown handler while the card exists; `controller.handleKey('Escape')` returns true when it cancelled a confirmation (`confirm/set null`). Restore focus after re-render as described in §3.
9. **Do not claim D08 complete.** The engine is merged but this module is not browser-wired; live HTTP/host integration + real browser observation are still pending.

---

## 6. Limits / not claimed

- **Not mounted**: no `v3-client.js`/`app.js`/HTTP route/`settingsRegistry.js` edits (all out of scope); no live browser, screenshot, light/dark/Arabic/large-text matrix or keyboard-device test. The accessibility claims are markup/contract + pure-client tests only.
- **Host glue not exercised**: event delegation, focus restoration, style injection once, and the async refresh-on-Settings-open pattern are documented and unit-tested at the state/control level but not run in a real DOM.
- **Enriched candidate fields depend on the adapter**: changelog, compatibility range, `releasedAt` are not in the engine's `checkForUpdate` result. Without enrichment the UI says "not reported" rather than inventing facts.
- **Active-task count is supplied by the caller** (no Cezar probe in this module); unknown is blocked and never treated as 0.
- **Consent expiry is computed locally from `consent.expiresAt` and the injected `now`**; the engine remains authoritative for apply (it re-checks expiry, binding and single use). The controller clears its copy after any apply attempt, rollback, channel change or changed install revision.
- **Token protection is client-side**: the module never renders/logs/stringifies the token into views/public state and redacts known tokens and 64-hex text in messages. Transport logging, proxies, error reporting and persistence are outside this module — configure them with `no-store` and no-body logging.
- **In-memory "Install later"**: deferral does not persist across reload; the staged candidate stays in runtime state and the 15-minute consent TTL still applies (resume only offered while valid, otherwise "Preview again").
- **English only / UTC timestamps** (`YYYY-MM-DD HH:mm UTC`), like other detailed Settings copy; no i18n/RTL strings added (settingsRegistry/i18n out of scope).
- **Rollback UI availability follows `status.backupId`**; after a successful rollback this is null until another update creates a backup. The warning is shown even when rollback is unavailable. Cross-schema refusal is surfaced from the engine result, not enforced here.
- **No downloader, network fetch, auto-install or background scheduler** exists in this module (static test enforces no imports/process/fetch/timers/storage/logging).
- Full root `npm test` (all workspaces) was not run in this worktree; the complete `@shall/local-runtime` suite (413/413) plus the new and existing update tests (40/40) were run with this worktree's files.
