# Shall Control Center V6.4 — Native macOS, Google sign-in and private user workspaces

**Status:** active program merged at integration `f5e00a6` (after CP-199), branch `maturation/safety-foundation-2026-12-21`. V6.4 supersedes the single-owner runtime assumption; compatible V2–V6.3 work, owner data and ongoing workers are preserved. Private paths/prompt text are excluded from this distributable summary.

## Priority order

1. **Google identity + verified principal/membership isolation** — genuine OIDC (authorization code + PKCE S256, state/nonce, server-side ID-token verification, stable subject mapping), revocable first-party sessions, no first-user-admin, no test bypass in release.
2. **Safe legacy owner migration** — backup/WAL, inventory, dry-run association report, independent local owner proof + explicit verified identity, transactional idempotent link, collision/interruption handling, rollback/audit; preserve original work; never claim by email in best-effort migration.
3. **Signed-out/signed-in profile experience** — neutral Sign in footer, welcome screen with official Sign in with Google, compact accessible profile menu first action Settings + direct gear/Cmd+,, Account & Login states (lock/switch/sign-out/re-auth/device management), no previous-account flash.
4. **Independent native macOS app + DMG / Stable vs Dev** — no source checkout or system Node dependency; isolated bundle IDs, profiles, ports, Keychain, logs, schedulers; local ad-hoc staging until distribution credentials exist.
5. **Lifecycle/background/restore** — cold Dock launch, warm focus/minimize/hide, close-keeps-background, Cmd+Q deliberate full stop, bounded recovery, actual login registration status, restored authorized state, Welcome Back.
6. **Safe updates/rollback** — local manifest/sha256 staged candidates, consent, backup/compatibility gate, failed migration rollback; no arbitrary executable swaps or automatic default installs.
7. **Productivity/diagnostics/emergency** — Quick Chat hotkey, Dock/menu popover, notifications, Finder/screenshots, multi-window/split, battery/resource profiles, offline/outbox, mobile identity, Diagnose & Repair, emergency stops, Settings IA.
8. **Verification** — all 30 V6.4 scenarios A01–A10, D01–D08, U01–U06, O01–O06 with real tests/observations; mock IdP cannot certify live Google sign-in.

## Verified baseline

- V6.3 native installed app at `~/Applications/Shall Control Center.app` (`ShallHost`, bundle id `com.shall.controlcenter.personal`), ad-hoc signature valid, active owner runtime on loopback 3995; old wrapper backup preserved. Actual full-quit → cold LaunchServices reopen observed once (`/v3` loaded, one runtime), but the actual pinned Dock target still remains the old Chrome app shortcut; owner manual re-pin required before claiming pinned-Dock cold click. No actual login-item real sign-in test.
- V6.3/V6.2 modules merged so far: runtime profile/single-runtime CLI, native host, safe installer, startup/recovery policy pure model, diagnostics evaluator + health dataProfile, explicit workspace targets, unified `/v3` navigation/workspace picker, prompt queue API, rich editor fallback, shortcut/settings registries, QR pairing relay wiring, Travel Mode pure engine. Many are pure modules not yet wired into host/auth/UI.
- Existing runtime still uses `bootstrap.owner` authorization; no verified Google principal/session isolation exists yet. No Google OAuth client/config (placeholders only); no paid services or real Google login claimed. Current installed app is prior native build; menu-bar/diagnostics API workers active at baseline.

## V6.4 workers (exclusive worktrees from `f5e00a6`)

| ID | Scope | Status |
|---|---|---|
| w42 | Google OIDC/PKCE/session identity core + test IdP helpers (new files only) | merged `6fc592f`/`adaa2af` via `a7506f7`; runtime/UI wiring w46/w47 active |
| w43 | accounts/identity/session migration `0062` + legacy migration planner/service (new files only) | merged `96afa64` via `b18d68e`/`0421a35`; no HTTP/UI/OIDC wiring |
| w44 | standalone Stable/Dev packaging + DMG staging (new scripts/tests only) | merged `b2b4ce1` via `919acb8`; packaged Stable GUI cold launch pending |
| w45 | safe local update staging/backup/rollback (new scripts/tests only) | merged `8280d5f` via `dab228b`; no HTTP/UI wiring |
| w40 | native menu-bar status integration (Swift, prior V6.3 task) | active |
| w41 | Diagnose Shall API/UI wiring (app.js/v3-client, prior V6.3 task) | active |

Lead integrates sequentially, applies shared app.js/v3-client/Swift wiring only after active owners finish, rebuilds/reinstalls actual app, and records honest evidence.

## Required end state

Fresh/signed-out launch exposes no work and offers Google sign-in; verified identity sees only owned/shared scope; second account cannot see owner data; legacy work migrates only through independent owner proof; profile menu exposes Settings/Account & Login; Stable app/DMG runs without checkout or system Node and isolates Dev; lifecycle/cold Dock, background, recovery, updates, diagnostics, productivity and emergency controls match the V6.4 sections. See `V6_4_ACCEPTANCE_REGISTER.md`.

Runtime auth w46 merged `d7390ee` via `7ee25aa` (CP-209); account UI w47 active. w44 packaging merged CP-208.

CP-214: combined live Chromium + runtime + loopback test IdP auth smoke passed: signed-out welcome had 1 Sign in with Google button, full start/callback/me signedIn=true principal org_owner, route /v3 canonical, 0 console errors; screenshot `reports/screenshots/v64-auth-live-test-idp.png`, evidence `reports/evidence/v64-auth-ui-live-idp-smoke-2026-12-21.json`. Test IdP only; real Google login still unverified.
