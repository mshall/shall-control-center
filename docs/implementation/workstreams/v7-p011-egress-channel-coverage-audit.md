# V7.1 P0-11 — independent egress channel coverage audit (SW-395 / R05)

**Status:** **AUDIT ONLY · FIXTURE_TESTED — no production source edits; findings recorded, not fixed.**
**Branch:** `swarm/v7-p011-egress-channel-coverage-audit` · **Base:** `18254db007178b21678059cdc17e04dced7ec2b6` · **Task:** SW-395 / P0-11 / R05
**Timeline tree:** `tree-5b69afa374319480` (assigned by the Lead)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** `docs/implementation/workstreams/v7-p011-egress-policy.md`, `v7-p011-egress-runtime.md`, `v7-execution-boundary-facade.md`, `v7-boundary-sink-coverage.md`, `v7-boundary-sink-remaining.md`, `v7-boundary-sink-remote.md`, `v7-model-runtime-boundary.md`, `v7-mobile-transport.md`, `v7-nightshift-execution.md`, `v7-schedule-executor.md`, plus the live bodies of `egressRuntime.js`, `boundarySinks.js`, `executionBoundaryFacade.js`, `app.js` and the affected packages at base `18254db`.

> **Evidence label:** FIXTURE_TESTED. Temp SQLite file through all 67 migrations + temp dataDir + temp git fixture repo + fixed clock + counted injected `executionRunner` / `globalThis.fetch` / webhook fetch. No real provider, network target, credential or owner data was used. This is not a production qualification, not MERGED, and it does not modify the six existing slices it audits.

## 1. Scope / method

Only three NEW files (no existing file edited):

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v7-p011-egress-channel-coverage-audit.test.js` | **NEW** — 7 independent temp-runtime tests (see §3). |
| `docs/implementation/workstreams/v7-p011-egress-channel-coverage-audit.md` | **NEW** — this audit. |
| `reports/evidence/v7-p011-egress-channel-coverage-audit-2026-12-23.json` | **NEW** — machine-readable channel matrix, findings, commands/results, limits. |

Flags under audit: `SHALL_V7_BOUNDARY_FACADE=1` (`createApp({ v7BoundaryFacade: true })`, which also turns egress enforcement on at `app.js:896`) and `SHALL_V7_EGRESS_ENFORCEMENT=1` (`v7EgressEnforcement: true`). All new tests enable **both** (`v7BoundaryFacade: true, v7EgressEnforcement: true`) unless stated.

Method: (1) read every network/process primitive reachable from the local runtime and classify it as content-carrying remote egress, identity/auth, local loopback, or local-only; (2) map each channel to the exact gate that runs immediately before the side effect; (3) map each to the existing test that proves it ON; (4) add independent runtime tests for the representative safe channels with counted injected sinks; (5) record everything a test does **not** prove as a finding/limit rather than claiming it.

A quick source audit of `apps/local-runtime/src` (excluding the served browser UI `v3-client.js`/`shell.js` and the phone PWA files) finds Node `fetch(`/`fetchImpl`/WebSocket/`node:http(s)` only in `app.js`, `server.js` (localhost cockpit start) and `egressRuntime.js` (the gate itself). Every `fetch`/`spawn` call site in `app.js` was inspected; `globalThis.fetch` inside `packages/shall-plugins`, `packages/shall-model-discovery`, `packages/shall-product/src/proactiveWebhook.js`, `packages/shall-execute/src/codingAgent.js`, `packages/shall-providers/src/discovery.js` and `packages/shall-inference` was traced to its runtime caller.

## 2. Channel inventory — what is outbound, and what tests prove with the flags ON

Legend: **COVERED** = a test with the flag(s) ON proves deny/quarantine/localOnly/approval before the immediate side effect with a counted sink; **PARTIAL** = structurally gated but a branch/test gap; **NOT REMOTE** = no outbound on this runtime path; **FINDING** = gap described in §4.

| # | Channel | Runtime boundary / destination | Status | Tests that prove it (flags ON) |
|---|---|---|---|---|
| 1 | Provider CLI — prompt dispatch (`execute`/`autonomous`) | `ExecutionService` runner = `v7Egress.wrapProviderCliRunner(defaultRunner)` inside `v7Egress.wrapExecutor(...)` (`app.js:916`); destination `provider_cli:<kind>`, region `SHALL_V7_EGRESS_REGION`, channel `dispatch` | **COVERED** | `v7-p011-egress-runtime` tests 1–2 (quarantine, confidential/high never, exact approval, retry, ledger); `v7-execution-boundary-facade` tests 3–7; `v7-boundary-independent-validation` dispatch/retry + no-secret tests; **new audit test 2** (both flags ON, zero injected runner, exact dispatch+retry approval) |
| 2 | Provider CLI — retry | same wrapper; channel is `retry` when persisted `attempts > 1` | **COVERED** | `v7-p011-egress-runtime` test 1; `v7-boundary-independent-validation`; **new audit test 2** (`retry` denies without approval, runs once with exact approval, ledger channel `retry`) |
| 3 | Provider CLI — direct execute (`POST /api/v1/execute/:workItemId`) | `v7Boundary.authorizeDirectExecute` + the same wrapped runner → egress final gate; destination `provider_cli:<kind>` | **COVERED** | `v7-execution-boundary-facade` test 3; `v7-boundary-independent-validation` direct-execute/confidential work-item test; `v7-boundary-d1-fix` |
| 4 | Plugin OAuth — connections `begin` / `callback` | `v7SinkGate` with `remote:true`, `destination = plugin_oauth:<provider>:origin-<sha16>` (`boundarySinks.boundarySinkPluginOAuthDestination`) → `boundary.attemptRemote(..., channel:'dispatch')` before the effect; `begin` returns no authorization URL on deny, `callback` runs provider verification only after allow | **COVERED** | `v7-boundary-sink-coverage` test 6 (quarantine → localOnly → confidential) and test 8 (full begin/callback/default/disconnect, verify hook called once); **new audit test 4** (plugin `begin` both flags ON: quarantine → localOnly → denial → exact approval → URL; zero global fetch) |
| 5 | Plugin **action** (local adapter `POST /api/v1/plugins/:id/action`) | `v7SinkGate` with `classification:'confidential'`, **`destination:{id:'local:plugin', locality:'local'}`** (`app.js:11919`); `boundarySinks.gate` calls `attemptRemote` only when `input.remote === true || destination.locality !== 'local'` (`boundarySinks.js:266,428`) | **FINDING F-01** — policy-gated, **not egress-gated** | `v7-boundary-sink-coverage` test 4 only proves a `deny` rule blocks the adapter executor (0 calls); test 2 proves a local `local:plugin` allow audit row. **No test puts an egress localOnly/quarantine policy in front of a network-producing plugin action.** |
| 6 | Plugin lifecycle (install/config/enable/disable/suspend/update/rollback/remove) | `v7SinkGate` local `local:plugin`, classification confidential; handlers are local SQLite/file only (no fetch/spawn in these routes) | **NOT REMOTE** (local policy gate) | `v7-boundary-sink-remaining` tests 2/4/5 (deny zero effect, allow audit); no egress path invoked |
| 7 | Proactive external webhook — `telemetry` channel | `ProactiveWebhookDeliverer.fetchImpl` → `v7Boundary.wrapWebhookFetch` (facade ON) → `v7Egress.wrapWebhookFetch` (`app.js:949-953`); destination `webhook` + `origin-<sha16>`, channel `telemetry` | **COVERED** | `v7-p011-egress-runtime` test 4 (high finding denied before real fetch, internal needs approval, exact approval → one fetch); `v7-boundary-independent-validation` telemetry test; **new audit test 3** (both flags ON: quarantine → localOnly → approval required → allow once, marker absent) |
| 8 | Model install — `POST /api/v1/models/install` | `v7SinkGate` `remote:true`, destination `model_registry:ollama` + origin, channel `tool_call`; gate runs before `spawn(ollama pull …)` at `app.js:11131` | **COVERED** | `v7-boundary-sink-remaining` test 8 (quarantine → declare → localOnly → allowlist → approval → spawn once, no job on deny); `v7-boundary-independent-validation` model-install test |
| 9 | Model install — `POST /api/v1/settings/models/install` | same `model_install` remote gate (`v7ModelRegistryDestination('ollama','https://registry.ollama.ai')`), channel `tool_call` | **COVERED** | `v7-boundary-independent-validation` "FIXED W353-D1 — curated `/settings/models/install` is gated" |
| 10 | Model discovery — `POST /api/v1/models/discover` (HuggingFace search) | `v7SinkGate` `remote:true`, destination `model_registry:huggingface`, channel `tool_call`, runs before `searchHuggingFace` fetch | **COVERED** | `v7-model-runtime-boundary` tests 5–6 (deny before fetch/ingest; quarantine → localOnly → approval → one fetch on allow); **new audit test 5** (both flags ON: quarantine + localOnly, zero global fetch) |
| 11 | Model runtime local — Ollama load/unload/sync, local `ollama run`, local chat | loopback `127.0.0.1:11434` or local spawn; destinations `local:model-runtime` / `local:ollama`; local model allowed under active enforcement | **NOT REMOTE** (local by design) | `v7-model-runtime-boundary` tests 1–4; `v7-boundary-sink-remaining` tests 2/9; `v7-p011-egress-runtime` test 2 (local `ask` completes under active enforcement) |
| 12 | Night Shift provider prompts | `materializeNightShiftPrompt` (`app.js:6908-…`) inserts an ordinary `prompt_runs` row with **`mode: 'ask'`** (`app.js:6937`); ask mode calls only local Ollama (`chatModelCall`) and says "no paid fallback was attempted"; no provider-CLI route | **NOT REMOTE (ask-mode local proven under EGRESS ON); no dedicated both-flags egress test** (F-03) | Existing Night Shift tests do not reach egress: `v7-boundary-independent-validation` & `v7-execution-boundary-facade` Night Shift tests block earlier at claim (`unattended_protection_missing`); `v7-nightshift-execution` uses an injected worker. **New audit test 6** statically pins `mode: 'ask'`; **new audit test 7** (EGRESS ON) drains a real materialized Night Shift prompt: `completed` via the injected local chat model (1 call), provider runner 0, ledger 0. |
| 13 | Schedule executor prompts | `materializeScheduledPrompt` (`app.js:6635-…`) inserts a `mode: 'ask'` prompt (`app.js:6653`); ask mode is local-Ollama-only; no provider CLI fallback | **NOT REMOTE (ask-mode local proven under EGRESS ON); no dedicated both-flags egress test** (F-03) | `v7-schedule-executor`/`v7-schedules-*` use an injected scheduler worker (bypasses the wrapped provider runner). **New audit test 6** statically pins `mode: 'ask'`; **new audit test 7** (EGRESS ON) lets the real `ScheduleExecutor` materialize and drain a due run: `completed` via the injected local chat model (1 call), provider runner 0, ledger 0. |
| 14 | Mobile remote transport (paired-phone HTTP) | `remoteMobile.js` / `v7RemoteRuntime.js`: inbound loopback/LAN HTTP server + SQLite journal; **no fetch/WebSocket/relay/push** (`audit test 6` scans the files). Phone PWA (`remote-mobile/app.js`, `sw.js`) fetches its own host only. Mobile inbox execute calls `POST /api/v1/prompts` with `x-shall-execution-boundary: mobile` → prompt admission + normal wrapped provider dispatch | **NOT REMOTE on the desktop**; egress final for a mobile-originated **execute** prompt not directly tested (F-04) | `v7-boundary-sink-remote` test 8 (inbox execute goes through prompt admission; deny blocks with no prompt); `v7-mobile-transport` (no relay/push; inbound only); prompt dispatch wrapper is generic (§1) |
| 15 | Update check — `POST /api/v1/updates/check` | reads only a local candidate directory under `SHALL_UPDATE_SOURCE_DIR` via `checkUpdatesNow` (`app.js:12966`); explicitly "no URL/download, no network path"; `updateCenter.js` has no fetch/HTTP URL | **NOT REMOTE** | `v7-boundary-sink-remaining` test 10 only gates apply/rollback/channel (`local:runtime`); **new audit test 6** static check (no fetch/HTTP/WebSocket in `updateCenter.js`) |
| 16 | Help | `helpRuntime.js`: local static bundle/search, `network: false` capability; no fetch/external search | **NO EXTERNAL CHANNEL** | `v10-h08-*` help tests; **new audit test 6** (no outbound primitive, `network:false`) |
| 17 | Telemetry (generic) | There is no analytics/OTel/Sentry/PostHog exporter in the runtime (grep of `apps/local-runtime/src` + wired packages). `EGRESS_OUTBOUND_CHANNELS.telemetry` is exercised by the proactive webhook above and the shared `attemptRemote` gate. Audit events/metrics stay in local SQLite. | **COVERED via webhook + shared gate; no other sink exists** | `v7-p011-egress-runtime` test 4; `v7-boundary-independent-validation` telemetry; **new audit test 1** (telemetry channel in the 8-channel matrix) + test 3 |
| 18 | Shared `attemptRemote` channels: `fallback`, `secondary_reviewer`, `file_preview`, `log`, plus `dispatch`/`retry`/`telemetry` | `v7Egress.attemptRemote` is the one shared final gate; **no production adapter call site exists** for fallback/secondary_reviewer/file_preview/log in this runtime | **GATE-LEVEL ONLY** (F-05) | `v7-p011-egress-runtime` test 4; `v7-boundary-independent-validation` fallback/telemetry/dispatch/retry test; **new audit test 1** exercises all 8 channels with unknown/localOnly/approval/confidential + counted sink |
| 19 | Auth/identity — Google OAuth token exchange + JWKS fetch; provider login CLI spawn | `exchangeGoogleAuthorizationCode` (`app.js:606-624`) fetches `tokenEndpoint`; `createJwksSignatureVerifier` (`app.js:627-…`) fetches `jwksUri`; `LoginSessions.start` (`integrations.js:113-…`) spawns provider login CLIs. None is wrapped by egress/facade and none is ledgered | **OUT OF P0-11 CONTENT SCOPE / UNGATED** (F-02) | Auth tests run against the gated loopback IdP only; no egress test covers these calls. They carry auth codes/keys, not prompt content. |
| 20 | Local tooling/UI outbound primitives | `shell.js`/`v3-client.js` browser code fetch same-origin `/api/*`; `server.js` fetches localhost cockpit; cockpit `spawn npm`, `spawn open`, `pkill`, `ollama list/run`, git status commands = local processes; `integrations.js` provider login spawn = identity (F-02) | **NOT CONTENT EGRESS** | Source inspection at base `18254db`; no claim of full OS-level network containment |

### 2.1 Boundary order (why the rows above are real final gates)

- Provider: `wrapExecutor` → `ExecutionService.dispatch` → wrapped runner → `evaluateProviderCli` → `recordOutbound` (digest over the **exact final prompt** the CLI would receive) → runner only when `allowed` (`egressRuntime.js:727-…`). It runs after provider/budget/context/directory gates.
- Remote sinks: `boundarySinks.gate` runs `authorizePromptSideEffect` first, then for `remote:true` calls `boundary.attemptRemote` (exact operation content/destination/channel) → sink only when both allow (`boundarySinks.js:428-…`).
- Webhook: `wrapWebhookFetch` evaluates the exact `init.body` + URL origin as `telemetry` immediately before `baseFetch`; deny returns `{status:403, ok:false}` and never calls fetch (`egressRuntime.js:955-…`).
- The pure policy default is `localOnly:true`, `allowedDestinations:[]`; unknown ranks above `highly_confidential` and quarantines every remote channel; confidential/highly_confidential deny remote regardless of policy or approval (verified again in audit test 1).

## 3. Independent test evidence (new file: 7 tests)

Run (worktree, Node v24.15.0):

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p011-egress-channel-coverage-audit.test.js
# tests 7 · pass 7 · fail 0 · cancelled 0 · skipped 0
```

Harness in every test: real `createApp` on a temp SQLite **file** through all **67 migrations**, temp `dataDir`, temp git fixture repo, fixed `v7Now` clock, `v7BoundaryFacade: true` + `v7EgressEnforcement: true`, `v7EgressRegion:'audit-region'`, injected `executionRunner` (counts), `codingModelCall` (counts), `globalThis.fetch` spy (counts) or webhook fetch stub. No real network/credential.

1. **All eight egress channels** — for every channel in `EGRESS_OUTBOUND_CHANNELS` (`dispatch`, `retry`, `fallback`, `secondary_reviewer`, `telemetry`, `file_preview`, `tool_call`, `log`): unknown → `quarantine_unknown_classification` (sink 0); declare internal → `deny_local_only_policy` (sink 0); exact destination allowlist without approval → `deny_approval_required`/`deny_approval_digest_mismatch` (sink 0); exact per-channel approval → `allow_remote_with_basis`, sink called exactly once; raise same operation to `confidential` → `deny_classification_remote_prohibited` even with the earlier approval (sink unchanged). 40 ledger entries, whitelisted keys only, no marker in ledger/state/audit.
2. **Provider CLI dispatch + retry, both flags ON** — real prompt worker (`execute` mode) is blocked **before** the injected `executionRunner` with `deny_local_only_policy`, `executionCalls=0`, `localCalls=0`, ledger `channel:'dispatch'`, destination `provider_cli:codex`; after exact allowlist, retry is `deny_approval_required`; exact dispatch+retry approval allows exactly one controlled run, ledger `allow` on `retry`; marker absent from ledger/state/audit/steps.
3. **Proactive webhook telemetry** — `runtime.v7Boundary.wrapWebhookFetch(countingStub)`: unknown → 403 quarantine (fetch 0); declare internal → localOnly (fetch 0); allow exact origin on `telemetry` → `deny_approval_required` (fetch 0); exact approval → status 204 and fetch called once, ledger `allow`, channel `telemetry`, no marker in ledger/state.
4. **Plugin OAuth begin** — real `POST /api/v1/plugins/connections/w395oauth/begin` with a synthetic flow: 403 `quarantine_unknown_classification` (no `authorizationUrl`) → declare internal → 403 `deny_local_only_policy` → exact allowlist → 403 `deny_approval_required` → exact approval → 200 with an `https://oauth.w395.invalid` authorization URL; ledger `allow`; **global fetch count 0** throughout.
5. **Model discovery** — `POST /api/v1/models/discover` with a counting `globalThis.fetch`: 403 `quarantine_unknown_classification` then (declared internal) 403 `deny_local_only_policy`; **HuggingFace fetch count 0**; ledger `channel:'tool_call'`, destination `model_registry:huggingface`.
6. **No-outbound channels + ask-mode proof** — static source assertions: `helpRuntime.js`, `updateCenter.js`, `remoteMobile.js`, `v7RemoteRuntime.js` contain no `fetch(`/XMLHttpRequest/WebSocket/node:http(s); help advertises `network:false`; `materializeScheduledPrompt` and `materializeNightShiftPrompt` slices contain `mode: 'ask'` and no `mode: 'execute'`; the ask-only branch contains "no paid fallback was attempted".

7. **Schedule + Night Shift ask-mode local proof (EGRESS ON, facade OFF)** — real `ScheduleService.tick` + `ScheduleExecutor.tick` materialize and run a due schedule prompt, and the real `NightShiftExecutor.materializePrompt` creates a Night Shift prompt; both are `mode:'ask'`, `completed` via the injected local chat model (2 local calls total), the injected provider runner is called **0** times, and **0** egress ledger entries are written. This proves these paths are local-only today (not remote provider channels); the both-flags ON Night Shift path is blocked earlier at claim (`unattended_protection_missing`) as existing tests show.

Adjacent existing suites re-run with the new file (§6) confirm the earlier implementation tests still pass on this base.

## 4. Findings (honest; not fixed in this audit)

### F-01 — **MEDIUM** — Plugin action is policy-gated but has no egress final decision, while allowed local adapters can reach the network

- `POST /api/v1/plugins/:id/action` calls `v7SinkGate` with `classification:'confidential'` and **`destination:{id:'local:plugin', locality:'local'}`** (`app.js:11919`). `boundarySinks.gate` only invokes `boundary.attemptRemote` for a remote destination / `remote:true` (`boundarySinks.js:266,428`). Therefore an egress `localOnly` policy, an unknown/quarantined source classification, or an egress allowlist/approval requirement **does not apply** to plugin actions and **no outbound ledger entry** is written.
- The route is limited to `LOCAL_IDS = ['git','playwright','sqlite','docker','kubernetes','blender','ollama']` (`packages/shall-plugins/src/adapters.js:16`). `packages/shall-plugins/src/local-adapters.js` includes the read-only Playwright action `run` ("Run approved browser check", line 983) whose request router allows `http:`/`https:` URLs whose origin is in `SHALL_PLUGIN_APPROVED_ORIGINS` (lines ~1039-1109), and other adapters spawn local binaries (`execFile` git/docker/kubectl/blender). A Playwright action approved by host env can therefore make a remote request via an adapter while the declared destination is `local:plugin`.
- What existing tests prove: a policy `deny` rule on `execute` blocks the adapter before its stub `execute` is called (`v7-boundary-sink-coverage` test 4: "plugin action → 403, adapter executor called zero times"); allow writes a content-free local audit row (test 2). No test applies an egress localOnly/quarantine/approval policy to a network-producing plugin action.
- Why it matters: P0-11's final outbound classification/destination decision is not applied to this side effect. Residual risk is bounded by the route's read-only local adapter allow-list, owner policy gate, and the approved-origins env allowlist, but the egress classification/destination/ledger claim does not hold for it.
- **Recommendation:** declare a remote destination for network-capable adapters and run `attemptRemote` with the exact URL/origin and payload before adapter execution (or gate the adapter's fetch/exec at its sink), then add tests mirroring audit test 1/4 for plugin action (quarantine → localOnly → approval → allow with a counted fetch stub).

### F-02 — **LOW / OUT-OF-SCOPE (identity)** — Auth and provider-login outbound calls are outside egress/facade and unledgered

- Google OAuth authorization-code exchange `fetch(tokenEndpoint)` (`app.js:606-624`) and JWKS `fetchImpl(jwksUri)` (`app.js:627-…`); provider login CLI spawns in `LoginSessions.start` (`integrations.js:113-…`). No `v7Egress`/`v7Boundary` wrapper and no ledger entry.
- These carry auth codes / public keys / interactive login output, not prompt/memory content, so they are outside P0-11's prompt-egress scope. They are recorded because they are real outbound-capable calls and should not be implied covered by any "all egress" claim.
- **Recommendation:** document as an explicit identity-channel exclusion, or wrap token/JWKS calls with a dedicated identity policy (not the prompt egress ledger).

### F-03 — **LOW / UNVERIFIED** — Night Shift and schedule prompts have no dedicated both-flags egress test; they are ask-mode local-only, not remote provider channels

- The real materializers insert `mode: 'ask'` prompts (`app.js:6653`, `app.js:6937`). Ask mode dispatches only to the local Ollama chat (`chatModelCall`) and explicitly never falls back to a paid provider ("No eligible local conversational model succeeded; no paid fallback was attempted"). They are therefore not remote provider channels in current code; the provider-CLI wrapper is not on their path.
- None of the existing night-shift/schedule tests prove an egress denial: `v7-nightshift-execution` injects a fake scheduler worker, and the facade/independent-validation Night Shift tests are blocked **earlier** at claim by `unattended_protection_missing`, before the egress final gate. `v7-schedule-executor` also uses an injected worker (bypassing the wrapped runner). New audit test 7 (EGRESS ON, facade OFF) now proves both paths run local ask-mode (`completed`, local model 1 call each, provider runner 0, ledger 0); there is still no both-flags-ON egress-final test for them because the facade claim blocks earlier.
- **Recommendation:** if routing later lets ask/schedule/Night Shift prompts use a provider CLI, route them through the same wrapped `ExecutionService` and add a flag-ON egress test; today record them as local-only (the new audit test 6 pins `mode: 'ask'`).

### F-04 — **LOW / UNVERIFIED** — A mobile-originated execute prompt's end-to-end egress final decision is not directly tested

- The mobile transport is inbound-only (no relay/push; `audit test 6` scans `remoteMobile.js`/`v7RemoteRuntime.js` for outbound primitives). A phone command is enqueued and an owner `command-inbox execute` calls in-process `POST /api/v1/prompts` with `x-shall-execution-boundary: mobile`; `v7-boundary-sink-remote` test 8 proves the prompt-admission boundary (default ask → policy action `read`) and that reject/ack are sink-gated.
- Because the inbox path forwards no metadata, the prompt's default mode is `ask` (local chat, not provider). If a future path materializes a mobile prompt in execute mode, the generic wrapped provider dispatch still applies, but no test covers that combination. The mobile transport itself has no outbound channel to gate.
- **Recommendation:** add an execute-mode mobile-origin prompt test if mobile inbox gains an execute/mode parameter.

### F-05 — **INFO** — Four channels are gate-level only (no production adapter calls them)

- `fallback`, `secondary_reviewer`, `file_preview`, `log` are exercised only through `v7Egress.attemptRemote` with an injected sink (`v7-p011-egress-runtime` test 4, `v7-boundary-independent-validation`, new audit test 1). No production runtime path emits content to those remote sinks; the egress runtime doc already says so. A future adapter must call `attemptRemote` (or `evaluateAndRecord`) before its sink; passing tests on the shared gate are not evidence that such a feature is wired.

### F-06 — **INFO** — Negative confirmations (not gaps)

- **Help** has no external search/network (`network:false`); **update check** is local-filesystem only (`SHALL_UPDATE_SOURCE_DIR`, no URL/download); **mobile transport** is inbound loopback/LAN HTTP with no relay/push; there is **no** analytics/OTel/Sentry/PostHog exporter in the runtime. `updateCenter.js`, `helpRuntime.js`, `remoteMobile.js`, `v7RemoteRuntime.js` contain no outbound fetch/socket primitive (audit test 6).
- Local-only loops (`127.0.0.1:11434` chat, loopback health probe, cockpit `http://localhost:5467`, browser same-origin `/api/*`) are not remote egress; the local model is intentionally allowed under active egress enforcement.

## 5. Limits / what is NOT claimed

1. **FIXTURE_TESTED only.** Temp SQLite/dataDir/git repo + injected sinks; no real provider, model, OAuth provider, network target, OS process spawn or owner data. No live qualification, no production privacy guarantee.
2. **Audit snapshot of base `18254db`.** Source checks (line refs, static test 6) describe this revision; future routing/adapters can change the inventory.
3. **Flags default OFF.** `SHALL_V7_BOUNDARY_FACADE` and `SHALL_V7_EGRESS_ENFORCEMENT` are opt-in; `createApp({ v7BoundaryFacade:true })` implies egress enforcement. Off means the legacy behaviour (existing tests still cover that).
4. **Classification is declared/metadata-derived**, not semantic; unlabelled sensitive text is `unknown` → quarantine only when the metadata view is used (with the facade the policy content view can supply `internal` — the pure `localOnly:true` default still blocks remote). This audit does not claim a semantic classifier.
5. **Egress approval semantics are pure-core, not consume-once** (execution-policy approvals are consume-once); digests are unkeyed SHA-256; state integrity is SHA-256, not a MAC (documented limits of the audited slices).
6. **Static source assertions** (test 6, audit inventory) use string matching of the current source; they are evidence of absence at this revision, not a sandbox/network-namespace proof. A dynamically constructed or obfuscated network call is out of scope.
7. **Not every HTTP route is in scope**: this audit covers the named channels and the outbound primitives found in the runtime; unrelated local-only writes, browser UI fetches and identity paths are listed only where they overlap.
8. No source edits; no fix for F-01..F-04 was made (audit-only scope). Findings are not merged/verified fixes.

## 6. Verification (this worktree, Node v24.15.0)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p011-egress-channel-coverage-audit.test.js` | **7 tests · 7 pass · 0 fail** (see §3) |
| Focused egress coverage set: new audit test + `v7-p011-egress-runtime` + `v7-boundary-sink-coverage` + `v7-boundary-sink-remaining` + `v7-model-runtime-boundary` + `v7-execution-boundary-facade` + `v7-boundary-independent-validation` + `v7-boundary-sink-remote` | **78 tests · 78 pass · 0 fail · 0 skipped · exit 0** |
| `TMPDIR=/tmp/w395-full-tmpdir npm test` (repo root, 26 workspaces) | **exit 0 · 3920 tests · 3857 pass · 0 fail · 63 skipped · 0 todo** — includes the 7 new audit tests |
| `npm run secret-scan` | **passed — 1708 tracked text files, 0 findings (exit 0)** |

> **Full-suite flake note:** the first `npm test` run (default shared `os.tmpdir()`) exited 1 with 2 failures only in the unrelated `v10-r03-synthetic-portfolio-rehearsal` cleanup assertion (`remainingSamePrefixEntries` 1 vs 0) — a concurrent same-prefix temp dir from another process on this machine. That file re-run alone passed **20/20**; a full rerun with a private `TMPDIR` passed **3920 tests / 3857 pass / 0 fail / 63 skipped / exit 0**. No v10-r03 source was modified. The full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored to HEAD (`git checkout`) before commit, so the commit contains only the 3 new files.

## 7. Follow-ups (for the Lead)

1. **F-01**: decide whether plugin action/Playwright (and other local adapters that spawn or fetch) need a remote egress destination; if yes, wire `attemptRemote` before adapter execution and add counted-sink tests.
2. Add an explicit identity-channel exclusion or gate for Google token/JWKS and provider-login spawns (F-02).
3. Add a flag-ON egress test for Night Shift/schedule IF they gain provider routing (F-03), and a mobile-origin execute prompt test if the inbox gains execute mode (F-04).
4. Keep the F-05 gate-only channels documented as gate-level coverage; do not count them as wired production sinks.
5. Rerun the focused suites + `npm test` + `npm run secret-scan` after any follow-up; do not claim P0-11 complete while F-01 is open.

---

*Created 2026-12-23 for SW-395/P0-11/R05. Evidence labels only; audit-only, not MERGED.*
