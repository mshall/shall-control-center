# V6.4 O03 — Diagnostics & safe repairs UI + live Chromium E2E (handoff)

**Worker:** `w92-repair-ui` · **Branch:** `swarm/v64-repair-ui`
**Worktree:** `.worktrees/worker-92-repair-ui` · **Base:** `fd86878`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-repair-ui`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT · FIXTURE_TESTED (16 static/VM tests) · LIVE_BROWSER_TESTED (real headless Chromium against a temp profile) on the swarm branch. Not merged, not pushed.

**Scope files (the commit contains exactly these):**

- `apps/local-runtime/src/v3-client.js` (modified — the only product code touched)
- `apps/local-runtime/src/v3-style.css` (modified — additive `.repair-*` rules)
- `apps/local-runtime/test/v64-repair-ui.test.js` (new — 16 static contract + real-source VM tests)
- `apps/local-runtime/test/v64-repair-live-e2e.test.js` (new — opt-in headless Chromium E2E)
- `reports/evidence/v64-repair-live-e2e-2026-12-22.json` (new — evidence from the final live run)
- `reports/screenshots/v64-repair-live-e2e-*.png` (7 new screenshots)
- `docs/implementation/workstreams/v64-repair-ui.md` (this handoff)

No `app.js`, repair planner/executor, auth, migrations, `package.json`/dependencies, other tests or other docs were changed. The existing read-only **Runtime diagnostics** panel, V5 **Diagnose Shall** health repairs, emergency controls, sidebar/topbar, and the 15-section settings search index remain intact.

---

## 1. What was added

### Reachability (no new sidebar item, no new Settings section)

- **Settings → Runtime diagnostics card** now has a second button, `Review safe repairs…`
  (`#v3-runtime-repairs`, click delegation `if (t.id === 'v3-runtime-repairs') { openRepairPanel(); return; }`).
  The original read-only button (`#v3-runtime-diagnostics` → `openRuntimeDiagnostics()`) and all its copy
  are unchanged.
- **Runtime diagnostics modal** has a new footer button `Review safe repairs…`
  (`#runtime-diagnostics-repairs`) that closes the read-only modal and opens the repair panel.
- **Command palette** has `Diagnostics & safe repairs — bounded preview` → `openRepairPanel()`.
- The diagnostics search keywords gained repair terms (safe preview, apply, backup, verification, audit,
  rotate, prune, fingerprint, confirmation). **No new `data-settings-section` was added**: the v65
  settings-search test that asserts 15 sections still passes unchanged.

### Panel contract (`repairUi` state + DOM ids)

The panel is a wide modal titled `Diagnostics & safe repairs`, surface `#v3-repair-surface`.
**Opening it sends only `GET /api/v1/repairs/audit?limit=10`.** It never previews and never applies
on open — the user has to click **Preview safe repairs**. There is no timer, poll or scheduler in
the repair surface.

| Step | User action | Request / behaviour |
|---|---|---|
| Preview | `#v3-repair-preview` | `POST /api/v1/repairs/preview` body `{}` (read-only). Render status, counts, full 64-hex fingerprint, bounded issues, blocked/refused reasons, manual guidance, actions, diagnostics/profile facts, execution bounds. |
| Review | `#v3-repair-review` (only when `plan.status === 'preview'`, ≥1 `needs-confirmation` mutation and `preview.fingerprint === plan.fingerprint` and the fingerprint matches `/^[0-9a-f]{64}$/`) | Opens the **explicit review** block `[data-repair-review="1"]`: exact action list, allow-listed kind + relative target, required backup flag, the full fingerprint, one checkbox `#v3-repair-ack`, a **disabled** `#v3-repair-apply` and `Back to preview`. |
| Apply | checkbox ticked → `#v3-repair-apply` | The only call is `post('/api/v1/repairs/apply', { planFingerprint: fp, confirm: true, confirmedBy: 'owner' })`. Only those three fields; `confirm` is the literal boolean `true`; `fp` is checked again immediately before posting. No auto-apply, no auto-retry, no client-supplied plan/path/action. |
| After apply | automatic read-only refresh | A fresh `POST /api/v1/repairs/preview` (preserving the apply report) and `GET /api/v1/repairs/audit?limit=10`. Preview then reflects the post-apply state. |
| Manual refresh | `#v3-repair-preview` / `#v3-repair-audit-refresh` | Real preview POST / audit GET. A manual preview refresh starts a new cycle and clears the previous apply report. |
| Close | `#v3-repair-close` | `closeModal()` and state reset; a late in-flight response never paints into a replaced/closed modal. |

### What the preview renders

- Status badge + planner `summary` + counts (issues, actions, needs confirmation, blocked, refused,
  manual, no-op) + full 64-hex **plan fingerprint** (`[data-repair-fingerprint="1"]`) + generated time.
- Bounded-plan counters from `plan.bounded` (actions, cleanup entries/bytes, log rotations) and an
  explicit `Truncated — blocked` badge when `bounded.truncated === true`.
- Redacted runtime diagnostics state (available/unavailable, overall, pass/warn/fail/untested) and
  redacted profile facts (DB migrations/ready/integrity, port/availability/conflict) in a details fold.
- **Issues**: code, known/unknown, outcome, reason, occurrences, action ids; bounded count disclosure.
- **Blocked / refused reasons**: both arrays, with friendly labels for the common allow-listed reason
  tokens plus the raw token in `<code>`.
- **Repair actions**: state badge, title, allow-listed `kind`, target as `root / relativePath`, reason,
  requirements, backup requirement/relative path, preconditions, steps, expected verification and
  rollback. Manual-guidance actions are a separate section `Manual guidance — never automatic (N)`
  with steps shown open.
- **Apply box**: explains why apply is/isn't offered (preview vs blocked/refused/manual/no-op) or
  renders the review block.

### What the apply report renders

- `Applied and verified` (only when `ok:true && outcome:'applied' && verified:true`), or
  `Partially applied — review each action and verification below`, or `Apply failed…`, or
  `Not applied` — the UI never upgrades a refusal.
- Plan fingerprint, `confirmedBy`, verified time, per-action state (`applied`/`failed`/`skipped`),
  target, optional backup copy, optional error code, and **every verification check** with Pass/Fail.
- **Backup attestation**: verified badge, fingerprint/verified time, each copy's kind, backup
  root + relative path, bytes, sha256 and verified flag; a note when no backup was needed.
- Inline audit record id/status/code/time, plus the separate **Audit trail** section (`GET
  /api/v1/repairs/audit?limit=10`, newest first, bounded count; `<details>` per record with
  fingerprint, counts, reasons and actions). Empty audit is honest: "No repair audit records yet".

### Redaction / escaping / failure honesty

- Everything dynamic goes through `esc()`; targets use a dedicated whitelist — only
  `dataDir|backupDir|runDir|logDir|cacheDir|tempDir` plus a safe relative path (no leading `/`,
  no `..` segment, no backslash/control chars) are shown. Anything else is **`Target withheld`**;
  malformed backup paths are **`Backup path withheld`**; the bad value is never echoed.
  Fingerprints/sha256 are only treated as valid when they match 64 lowercase hex.
- The UI never renders raw observations, log text, absolute paths or secrets. The API already
  redacts; the UI adds a second line of defence and shows only root-relative targets.
- Error handling: 403 → "Forbidden — only the runtime owner… Nothing was changed"; 401 → sign-in
  expired; 404/405/501 → "Safe repairs are not available in this runtime (HTTP n)"; 409 → conflict
  copy with the server's `code` + `HTTP 409` and never a success badge; 400/413 → invalid request;
  ≥500 → HTTP status with "Nothing is claimed about changes; re-preview to verify"; network →
  "Could not reach the local runtime". All show a safe server code when it matches a token shape
  and the safe `error` message as a short "Runtime response" detail.
- Preview error clears `repairUi.preview` (no stale plan/fingerprint/review survives a failed read);
  review/apply guards require a current preview status, eligible mutations, a valid fingerprint and
  the acknowledgement.

### CSS

Additive `.repair-*` section appended to `v3-style.css`: theme tokens only (no fixed hex, no url /
@import), `min-width:0` + `overflow-wrap:anywhere` for fingerprints/hashes/paths, flex-wrap rows, a
620px media rule. Layout was screenshotted at 1440×900 only; the 390px rules were not browser-verified
in this workstream.

---

## 2. Tests / evidence

All commands were run from the assigned worktree (Node v24.15.0, macOS; `playwright-core` resolves
from the root workspace install).

| Command | Result |
|---|---|
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-repair-ui.test.js` | **16 tests, 16 pass, 0 fail** (~0.15 s) |
| `SHALL_V64_REPAIR_E2E=1 node --test apps/local-runtime/test/v64-repair-live-e2e.test.js` | **1 test, 1 pass, 0 fail** (Chromium 161.0.8219.4, headless; ~3.5 s) |
| `node --test apps/local-runtime/test/v64-repair-live-e2e.test.js` (no env) | **1 skipped**, exit 0 (opt-in default) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v63-diagnostics-api.test.js apps/local-runtime/test/v65-rtl-settings-ui.test.js apps/local-runtime/test/v64-emergency-ui.test.js` | **23 tests, 23 pass, 0 fail** (existing diagnostics, Settings-search count and emergency UI kept) |
| `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js` | **665 tests, 657 pass, 0 fail, 8 skipped**, exit 0 — full local-runtime suite (includes the 15 static/VM repair UI tests that existed at that moment and the 1 skipped live E2E; 16 UI tests now exist after a final guard test was added) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-repair-ui.test.js` after the final edits | **16/16 pass** |
| `SHALL_V64_REPAIR_E2E=1 node --test apps/local-runtime/test/v64-repair-live-e2e.test.js` after the final edits | **1/1 pass** (evidence regenerated) |

### Opt-in live E2E

`apps/local-runtime/test/v64-repair-live-e2e.test.js` is skipped unless `SHALL_V64_REPAIR_E2E=1`.
It supports `SHALL_PLAYWRIGHT_CORE_PATH`, `SHALL_V64_REPAIR_E2E_SCREENSHOT_DIR`,
`SHALL_V64_REPAIR_E2E_EVIDENCE` and `SHALL_V64_REPAIR_E2E_SCREENSHOT_PREFIX`.

It runs a **real** `createApp` + `@hono/node-server` on `127.0.0.1:0` with all six `repairRoots`
under a fresh `mkdtemp` directory (data/backup/run/log/cache/temp are siblings), a **temp file**
SQLite owner DB, and temp-only fixtures: stale PID metadata (`pid` 424242), stale lock
(`pid` 424243), sparse >5 MiB `local-runtime.log`, 30-day-old cache file, 2-day-old temp file,
fresh cache/temp files, owner notes, owner credentials marker and a pre-existing owner backup.
`autoStartScheduler:false`, `proactiveScanIntervalMs:0`. All `SHALL_*` env is isolated. The only
seams are `createApp({ repairRoots, repairDiagnostics, repairIsPidAlive })` — the same seams used by
the w89 API tests: one synthetic allow-listed `port-conflict` diagnostic for manual guidance, and
`repairIsPidAlive: () => false`. No process is signalled. No owner profile/DB/port is touched.

Final live run (`reports/evidence/v64-repair-live-e2e-2026-12-22.json`, `ok:true`):

1. **Open** — Settings loads the existing diagnostics card + new repair button; clicking it sends
   only the audit GET. No preview/apply on open; no fixture changed; owner DB unchanged.
2. **Preview** — HTTP 200 `plan.status:'preview'`, `canApply:false`, full 64-hex fingerprint
   (seen `91076ba7…` → fresh `5d18e530…`), counts 5 `needs-confirmation` + 1 manual, kinds
   `manual-guidance`, `prune-cache`, `prune-temp`, `remove-stale-lock`, `remove-stale-pid`,
   `rotate-log`. UI shows all root/relative targets, full fingerprint, bounded counters, manual
   guidance steps, and never the temp absolute path or the owner credential marker. Preview left
   every fixture byte-identical and created no audit DB.
3. **Review / ack** — checkbox starts unchecked, Apply starts disabled, and becomes enabled only
   after checking. Screenshot captured.
4. **409 conflict** — the temp PID metadata fixture is rewritten externally to another dead PID
   (changes its idempotency key hence the fingerprint). Apply returns a real **409
   `repair/plan-stale`**; the UI shows HTTP 409 + code + conflict copy, never "Applied". No fixture
   was mutated by the refusal (only the audit DB is created with one `refused` record). The UI
   automatically requests a fresh preview with a new fingerprint; no auto-retry of apply.
5. **Fresh apply** — review + checkbox again, then HTTP **200 `outcome:'applied'`,
   `verified:true`**, 5 actions all `applied` with every verification check passed, 4 verified
   backup copies, audit id #2 `applied`. UI shows `Applied and verified`, every `Pass`, the backup
   attestation with relative paths/bytes/sha256, and the applied audit record.
6. **Filesystem postconditions** — stale PID + lock removed; source log gone; `local-runtime.log.1`
   has the exact original bytes/size; old cache + old temp pruned; fresh cache/temp untouched;
   owner notes/credentials and the pre-existing owner backup byte-identical; four backups under
   `backupDir/repairs/<12hex>/*.bak` hold the original bytes (PID backup holds the rewritten temp
   metadata) and match the attested sha256; the dedicated `repair-audit.sqlite` exists.
7. **Owner DB** — SHA-256 + byte size of the SQLite file **and WAL** equal the pre-preview baseline
   (`dbSha256 ed461a…`, 2,412,544 bytes, WAL hash of the empty file), migrations count unchanged
   (63). A WAL checkpoint was taken before preview only; `-shm` is excluded by design.
8. **Audit + refresh** — `GET /api/v1/repairs/audit?limit=10` returns total 2 newest-first:
   `applied / code:null / verified:true / 5 actions`, then `refused / repair/plan-stale`. UI
   "Refresh audit" (GET 200) and "Refresh preview" (POST 200) both work; after the fixes the fresh
   preview is `manual` (0 mutations; only the injected port-conflict manual guidance remains), not
   `no-op` — with zero diagnostics it would be `no-op`.
9. **Browser health** — 0 page errors, 0 request failures; the only repair HTTP error is the
   deliberate `409 POST /api/v1/repairs/apply`; only one expected 409 console entry.
   Pre-existing unrelated noise: opening the existing Settings view also does
   `GET /api/v1/updates/status`, which returns 503 because `SHALL_UPDATE_ROOT` is unset in this
   isolated temp profile (console entry `…503…`). It is recorded in the evidence and excluded
   from repair assertions — it is not caused by this workstream.

### Screenshots (all under `reports/screenshots/`)

- `v64-repair-live-e2e-preview.png`
- `v64-repair-live-e2e-preview-actions.png`
- `v64-repair-live-e2e-review.png`
- `v64-repair-live-e2e-stale-409.png`
- `v64-repair-live-e2e-applied.png`
- `v64-repair-live-e2e-applied-audit.png`
- `v64-repair-live-e2e-refreshed-manual.png`

### VM unit test coverage (`v64-repair-ui.test.js`)

Static contract: Settings/diagnostics/palette reachability, existing surfaces preserved, exactly 15
settings sections, only the three real repair routes, no timer/localStorage/console, fingerprint
+ confirm checks before the POST, allow-listed roots / withheld targets, escaping, theme-token CSS
with a 620px rule. VM (real `v3-client.js` source, mocked fetch boundary only): opening is
read-only and sends no preview/apply; preview renders status/issues/actions/manual guidance/bounds/
fingerprint/redaction; blocked/refused/truncated/unavailable diagnostics; review+checkbox gating
and exact apply body; invalid/short/mismatched fingerprints can never apply; success renders
verification/attestation/audit and the refreshed no-op preview; 409 conflict honest and recovers;
partial outcome never looks fully verified; 403/404/501/500/network; dangerous targets/absolute
paths/HTML payloads withheld or escaped; audit empty/unavailable/refresh/reopen reset; a late
response never paints over a closed/replaced modal.

---

## 3. Defects / observations / limits

**Defects found in the UI workstream:** none. `/tmp/w92-root-tests.log` notes are unrelated
environment drift (below), not UI defects.

Observations for the integrator (pre-existing planner behaviour, not changed here):

1. **Fingerprint scope for `rotate-log`:** appending bytes to an already-oversized log does **not**
   change the plan fingerprint — the planner's `rotate-log` idempotency key hashes the log name
   only, and preconditions enter the fingerprint as booleans. The executor re-observes before
   applying and archives the current bytes, so it is safe, but the w89 handoff sentence that the
   fingerprint covers "sizes, mtimes, bytes" is stronger than what a same-name log rewrite does.
   The live 409 test therefore rewrites the temp **PID metadata** to another dead PID (pid is part
   of the idempotency key) to get a genuinely new fingerprint. No code in this scope was changed
   to alter planner semantics.
2. **After-apply preview is `manual`, not `no-op`, in this fixture** because the injected
   port-conflict diagnostic stays manual-only. With no diagnostics it is a natural no-op (covered
   by the VM test and by the w89 API test).

Limits (deliberately not claimed):

- Headless Chromium **1440×900 only**; the new CSS has 620px rules but no 390px live-browser,
  physical-device, screen-reader or native-WKWebView pass.
- Auth in the live E2E is the unconfigured single-owner local mode. 403/401 and cross-owner
  behaviour are covered by the VM UI test (403) and the w89 API test, not by a configured-auth
  browser run.
- Diagnostics are the `createApp` seam: a **single synthetic allow-listed port-conflict check**
  supplies manual guidance. Filesystem observations, preview/apply/audit routes, the executor,
  backups, audit DB and browser are real. PID liveness is the seam returning false; no process is
  signalled or claimed healthy/dead in reality.
- Owner DB byte comparison is file + WAL SHA-256 after one pre-preview WAL checkpoint; SQLite
  `-shm` shared-memory bookkeeping is excluded.
- The UI does not retain applied reports after a manual "Refresh preview" (new cycle). Audit rows
  persist in the dedicated `dataDir/repair-audit.sqlite` (not the owner DB).
- Only the allow-listed plan target root names are displayable; if the planner/executor ever add
  another root, `repairTargetHtml` will withhold it until `REPAIR_UI_ROOTS` is extended.
- Two pre-existing, out-of-scope artifacts were observed and recorded in the evidence: the
  Settings `GET /api/v1/updates/status` 503 with `SHALL_UPDATE_ROOT` unset (see above) and the
  planner fingerprint scope note.
- **Workspace drift during verification (not caused by this workstream):** the lead merged
  `ef93928` (migration `0064_v64_resource_shares`) into the main checkout after the full
  local-runtime suite passed. Root `npm test` (default parallel workspace runner) then hit 14
  unrelated migration-fixture failures (2 in local-runtime: `health and readiness endpoints`,
  `V5 Diagnose Shall HTTP …`; the rest in `@shall/shall-backup`, `@shall/shall-product`,
  `@shall/shall-store`) because shared `node_modules` workspace symlinks resolve the main
  checkout's newer `@shall/shall-store` while this worktree's tests still expect the 0063 list.
  The repair tests are not among them. Re-run the suite after the branch is rebased/merged onto
  the new main.

---

## 4. Integration notes for Lead

1. Merge only the files above; no `app.js`/`repairPlanner.js`/`repairExecutor.js` changes are
   needed. The UI already matches the merged w89 request/response contract (`preview` body `{}`,
   `apply` `{planFingerprint, confirm:true, confirmedBy:'owner'}`, audit GET).
2. The repair entry is **inside the existing `data-settings-section="diagnostics"` card** and the
   diagnostics modal. Do **not** add a new `data-settings-section` for it unless the v65
   settings-search test's "15 existing sections" assertion is updated at the same time.
3. After merging with the new main (`0064_v64_resource_shares`), re-run
   `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js`; the two observed
   local-runtime migration-list failures should disappear when tests and shared package sources
   are on the same revision.
4. If the merge adds another settings/search section or rewrites the long settings/card lines,
   resolve by keeping both sides: the `v3-runtime-repairs` button and its click-delegation line
   must stay next to `v3-runtime-diagnostics`.
5. There is no UI switch to widen the allow-list: mutations remain exactly what the planner and
   executor allow (stale PID/lock removal, oversized `.log` rotation, expired cache/temp pruning,
   missing root directory creation plus manual guidance).
6. Repro commands are in the table in §2; the committed evidence was produced by the final
   `SHALL_V64_REPAIR_E2E=1` run and is named
   `reports/evidence/v64-repair-live-e2e-2026-12-22.json`.
