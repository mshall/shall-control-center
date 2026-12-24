# VANTHOR-DESKTOP-MOBILE-BRAND — desktop, mobile and PWA identity

**Status:** BUILT · FIXTURE_TESTED (local) · real Windows execution, paid signing/notarization, public hosting and browser PWA install flows UNVERIFIED
**Branch:** `swarm/vanthor-desktop-mobile-brand` from `ceec5232` (local-only; no push, PR, merge, fetch, network, credentials, Keychain, live data, deploy or spend)
**Scope:** owned packaging/native/browser-PWA identity surfaces; no canonical brand SVG/icon generation (w702), no runtime UI shell (w703), no root package/CLI identity (w704), no data migration (w705), no docs guide/README rebrand (w706), no brand guard/CI (w707).

## Result

The desktop wrapper, packaged macOS/Windows identity, installable web manifest, paired-device PWA and social metadata now present **Vanthor**. Technical identifiers, existing data/log paths, bundle/package IDs, OAuth/device-pairing identity and signing/update fields are preserved.

| Surface | Canonical value |
| --- | --- |
| Product display name | `Vanthor` |
| macOS channel display names | `Vanthor` / `Vanthor Dev` (plist `CFBundleDisplayName`, `CFBundleName`; window, menu, About, alerts, accessibility) |
| Windows channel display names | `Vanthor` / `Vanthor Dev` (`windows-channel.json` appName, visible cmd names, plan appName) plus `Vanthor Beta` accepted for the beta channel |
| Paired-device PWA | title/name `Vanthor Remote — paired device`; short name `Vanthor Remote` |
| Description | `Vanthor — The Unified AI Operating Platform` |
| Tagline | `Intelligence. Under Your Command.` |
| Approved colours | dark `#141614`, light `#F4F3EF` |
| Arabic product name | `فانثور` (reserved for localized surfaces; this slice adds no new localization copy) |

## What changed

### Browser PWA / social (`apps/local-runtime/src/app.js`)

- Exports `VANTHOR_IDENTITY`, `VANTHOR_ASSET_ROUTES` and `VANTHOR_COMPAT_ALIASES`; the route map mirrors the canonical repository path (`brand/vanthor/...` -> `/assets/vanthor/...`). Only the map key is used as a URL lookup; no request path reaches the filesystem.
- `/manifest.webmanifest`: `name`/`short_name` **Vanthor**, approved description + `tagline`, `id: "/"`, `lang: en`, `dir: ltr`, `background_color: #F4F3EF` (approved light canvas), `theme_color: #141614` (approved dark ink), and the six canonical `icon-*.png`, `maskable-*.png`, `apple-touch-icon-180.png`, `favicon-32.png` entries. No old brand or old `/assets/brand/*` icon URL remains in the new manifest.
- `/sw.js`: cache `vanthor-shell-v7-brand`; pre-caches only canonical `/assets/vanthor/...` icons (no `/icon.svg`, no `/assets/brand/*`). Activation evicts both `vanthor-shell-*` and the pre-rename `shall-shell-*` caches.
- New `/assets/vanthor/...` routes serve the approved masters byte-for-byte when `brand/vanthor` is present. Until that master lands, an interim compat source keeps the app usable; it is never an additional visual source once the canonical file exists. The social card has no pre-rename equivalent and simply 404s until w702 lands.
- Legacy icon URLs (`/assets/brand/icon-192.png`, `icon-512.png`, `icon-maskable-192/512.png`, `apple-touch-icon-180.png`, `favicon.ico`, `favicon-32.png` and the corresponding root icon routes) are registered **before** the branding route loop as compatibility aliases to the new Vanthor bytes (Hono first-match). `/icon.svg` and the SVG logo routes remain owned by `branding.js`, unchanged in this slice.
- New canonical asset routes and aliases are in the authenticated/static public-path allowlist.

### Paired-device PWA (`apps/local-runtime/src/remote-mobile/**`)

- `index.html`: `Vanthor Remote — paired device` title, `Vanthor Remote` application/apple title, approved description/tagline, light+dark `theme-color` media metas, canonical favicon.ico / favicon-32 / apple-touch-icon links, full Open Graph and `summary_large_image` Twitter tags with `/assets/vanthor/social/og-1200x630.png`, visible `Vanthor Remote` wordmark and `V` brand mark. CSP (`default-src 'self'`, no inline script) and the pairing form/route are unchanged.
- `manifest.webmanifest`: `id/start_url/scope` `/remote/`, `name: Vanthor Remote — paired device`, `short_name: Vanthor Remote`, description/tagline, approved colours (`#141614` dark-first matches the page's default dark scheme), four canonical PWA icons (`icon-192/512.png` any, `maskable-192/512.png` maskable).
- `sw.js`: cache `vanthor-remote-shell-v2`; activation evicts old `shall-remote-shell-*` and new caches; offline text says Vanthor Remote. It still never caches `/api/*` or fakes a receipt.
- `style.css`: approved `#141614` dark / `#F4F3EF` light canvases with neutral surface tokens derived around them; `app.js` header comment only.
- OG/social image URLs are root-relative because the local runtime has no public origin; a crawler resolves them against the page URL. No public exposure is claimed. The main `/v3` head tags (title/description/OG/Twitter/favicons/theme media) are implemented by w703 in `v3-shell.js` against the paths in this doc.

### macOS packaging (`packaging/macos/**`)

- `Shall Control Center.app/Contents/Info.plist`: `CFBundleDisplayName` and `CFBundleName` **Vanthor**; bundle id, executable, icon file, version/build, package type and `LSMinimumSystemVersion` unchanged.
- `Contents/Resources/Shall.icns`: approved `brand/vanthor/app-icons/macos/Vanthor.icns` bytes copied under the stable technical filename (sha256 `c2abfb624ba25fa9a6abc42ee5c3a123fe103d2645109fe61d6a25a9f852fc6c`). The legacy 53B derivative stays in `brand/shall-53B` for compatibility tests/rollback.
- `Contents/MacOS/Shall` launcher: visible messages/alert/`log_line`/stdout say Vanthor; the bundle-id check, executable check (`Shall`), `SHALL_*` config, `scripts/shall.mjs --profile-config` contract, stable launcher log dir and rollback-safe checks are unchanged.
- `native/ShallHost.swift`: window title, menu titles/items, About/Hide/Quit, menu-bar Open/Restart/Quit, tooltips/accessibility label, status button title, startup status, error/confirm alerts, project window titles, quick-chat copy, notification title and recovery copy say Vanthor. `acceptedHealthAppNames` accepts canonical `Vanthor`, `Vanthor Dev`, `Vanthor Beta` and the previous `Shall Control Center*` channel names only as upgrade fallback. Autosave names, log path, app-support data path, selectors/functions, icon resource name (`Shall`) and loopback health validation are unchanged.
- `README.md`: updated visible identity and documented the stable compatibility path. Claims remain scoped to what was verified.

### Windows portable packaging (`packaging/windows/**`)

- `launch.ps1`: visible error prefix/messages use Vanthor; health accepts `Vanthor*` and only as upgrade fallback `Shall Control Center*`; state dir `ShallControlCenter`, channel profile dirs, mutex `Local\ShallControlCenter-*`, argument contract, browser app-window and single-instance logic unchanged.
- `stop.ps1`: visible not-running/stopped/refusal/error messages use Vanthor; PID/command-line verification, state dir and graceful/forced stop logic unchanged.
- `launch.cmd` / `stop.cmd`: comments only (`Vanthor portable [stop] launcher`), placeholders preserved.
- `launcher-host.mjs`: `EXPECTED_APP_NAMES` = `{ stable: Vanthor, development: Vanthor Dev, beta: Vanthor Beta }`; `ACCEPTED_HEALTH_APP_NAMES` = canonical three plus `Shall Control Center` / `…Dev` / `…Beta` upgrade fallback; `LEGACY_CONFIG_APP_NAMES` allows an in-place-upgrade per-user `runtime-config.json` written by the old package for the same channel only; any unrelated name is still rejected. Single-instance, token, loopback, logging and shutdown code unchanged.
- `README.md`: Vanthor launcher/icon names, preserved `%LOCALAPPDATA%\ShallControlCenter\<profile>` data root, and remaining honest UNVERIFIED-real-Windows status.

### Packaging/channel scripts (Lead-approved expansion)

- `scripts/v64-package-helpers.mjs`: `CHANNELS` stable/development `appName` → `Vanthor` / `Vanthor Dev`; `volumeName` → `Vanthor` / `Vanthor Dev`; `dmgBaseName` → `Vanthor` / `Vanthor-Dev`. **`appFileName` remains `Shall Control Center.app` / `Shall Control Center Dev.app` and `hostLogDirName` remains `Shall Control Center` / `Shall Control Center Dev`** (Option 3-safe stable paths/logs). `hostSourceTransform` in the Development staged copy renames the visible Vanthor strings to Vanthor Dev (and the host log directory to the Dev directory), while leaving the canonical health allowlist and `acceptedHealthAppNames` check intact; Stable source is identity. Dev brand.js needle is `appName: 'Vanthor',` with an old literal fallback only while w703 is unmerged; the CLI health needle is still the w704 line's single old-name comparison. Package-info product and staging notice say Vanthor. Ad-hoc only, versions, signing fields, bundle IDs and bundle structure unchanged.
- `scripts/build-macos-native-host.sh`: native template plist display/name Vanthor; brand icon source `brand/vanthor/app-icons/macos/Vanthor.icns` (old 53B icon only as a transitional fallback); output bundle directory stays `Shall Control Center.app`, executable `ShallHost`, icon `Shall.icns`.
- `scripts/build-windows-portable.mjs`: `ICON_SOURCE_RELATIVE = brand/vanthor/app-icons/windows/Vanthor.ico` (legacy fallback constant/`LEGACY_ICON_SOURCE_RELATIVE` only until the master is present); notes/limits describe the Vanthor app icon; channel plan from the helper now yields `Vanthor.cmd`, `Stop Vanthor.cmd`, `Vanthor Dev.cmd`, `Vanthor.ico`, `Vanthor-<version>-windows-x64-portable.zip` and matching `windows-channel.json` appName. PE/ZIP/manifest verification stays; the manifest icon source accepts canonical or the documented legacy fallback.
- `scripts/build-brand-assets.mjs`: the legacy 53B derivative generator no longer overwrites the packaged template icon on build; `--check` now verifies the template `Shall.icns` equals the approved `brand/vanthor/app-icons/macos/Vanthor.icns` while still verifying its 21 legacy 53B derivatives. w702 owns the Vanthor generator (`scripts/branding/generate-brand-assets.mjs`), not this legacy script.

## Canonical asset contract (w702, commit `ae3e0c27`)

Public route = `/assets/` + the repository-relative `brand/...` path. Lead-agreed planned names were corrected to the committed w702 spelling (`maskable-192.png`, `maskable-512.png`).

| Canonical source | Public route | Consumer |
| --- | --- | --- |
| `brand/vanthor/app-icons/pwa/icon-192.png` | `/assets/vanthor/app-icons/pwa/icon-192.png` | main + remote manifests, main SW |
| `brand/vanthor/app-icons/pwa/icon-512.png` | `/assets/vanthor/app-icons/pwa/icon-512.png` | main + remote manifests, main SW |
| `brand/vanthor/app-icons/pwa/maskable-192.png` | `/assets/vanthor/app-icons/pwa/maskable-192.png` | main + remote manifests, main SW |
| `brand/vanthor/app-icons/pwa/maskable-512.png` | `/assets/vanthor/app-icons/pwa/maskable-512.png` | main + remote manifests, main SW |
| `brand/vanthor/app-icons/pwa/apple-touch-icon-180.png` | `/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png` | main + remote manifests, page link, main SW |
| `brand/vanthor/favicon/favicon.ico` | `/assets/vanthor/favicon/favicon.ico` | remote page link |
| `brand/vanthor/favicon/favicon-32.png` | `/assets/vanthor/favicon/favicon-32.png` | main + remote manifests, page link, main SW |
| `brand/vanthor/social/og-1200x630.png` | `/assets/vanthor/social/og-1200x630.png` | OG/Twitter image (`VANTHOR_IDENTITY.socialImage`) |
| `brand/vanthor/app-icons/macos/Vanthor.icns` | (not a browser route) | copied to `packaging/macos/Shall Control Center.app/Contents/Resources/Shall.icns` |
| `brand/vanthor/app-icons/windows/Vanthor.ico` | (not a browser route) | Windows builder `ICON_SOURCE_RELATIVE` |

w702's own `apps/local-runtime/test/vanthor-brand-assets.test.js` pins the geometry/hashes/sizes of these masters; this slice's test pins their runtime/PWA usage.

## Preserved compatibility exceptions (must not be renamed without a data migration)

| Preserved value | Reason |
| --- | --- |
| `com.shall.controlcenter.personal` / `com.shall.controlcenter.dev` bundle IDs; `CFBundlePackageType`, versions | signing, update feed, OAuth/account and device pairing identity |
| macOS bundle directory `Shall Control Center.app` (template and packaged `appFileName`; Dev keeps `Shall Control Center Dev.app`), executable `Contents/MacOS/Shall`, `CFBundleExecutable=Shall`, icon filename `Shall.icns` | existing installer/updater/packager/tests and installed bundle paths (Option 3-safe) |
| macOS launcher log dir `~/Library/Application Support/Shall Control Center/Logs`; native host log dir `~/Library/Logs/Shall Control Center` (Dev: `…Shall Control Center Dev`) | existing logs and channel separation remain readable |
| macOS state `~/Library/Application Support/shall-control-center` (+ `-dev`), Windows `%LOCALAPPDATA%\ShallControlCenter\<profile>` | existing user data/profiles, single-instance locks, Keychain channel profiles/`SHALL_*` env, `scripts/shall.mjs` contract, autosave names (`ShallControlCenterNativeHostWindow…`), internal Swift identifiers |
| Windows mutex `Local\ShallControlCenter-<channel>`; runtime-config file names/fields | single instance and in-place upgrades |
| old health names `Shall Control Center`, `Shall Control Center Dev`, `Shall Control Center Beta` in macOS `acceptedHealthAppNames` / Windows `ACCEPTED_HEALTH_APP_NAMES` and old `runtime-config.json` appName label (same channel only) | upgrade fallback for an already-running/pre-rename runtime; unrelated names are still rejected |
| pairing URI scheme `shall-remote://pair`; `/remote/` scope/routes, CSP, claim/device credential flow | device pairing identity and existing phones/bookmarks |
| `shall-shell-*` and `shall-remote-shell-*` cache prefixes (only as eviction filters) | old offline caches must be deleted |
| `/assets/brand/*` and root icon aliases -> canonical Vanthor icon routes; `/icon.svg` + SVG logo routes still from `branding.js` | old bookmarks/embeds keep working with the new brand; no duplicate SVG assets created here |
| update channels/signing/notarization/Developer ID settings | untouched; ad-hoc staging only, no paid signing, no deployment |

## Verification (local; 2026-12-25)

New focused test **`apps/local-runtime/test/vanthor-packaging-identity.test.js` — 7/7 PASS** (with the w702 masters present): identity/manifest values; route↔source mapping/bytes/compat aliases; main SW cache; remote PWA manifest/HTML/OG/SW; macOS plist/Swift/launcher + `plutil -lint`/`bash -n`/icns equality; Windows plan/health fallback/README/cmd/ps1; no legacy visible brand outside the allowlist.

Focused existing tests green on this branch with the w702 masters temporarily present: `branding` (brand/icon/template checks), `v63-installer` 11/11, `v63-native-host-static` 9/9, `v63-native-menubar` 9/9, `v64-native-notifications` 7/7, `v64-native-startup` 8/8, `v64-multiwindow` 8/8, `v65-native-dock-quickchat` 9/9, `v64-windows-package` 10/10 + 1 opt-in skip, `v64-win-icon` 4/4, `v7-mobile-transport` 5/5, `v10-r01-package-version-alignment` 7/7, `v10-help-package` 5/5. `v64-win-icon` now asserts the Vanthor ICO contract (7-size PNG-in-ICO, manifest/bytes, Obsidian/ivory pixels, builder source/README, template check) instead of the old 53B white tile.

After the allowed local verification merge in a **temporary detached worktree** (the slice commit + w702 `ae3e0c27` + w704 `782c0160` + w703 `d7ed0561`; merges were clean, no branch was moved, the worktree was removed afterwards), the same focused set passed, including `branding` 5/5 with w703's adopted logo assertions. In that merged tree: `v64-package` was 5/6 green; the only failure was the **pre-existing** help count (`pendingReviewArticles` 29 in the test vs 30 in `docs/help/shall-help.v1.json` at base). With only that single assertion temporarily adjusted inside the verification worktree (not committed), the full Dev + DMG test passed (Swift host compile, staging, DMG, bundled-Node start, health, `/v3`, manifest verify, DMG mount, relocation); the Stable staging test passed unchanged. `v64-channel-isolation` was 2 pass / 1 opt-in skip. `v64-stable-package-cold`'s GUI case is opt-in and was not launched.

Limits: real Windows x64 execution remains UNVERIFIED (only local Node/launcher-host tests and static checks); paid signing/notarization and public hosting are out of scope; no live Chromium/PWA install was run here (browser E2E tests skip without a browser). The macOS build was an ad-hoc staging build, not a Developer ID distribution claim.

## Residual integration items (outside this slice)

- **Merge order / pending other-owner pins:** this slice is verified together with w702 (`brand/vanthor` + icns bytes), w704 (`scripts/shall.mjs` displayName-aware health line) and w703 (`brand.js`/`v3-shell.js` title/OG/theme with `Vanthor`, `appName: 'Vanthor'`). On its own, `branding.test.js`'s adopted w703 logo assertion (`data-vanthor-logo`), the stable cold GUI title and v64-package/v64-channel-isolation final-name checks need those branches present. In the merged verification tree `app.test.js` still had 2 failing legacy assertions owned by w703/w704 (`shell renders with brand identity` expects old title text; `health and readiness endpoints` expects health.app `Shall Control Center`) — my PWA test inside that file passed.
- **w707 brand-guard allowlist:** the guard owner declined to add rows before this branch lands (their validator needs paths to exist on their tree; no line-range support). After merge the integrator must add reviewed exact-file allowlist entries (id/path/category/reason/owner/risk/migrationStrategy/reviewCondition) for files whose remaining legacy occurrences are all intentional compatibility — notably `packaging/macos/native/ShallHost.swift`, `packaging/macos/Shall Control Center.app/Contents/MacOS/Shall`, its `Info.plist`, `packaging/macos/README.md`, `packaging/windows/launch.ps1`, `packaging/windows/launcher-host.mjs`, `packaging/windows/stop.ps1`/`README.md`, `apps/local-runtime/src/remote-mobile/sw.js`, and this new test/doc. `app.js` still carries unrelated pre-existing legacy brand copy outside the PWA block (other workstreams); it cannot be whole-file allowlisted.
- **Out-of-scope scripts still showing old names (functional paths kept):** `scripts/install-macos-app.sh` installs to `~/Applications/Shall Control Center.app` (stable compatibility path) and has old wording in a die message; `scripts/package-macos-dmg.sh` usage text still lists the old channel names but uses plan fields dynamically; both need a follow-up by their owner. They were intentionally not edited in this slice.
- `v64-package.test.js` still has a pre-existing help-count drift (`pendingReviewArticles` 29 vs source 30) — not caused by this slice and left unchanged; `v64-icon-white.test.js` is a heavy legacy 53B pixel test (it hung >8 min here); only its template-ICNS expectation was updated to the Vanthor master.
- `docs/help` and other UI copy/localization are w706/w703 scope; `v3-shell.js` OG/title/favicons are w703's (delivered against this contract).
