# V10 P1-06 / SW-437 H05 — independent real-Chromium audit of canonical Plugin Health Center credential states

> **Status:** **BUILT · FIXTURE_TESTED · REAL_CHROMIUM_ROUTED_AUDIT · NOT MERGED / NOT PUSHED**
> **Task:** SW-437 / P1-06 / H05 · **Branch:** `swarm/v10-p106-plugin-health-canonical-browser-audit` · **Base:** `a6a21a987098b3baf429b830e72440805b19f80a`
> **Worktree:** `.worktrees/worker-437-plugin-ui-browser` · **Worker:** `w437-plugin-ui-browser`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64 · Chromium 161.0.8219.4 (headless, playwright-core)
> **Evidence:** `reports/evidence/v10-p106-plugin-health-canonical-browser-2026-12-23.json`
> **Labels:** BUILT · FIXTURE_TESTED · REAL_TEMP_RUNTIME_ROUTES · REAL_CHROMIUM_DOM · NEGATIVE_CONTROL_DETECTED

> **Headline:** an independent real-Chromium audit of the w424 fix confirms the live Plugin Health Center never shows **Verified** for expired, revoked, reauthentication-required or missing-expiry synthetic connections. The four bad-credential classes render **Authentication Expired** (`expired`, `reauth_required`, `revoked`) or **Unknown** (`credential_expiry_missing`), expose matching `data-plugin-health-canonical-state` / `data-plugin-health-reason` attributes, add precise **Access Revoked** / **Reauthentication Required** text labels, and leave the dated **5/40** catalog live-verified snapshot separate. Light/dark contrast, mobile 390px, Arabic RTL, target sizes, zero page errors and zero external network all pass across six real routes/loopback IdP connections.

**Independent audit only — no source edits and no existing test/doc/evidence edits.** Only new files were added (this doc, one new gated test, one new evidence JSON, six new screenshots).

## 1. Files

| File | Purpose |
| --- | --- |
| `apps/local-runtime/test/v10-p106-plugin-health-canonical-browser.test.js` | **NEW** — opt-in real-Chromium audit; skipped by default unless `SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER=1`. |
| `docs/implementation/workstreams/v10-p106-plugin-health-canonical-browser.md` | This handoff. |
| `reports/evidence/v10-p106-plugin-health-canonical-browser-2026-12-23.json` | **NEW** — machine-readable evidence written by the gated test (fixtures, route records, canonical oracle, DOM rows, a11y, negative control, errors, checks/findings). |
| `reports/screenshots/v10-p106-plugin-health-canonical-desktop-light.png` | Desktop 1440×900, light, full 40-row Health Center. |
| `reports/screenshots/v10-p106-plugin-health-canonical-desktop-expired-filter.png` | Desktop, state filter "Authentication Expired 3" (Gmail row). |
| `reports/screenshots/v10-p106-plugin-health-canonical-desktop-expired-filter-bottom.png` | Same filter scrolled: Slack **Authentication Expired + Reauthentication Required**, Linear **Authentication Expired + Access Revoked**. |
| `reports/screenshots/v10-p106-plugin-health-canonical-desktop-dark.png` | Desktop dark theme. |
| `reports/screenshots/v10-p106-plugin-health-canonical-mobile-390.png` | Mobile 390×844, LTR. |
| `reports/screenshots/v10-p106-plugin-health-canonical-mobile-rtl-390.png` | Mobile 390×844, Arabic RTL (`lang=ar dir=rtl`). |

**Untouched:** `apps/local-runtime/src/v3-client.js`, `packages/shall-product/src/pluginConnectionState.js`, `packages/shall-product/src/pluginHealth.js`, `app.js`, routes, manifests, lockfiles, catalog data, the w424 tests/docs/evidence, and every other tracked file.

## 2. Audit design — real temp runtime, real routes, synthetic connections

The gated test boots a throw-away `createApp` runtime (temp SQLite + temp dataDir + dynamic loopback port), the real owner auth gate and a loopback test IdP (`startLoopbackTestIdentityProvider`, `SHALL_TEST_ONLY_IDP=1`, `authTestIdp`). It then creates **six** connections via the **real `POST /api/v1/plugins/connections/:provider/begin` and `GET .../callback` routes** with an injected fixture verify hook and a memory vault (fixture identities and `w437-fixture-…` tokens only; no vendor network).

| Provider | How the connection record is produced | Expected canonical | Observed DOM row |
| --- | --- | --- | --- |
| `github` | real begin/callback; requested scopes, `expiresIn: 3600` | `verified` / `identity_verified` | **Verified** (`verified`) — identity fact, **not** live verified |
| `gitlab` | real begin/callback; granted only `flow.scopes.required` | `limited` / `missing_scopes` | **Limited Access** (`limited`) |
| `gmail` | real begin/callback; verify hook `expiresIn: 0` → runtime record `status Connected` with past `credentialExpiresAt` | `expired` / `credential_expired` | **Authentication Expired** (`expired`) — never Verified |
| `slack` | real begin/callback; memory-vault credential deleted, same temp runtime rebooted → real `reconcileWithVault` marks `Reconnect required` | `reauth_required` / `reconnect_required` | **Authentication Expired** + precise **Reauthentication Required**; canonical state `reauth_required` |
| `dropbox` | real begin/callback, then persisted connection metadata (`plugin-connections.json`, 0600) has `credentialExpiresAt=null`, same temp runtime rebooted through real hydrate; real `/api/v1/plugins/connections` serves it | `unknown` / `credential_expiry_missing` | **Unknown** (`unknown`) — never Verified |
| `linear` | real begin/callback, then persisted metadata has `status=Reconnect required`, `needsReconnect=true`, `credentialState=expired`, `errorCode=credential_revoked`, same temp runtime rebooted through real hydrate | `revoked` / `credential_revoked` | **Authentication Expired** + precise **Access Revoked**; canonical state `revoked` |

**Revoked / missing-expiry seeding provenance (limit, not a hidden mock).** The shipped connection lifecycle never emits a revocation marker and always writes a credential expiry on connect (the w424 doc records the same limit). The test therefore edits the runtime's own persisted, credential-free `plugin-connections.json` for `dropbox` and `linear` and reboots the same temp runtime through the real `hydrateState` / vault-reconcile path; the real connections route then serves those records. No route response is intercepted or mocked and Chromium only talks to real loopback routes (which its `response` listener proves: `/api/v1/plugins`, `/api/v1/plugins/adapters/status`, `/api/v1/plugins/catalog`, `/api/v1/plugins/connections` all returned 200).

The canonical oracle is the real `derivePluginConnectionState` module over the exact route records at an explicit `now`, plus the core `evaluatePluginHealth` report over the same real route payloads (`catalog`, `adapters/status`, `installed`, `connections`, `liveEvidence` receipts from the catalog snapshot). The browser row state, canonical-state attribute, reason attribute and label are compared with these oracles.

## 3. What the browser asserts

### 3.1 Canonical states, never Verified, honest labels

Observed DOM rows for the six synthetic connections (all 40 rows rendered, one `Verified` row — GitHub — and three `expired` rows):

| id | `data-plugin-health-state` | `data-plugin-health-canonical-state` | `data-plugin-health-reason` | state chip text | precise canonical label |
| --- | --- | --- | --- | --- | --- |
| gmail | `expired` | `expired` | `credential_expired` | Authentication Expired | — |
| slack | `expired` | `reauth_required` | `reconnect_required` | Authentication Expired | Reauthentication Required |
| linear | `expired` | `revoked` | `credential_revoked` | Authentication Expired | Access Revoked |
| dropbox | `unknown` | `unknown` | `credential_expiry_missing` | Unknown | — |

- All six canonical rows match `derivePluginConnectionState` (state, reason, state label, canonical label, live flag) with **zero violations**.
- `gmail`, `slack`, `linear`, `dropbox` never have state `verified`, canonical state `verified` or state chip text `Verified`.
- Only the six chosen connections carry non-empty canonical-state/reason markers; the other 34 rows carry empty markers.
- The real "Authentication Expired 3" state filter narrows to exactly `gmail`, `linear`, `slack`; the filtered rows keep the honest text labels (screenshot evidence above).
- Core evaluator parity: the **33 non-local** rows agree with `evaluatePluginHealth` on state, canonical state and reason (0 mismatches). The 7 local-adapter health rows are excluded from that cross-call comparison because the Node oracle probe and the browser probe are separate bounded live probes — in one observed run Docker answered in the browser but timed out in the Node probe at 2000 ms. Connection rows are compared with the same route records, not by re-probing.
- **Labels/icons not color-only:** all 40 rows carry a non-empty text state chip; revoked/reauth add a second precise text label; each row's `aria-labelledby` resolves to its `h3` name. **No state icon glyph is rendered** (`stateChipHasIcon=false` on every row) — meaning is carried by text plus the reason attributes, so colour is not the only channel.

### 3.2 5/40 dated live-verified badges stay separate

- Exactly **5** rows have `data-plugin-health-live="true"`: `docker, git, ollama, playwright, sqlite`; exactly **35** have `"false"`.
- Each live row's strong text is **`Live verified · 2026-12-21`** (the catalog `asOf`); non-live rows say **"not live verified"**.
- KPI cards show **`5/40` — "live verified by the catalog snapshot"** and **`35/40` — "configuration required by the catalog snapshot"**, and the counts note says `Independent checks: 5/40 live verified · 35/40 configuration required from the catalog snapshot (2026-12-21). A connected account or fixture never increases that count.`
- **All six connection rows are `data-plugin-health-live="false"`** — including `github` **Verified** (identity + valid expiry) is not live capability verification. Connection state never moves the snapshot count.
- The legend states Verified requires a valid future expiry at check time and a verified identity, and that expired/revoked/reauthentication-required/missing-expiry credentials never show Verified; it is separate from the catalog's live-verification column.

### 3.3 Accessibility: contrast, mobile, RTL, targets

| Check | Observed | Result |
| --- | --- | --- |
| Desktop light 1440×900 text contrast (WCAG AA, alpha-composited backgrounds) | 1278 direct-text samples, **0 failures** | pass |
| Desktop dark theme (`data-theme=dark`, reload) contrast | 1278 samples, **0 failures**; 41 headings | pass |
| Mobile 390×844 contrast | 1276 samples, **0 failures** | pass |
| Mobile 390×844 horizontal overflow | `doc.scrollWidth <= innerWidth+1`; health root rect `{left:12,right:378,width:366}`; no offenders | pass |
| Mobile 390×844 targets, 134 measured enabled controls | **0 under 24px** (WCAG 2.2 AA min); min width 69.4, min height 36, max height 40; **134/134 under 44px advisory** | pass (advisory noted) |
| Arabic RTL 390×844 (`lang=ar`, `dir=rtl`) | 40 rows, 1276 contrast samples 0 failures, 134 targets 0 under 24px, root rect `{left:12,right:378,width:366}`, no overflow, same canonical attrs/labels | pass |
| Accessible names | 0 nameless interactive controls in the health root (light/mobile/RTL) | pass |
| Headings | 41 visible headings inside the 40-row Health Center (h2 + 40 h3), each row article labelled by its heading | pass |

### 3.4 Errors, network, negative controls

- **console errors 0, page errors 0, responses ≥400 0, request failures 0, non-loopback requests 0.** The only origins contacted were the two loopback ports (`127.0.0.1:<runtime>`, `127.0.0.1:<IdP>`); a context route guard recorded + aborted every non-loopback URL (zero attempts).
- Real API routes returning 200 in the browser network log: `/api/v1/plugins`, `/api/v1/plugins/adapters/status`, `/api/v1/plugins/catalog`, `/api/v1/plugins/connections`.
- **Negative control (DOM mutation, restored):** temporarily changed the expired Gmail row's DOM to state `verified` / chip `Verified` / canonical state `verified` / reason `identity_verified`. The checker reported 5 violations, including `false_verified_claim:gmail:verified/verified/Verified`; after restoring the saved `outerHTML` there were **0** violations. The mutation persisted for only this calibration (then reloaded anyway for the theme pass).
- **Invalid-state negative control (pure):** `derivePluginConnectionState` on a record with `status: "not-a-real-status"` derives **`unknown` / `connection_status_unrecognized`**, never Verified.
- 40 rows rendered on all viewports; `data-plugin-health-wave` present on every row; the real catalog `asOf` is `2026-12-21` (catalog version 6.5.0).

## 4. Verification

| Command | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v10-p106-plugin-health-canonical-browser.test.js` (no gate) | **1 test, 0 pass, 0 fail, 1 skipped** — default opt-in skip confirmed. |
| `SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER=1 node --test --test-reporter=spec apps/local-runtime/test/v10-p106-plugin-health-canonical-browser.test.js` | **1 test, 1 pass, 0 fail** (~12 s), evidence JSON + 6 screenshots written. |
| `node --test apps/local-runtime/test/v10-p106-plugin-health-ui-canonical.test.js apps/local-runtime/test/v7-p106-plugin-health*.test.js` | **see §4.1** (w424 canonical fix tests + plugin-health cluster re-run untouched). |
| `npm test` | **see §4.1**. |
| `node scripts/secret-scan.mjs` | **see §4.1**. |
| `git diff --check` | clean (no whitespace errors). |

### 4.1 Full suite, plugin-health cluster, secret scan

| Run | Result |
| --- | --- |
| Default (ungated) new test | **1 test, 0 pass, 0 fail, 1 skipped**, exit 0 — opt-in skip confirmed. |
| Gated new test (final evidence run) | **1 test, 1 pass, 0 fail**, exit 0 (~12.5 s). |
| `node --test apps/local-runtime/test/v10-p106-plugin-health-ui-canonical.test.js apps/local-runtime/test/v7-p106-plugin-health*.test.js` | **66 tests, 65 pass, 0 fail, 1 skipped**, exit 0 (~58 s). The 1 skip is the w382 opt-in live e2e (`SHALL_V7_P106_PLUGIN_HEALTH_E2E` unset); the w424 canonical fix tests remain green. |
| `npm test` (26 workspaces) | **4218 tests, 4147 pass, 2 fail, 69 skipped**, exit 1. |
| `node scripts/secret-scan.mjs` | **passed: 1825 tracked text files, 0 findings** (includes the new untracked/staged text files; current tree only). |
| `git diff --check` | clean. |

**Full-suite failures (2) are pre-existing at base `a6a21a98` and unrelated to this audit:**

- `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` — *"main-generated evidence must be checked on that main branch"*: the committed manifest records `branch: main`, current branch is `swarm/v10-p106-plugin-health-canonical-browser-audit` (same failure recorded by w424 at its earlier base). No source/test from this audit is involved.
- `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` — stale source fingerprint for `apps/local-runtime/src/app.js`: evidence says 995342 bytes, actual 996449 bytes (the earlier w424 note had the same class: 994446 vs 995342). `git diff a6a21a98 -- apps/local-runtime/src/app.js` is **empty** — this audit did not touch `app.js`.

No plugin-health, connection, browser or new-test failure occurred in the full suite. The suite's known side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamp refresh) was restored with `git checkout --` before staging this audit's files. `evidence.verification` in the evidence JSON records the same results.

## 5. Findings

1. **F2 fix confirmed in a real browser (no new product defect).** Expired (`gmail`), reauthentication-required (`slack`), revoked (`linear`) and missing-expiry (`dropbox`) fixture connections never render as Verified in the live Plugin Health Center; the coarse row label, precise canonical label, canonical state/reason attributes and canonical oracle all agree.
2. **Live-verified snapshot separation holds.** 5/40 is dated `2026-12-21`, exactly the five local catalog ids, all six connection rows are not live verified, and no fixture connection increases the count.
3. **Advisory accessibility observation (not a WCAG 2.2 AA failure):** all 134 measured interactive controls at 390px are 36–40px high — above the 24px AA minimum but below the 44px advisory target. No controls are under 24px. There is no state icon glyph; state meaning is text-based (state chip + precise canonical label + reason attributes).
4. **No page errors and no external network** in any of the four page passes (desktop light, dark, mobile LTR, mobile RTL).
5. **Negative controls pass**: the canonical-row checker detects a deliberately lying "Verified" DOM mutation on the expired Gmail row (restored afterwards), and an invalid status derives Unknown rather than Verified.

## 6. Limits / follow-ups

- **Headless Chromium viewport emulation only** (1440×900 desktop light/dark, 390×844 mobile LTR/RTL). No physical phone, screen-reader or physical-keyboard pass is claimed.
- **Synthetic fixtures only**: loopback IdP, injected verify hook, memory vault (`w437-fixture-…` tokens), temp SQLite/dataDir. Connections are **not** live vendor integrations, no real credential/vendor network/owner data/paid API is touched.
- **Revoked and missing-expiry records come from the runtime's real persisted-metadata hydrate path** (`plugin-connections.json` + reboot), because the shipped lifecycle does not emit a revocation marker and always writes an expiry on connect. This is fixture evidence for the real browser/route/hydrate path, not a lifecycle-origin revocation event.
- **5/40 is the dated catalog snapshot** (`CATALOG_AS_OF = 2026-12-21`), not a fresh live measurement; it is unaffected by connections/fixtures by design.
- **The core-evaluator parity excludes the 7 local-adapter health rows** because the Node oracle probe and browser probe are separate bounded live probes (Docker 2000 ms timing differed once). The six connection rows use the same route records.
- **The browser client derives with the w424 `v3-client` mirror;** this audit checks its DOM output against the canonical `derivePluginConnectionState` module over the same records, it does not re-prove the mirror for every possible record combination (w424's differential parity suite does that).
- **The negative control is DOM-mutation-only calibration** of the checker, restored immediately; not a claim that production code can be mutated.
- Target-size 44px is an advisory best practice, not the WCAG 2.2 AA 24px requirement; the audit asserts 24px and records the 44px counts.
- Re-running the gated test overwrites the evidence JSON with new random connection ids/timestamps; it is a run record. `SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER_COMMIT=<sha>` overrides the recorded tested commit.

## 7. Handoff

- Branch `swarm/v10-p106-plugin-health-canonical-browser-audit`, base `a6a21a98`, worktree `.worktrees/worker-437-plugin-ui-browser`.
- New files only: this doc, `apps/local-runtime/test/v10-p106-plugin-health-canonical-browser.test.js`, the evidence JSON and six screenshots. No source edits.
- Re-run: `SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER=1 node --test --test-reporter=spec apps/local-runtime/test/v10-p106-plugin-health-canonical-browser.test.js` (default run skips the test).
- Optional env: `…_EVIDENCE=<path>`, `…_SCREENSHOT_DIR=<dir>`, `…_COMMIT=<sha>`, `SHALL_PLAYWRIGHT_CORE_PATH=<module dir>`.
- Lead: scoped commit only, no merge/rebase/push from the worker; see the final message for the commit SHA and §4.1 for full-suite/secret-scan results.
