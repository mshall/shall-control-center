# VANTHOR-SECURITY-AUDIT — independent security audit of the Vanthor rebrand range

> **Status:** PASS_WITH_FINDINGS · FIXTURE_TESTED (18/18 independent tests) · local-only, independent findings report
> **Task:** VANTHOR-SECURITY-AUDIT (worker w723-security-audit) · Timeline tree `tree-5b69afa374319480` · task `vanthor-integration-validation`
> **Worktree/branch:** `.worktrees/worker-723-security-audit` · `swarm/vanthor-security-audit`
> **Subject:** pre-rebrand base `ceec52326149c96ffb39345fc14c515e673fa40d` → `origin/main` at assignment `5b545ebabad9eec435e2e1a1004b5deba920b3dd` (55 commits, 456 changed paths, 29,762 insertions / 2,130 deletions)
> **Date:** 2026-12-25 (Asia/Dubai)
> **Owned NEW files only:** this report, `reports/evidence/vanthor-security-audit/audit.json`, `apps/local-runtime/test/vanthor-rebrand-security-independent-audit.test.js`. No product source, existing test, pin, R01, ledger, workflow or allowlist was edited. No push/PR/merge/fetch/gh/Kiorly, network, credentials, Keychain, live data, deploy or spend; no full L4.
> **Fix follow-up (VANTHOR-VSA-FIXES, 2026-12-25):** VSA-F1, VSA-F2 and VSA-F3 are fixed on branch `swarm/vanthor-vsa-fixes` (base `070265cf`) — see §9. This addendum keeps the original independent audit text and `audit.json` at `5b545eba` intact.

## 1. Verdict

**PASS_WITH_FINDINGS — no blocking or high-severity defect found in the audited range.** Three low/informational findings are recorded below: one documentation-accuracy issue about the scope of migration secret exclusion (characterisation-tested), one code-inspection concurrency race in stale-lock reclaim, and one defence-in-depth observation about the generic env helper. None is an exploitable vulnerability in the wired product today; details and limits are in §4–§5.

The audit found no secret or credential in new docs, assets, evidence, screenshots, logs or tests; stable security/signing/device/OAuth/Keychain/bundle/DB/audit identifiers were not renamed by the diff; environment aliasing is restricted to the six documented CLI configuration suffixes and preserves canonical-empty precedence; migration is opt-in, explicit-path-only, read-only by default and refused all adversarial fixtures; SVG/route/PWA/CSP/SW changes preserve same-origin and inert-content boundaries; the lockfile adds no dependency; history still contains the base commit.

**Not claimed:** a clean strict legacy-brand guard (it was already non-clean and remains exit 1; §5), full npm/browser/L4 qualification, signed macOS/Windows package testing, Keychain/OAuth/device flows, or a migration against real user data. This is an independent findings report, **not a release GO**.

## 2. Method

- Verified cwd = `.worktrees/worker-723-security-audit`, branch `swarm/vanthor-security-audit`, HEAD `5b545eba…`; `origin/main` resolved to the same SHA at audit time; local `main` had separately advanced to `746928e1` (see §5) and was not used.
- Read the subject diff from `ceec5232…` to `5b545eba…` (456 paths: 184 added, 272 modified) and deep-read the security-relevant additions: `vanthorIdentity.js`, `vanthorDataCompat.js` (1,638 lines), the migration CLI portions of `scripts/shall.mjs`, app asset/PWA/SW/CSP routes, SVG renderer, generator/guard scripts, workflows, package/lock metadata.
- Built an **independent** test file (1,088 lines, 18 tests) with its own synthetic temp fixtures, source readers and command capture. It does not import the authors' test helpers and does not use the network or real environment. Tests read product source statically where `app.js` needs unavailable workspace dependencies.
- Ran the focused test, the legacy-brand guard, the secret scan, `git diff --check`, the deterministic brand generator check and supporting existing Vanthor suites (all commands in §6).

## 3. Control-by-control result

| # | Required check | Result | Evidence (independent test / source) |
|---|---|---|---|
| 1 | No secrets/credentials/tokens in new docs/assets/evidence/screenshots/logs/tests; synthetic markers only | **PASS** | `secret-scan.mjs` 0 findings; added-file type allowlist (no log/db/key/env types); new PNGs have no `tEXt`/`iTXt`/`zTXt` chunks, no `/Users/` bytes, no credential-shaped bytes; new text uses notable synthetic markers. Manual spot-check of settings-login and remote-device screenshots: "Not signed in", no live account/token; "Vanthor Synthetic Atlas" synthetic fixture. |
| 2 | Stable security/signing/device/OAuth/Keychain/bundle/DB/audit identifiers unchanged | **PASS** | 22 exception entries, 8 categories, required metadata; 36 spot-checked identifiers all present at base and head with **no occurrence drop** in `apps/packages/scripts/packaging` (fixed-string `git grep`). Bundle IDs, Keychain service prefix/namespace, OAuth env + callback routes, pairing state keys/claim domain, DB filename/schema/audit tables/actions, `SHALL_*` security env/header literals, profile keys inspected. No forbidden `VANTHOR_*` security alias in CLI source. |
| 3 | Env aliases only safe config vars; canonical-empty semantics | **PASS** | CLI has exactly six `resolveEnv(env, '…')` literal call sites: DATA_DIR, STATE_DIR, RUN_DIR, LOG_DIR, HOST, PROFILE_CONFIG. `resolveEnvCompat`/classify classifies TOKEN/SECRET/PASSPHRASE/KEYCHAIN/CHANNEL/PROFILE/OAuth selectors as never aliasable (canonical values ignored, values not in descriptors). Empty canonical values suppress legacy fallback for all six (`resolvePaths`, `resolveHost`, `resolveProfile`); canonical non-empty wins; prototype properties ignored. |
| 4 | Default data dir unchanged; no startup auto-migration | **PASS** | `brand.js` still resolves the pre-rebrand app-support directory (`SHALL_DATA_DIR` override + platform default); default is not switched to `vanthor`. `app.js`/`server.js` do not import or mention the migration helper; only `scripts/shall.mjs` calls it, and only the `migrate-data` branch. Helper default target is the new canonical path, but reaching it requires the explicit command. |
| 5 | Migration CLI: explicit abs source+target+`--yes` for apply; plan no writes; refusals; source preserved; permissions/journal/locking; non-secret JSON | **PASS with VSA-F1/F2** | Plan snapshotted whole temp tree unchanged; apply refused as usage without `--yes`, without both paths, relative/`~` paths, `--force`, unknown `--overwrite`, mixed/default paths, `--plan --apply`, `--yes` without apply. Refused equal roots/overlap/root target/missing source/symlink root/symlink entry/backslash traversal/file-target/symlink-target; foreign non-empty target code `ERR_TARGET_NOT_EMPTY` and untouched. Apply: bytes + mode + top dir 0700, journal 0600, lock released, source/mtime snapshot unchanged, idempotent already-migrated. Tampered plan recomputed id → `ERR_PLAN_INTEGRITY`; live lock → locked + untouched; symlink journal not followed; orphan staging conflict. JSON/journal never contain synthetic env or excluded-file values. |
| 6 | Branding SVG/route injection safety: exact approved geometry, currentColor, no scripts/external URLs | **PASS** | `VANTHOR_LOGO_GEOMETRY` matches `brand/vanthor/manifest.json` (symbol viewBox/rects/path, wordmark viewBox/stroke/paths/rect); canonical symbol SVG contains exact shapes and `currentColor`; all 24 SVGs use only `svg,title,g,rect,path`, only `#141614/#F4F3EF` or currentColor, only W3C/Android XML namespace URLs, no script/style/foreignObject/href/data/event handler/entity. Inline renderers escape `<script>`/quotes in caller titles and sanitise `className`; `layout` is enum-constrained. |
| 7 | CSP / service-worker cache scoped; legacy alias not SSRF/open redirect | **PASS** | Remote-shell CSP is self-only (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; … frame-ancestors 'none'`), no unsafe-inline/eval. Remote page has only an external `/remote/app.js` script and no inline handler. Remote SW ignores cross-origin, `/api/`, and non-`/remote` paths; cache deletion only its two shell prefixes. Main `/sw.js` skips `/api/`, caches only local `/manifest.webmanifest` + `/assets/vanthor/*`, deletes only old/new shell cache prefixes. All 15+ legacy aliases are static map entries to keys of the static asset route map; no request input reaches fs, no redirect/proxy/fetch was added. |
| 8 | PWA/manifest/OG only same-origin local assets | **PASS** | Remote manifest: id/start/scope `/remote/`, four `/assets/vanthor/…` icons whose real PNG dimensions match declared sizes (192/512; maskable 192/512). Remote page OG/Twitter image `/assets/vanthor/social/og-1200x630.png` exists at 1200×630; main shell metadata has only local paths (no `https?://`); main manifest icons all exist. All `VANTHOR_ASSET_ROUTES` sources exist under `brand/vanthor/` and are static image content-types; compat aliases target those routes. |
| 9 | Repo rename origin, manual-only workflows, no Actions triggered from operations | **PASS** | `origin` = `git@github.com:mshall/vanthor.git`; no `.github` file changed in the range; all four workflow `on:` blocks contain only `workflow_dispatch` (workflow-dispatch inputs only). Added production code has no `gh api/workflow/run`, dispatch API, `api.github.com`, `workflow_dispatch` or `git push`. No network/gh/fetch was run by this audit. |
| 10 | No new external dependency or lockfile surprise | **PASS** | Root package adds only `displayName`, `bin`, name/description; `dependencies`, `workspaces`, `engines` deep-equal base. After removing only the root/workspace `name` and added `bin` metadata, the **entire** 98-package lockfile deep-equals base. All seven changed package.json dependency/dev/optional/peer fields dead-equal base; no package.json added. |
| 11 | Supply-chain icon/generator deterministic, no binaries/scripts | **PASS** | Generator static scan: no network/DNS/http modules, no `fetch`, curl/wget, eval/new Function; no Date/random/time source; only `spawnSync('/usr/bin/sips')` and `spawnSync('/usr/bin/iconutil')`; URLs only XML namespaces. Manifest has no generatedAt/timestamp/ISO date, 124 files and all 124 sha256/bytes match; all brand files regular non-executable; no symlinks. Manual `node scripts/branding/generate-brand-assets.mjs --check` → "124 generated files + manifest.json match … (VANTHOR-1)" exit 0. |
| 12 | Git history not rewritten (base ancestry intact) | **PASS** | `git merge-base --is-ancestor ceec5232… 5b545eba…` exit 0, merge-base equals base; 55 commits in range; repository not shallow; `git replace -l` empty. Base and audited head commits exist. |

## 4. Findings

**Fix status after `VANTHOR-VSA-FIXES`:** all three findings below are addressed — see §9 for the changes and new regression evidence.

### VSA-F1 — Low — Migration "no secrets copied" wording is broader than the path-name denylist
- **Where:** [`apps/local-runtime/src/vanthorDataCompat.js`](../../../apps/local-runtime/src/vanthorDataCompat.js) line 38 (header bullet "no secrets are read, printed, copied…"); classification at lines 508–517; [`docs/implementation/workstreams/vanthor-data-compat.md`](vanthor-data-compat.md) line 18 ("secret-named entries are excluded before any read"). The CLI guide at line 94 is accurate ("secret-named files/directories").
- **Finding:** exclusion is by relative path matching the existing backup secret-path denylist only. A synthetic marker in an ordinary-named file (`ordinary-notes.txt`) is read, hashed and copied byte-for-byte into the target; a `.env` marker is excluded. The copied content is local-only and never appears in CLI JSON or journal metadata, but the module header's "no secrets are … copied" claim cannot hold for content-level secrets under other names (the source data directory itself, e.g. its DB, is expected to contain sensitive workspace data).
- **Evidence:** independent test `VSA-F1 migration secret exclusion is path-name based: a content marker in a non-denylisted file is copied locally` (passes as a characterisation test); no content scanning exists in `scanVanthorTree`.
- **Recommendation:** qualify the guarantee as **path-name based**. State that non-denylisted content is copied byte-for-byte to the local target and that operators must review/back up first. If content exclusion becomes required, add an explicit opt-in pre-stage scan rather than silently redacting files.
- **Exploitability:** none; local operator-only copy to a local target, no external disclosure. Not a reason to block the rebrand.

### VSA-F2 — Low — Stale-lock reclaim has a check-then-unlink race
- **Where:** [`apps/local-runtime/src/vanthorDataCompat.js`](../../../apps/local-runtime/src/vanthorDataCompat.js) lines 916–942, especially 936–938 (`process.kill(document.pid, 0)` then `unlinkSync(lockPath)`); exclusivity claim at [`docs/implementation/workstreams/vanthor-data-compat.md`](vanthor-data-compat.md) line 18.
- **Finding (code inspection, not reproduced):** after reading a stale lock document and proving its PID dead, the reclaimer unlinks the lock **by path** without confirming it is still the same inode. Two simultaneous reclaimers can both read the same stale document; A unlinks and recreates a fresh lock; B then unlinks A's fresh lock and opens its own lock. Both can believe they hold the exclusive lock and enter `runLocked` against the same staging/journal. Consequence is a mutual-exclusion invariant violation (possible interleaved journal/staging operations, failed apply); target/source overwrite protections remain in place. Requires a pre-existing stale lock plus two concurrent applies on the same target.
- **Recommendation:** claim the stale lock atomically (e.g. `rename` the candidate to a unique reclaimer path, verify the moved inode/payload, then unlink it), or re-`lstat` and compare `dev`/`ino` immediately before unlink. Keep the fail-closed path.
- **Testing:** concurrency/timing makes a deterministic test impractical in this audit; no flaky test was added. This finding is evidence-limited to source inspection.

### VSA-F3 — Info — Generic identity env helper has no built-in secret-suffix refusal; current wiring is safe
- **Where:** [`apps/local-runtime/src/vanthorIdentity.js`](../../../apps/local-runtime/src/vanthorIdentity.js) `envAliases`/`resolveEnv` (lines 101–155); six safe literal call sites in [`scripts/shall.mjs`](../../../scripts/shall.mjs) (97, 104, 110, 111, 141, 522).
- **Finding:** `vanthorIdentity.resolveEnv` and `envAliases` are generic and will alias any syntactically valid suffix; the secret-suffix classification lives only in the separate `vanthorDataCompat` module, which the CLI does not use. The requirement currently holds because the CLI passes only the six documented configuration suffixes (asserted statically) and no product source reads a canonical spelling of a security variable. A future call site could accidentally alias e.g. an API-token suffix without a guard.
- **Recommendation:** move the six-suffix allowlist (or the secret/stable-identity classifier) into `vanthorIdentity` so the generic helper cannot be misused; keep the current static test asserting exactly six call sites.
- **Exploitability:** none in the audited tree; defence-in-depth only.

## 5. Residual observations and limits (not defects introduced by this range)

- **Legacy-brand guard baseline is not clean, by design.** `node scripts/branding/check-legacy-branding.mjs --check --json` exits **1** with **1,037 unallowed findings in 264 files** (3,928 total; 2,891 allowlisted; 2,519 text files scanned; 200 allowlist entries, 0 errors, 0 expired, 0 unused, 0 allowlist errors) after this audit's files were staged. This is the documented incomplete-migration baseline (`vanthor-brand-guard.md`), not a new security regression; no broad allowlist was added and strict `--check` was not made blocking. The two new audit artifacts avoid adding retired-brand literals; the new test assembles its two unavoidable stable-identifier literals from parts.
- **Local branch pointers:** at audit time `refs/heads/main` was `746928e1` while `origin/main` (and the assigned subject) was `5b545eba`. No fetch was performed; all diff/test claims are pinned to `ceec5232…` → `5b545eba…`. After merging, this report remains scoped to that range.
- **Missing workspace links:** this worktree had no `node_modules`, and no install was performed (zero network/spend). Existing Vanthor tests that only need Node built-ins ran: 91 passed; `vanthor-packaging-identity.test.js` could not load because `@shall/shall-marketplace` was unresolved. The independent audit test therefore reads `app.js` statically instead of importing the Hono app. This environment limit is not a product failure and is not counted as a pass for that file.
- **Scope of testing:** temp-directory/deterministic tests + static source checks only. No browser run, no HTTP server integration, no real Keychain/OAuth/device pairing/signing/notarization/packaged app, no real data-dir migration, no full npm test, no L4, no network. `generate-brand-assets.mjs --check` calls the existing macOS `sips`/`iconutil` tools in a temp dir; nothing else was executed.
- **Parent-path symlinks:** migration checks the source/target/entries with `lstat` but not symlinked ancestor directories of an operator-supplied absolute path (path resolution itself is lexical). This is the standard operator-chosen-path model, not a privilege boundary; noted so "symlink refused" is not read as a realpath jail.
- **Recovery durability:** journal files are `fsync`ed and mode 0600; directory `fsync` after rename is not claimed. Not exercised under power loss.
- **Guard path list in tests:** the identifier count uses fixed-string `git grep` over `apps packages scripts packaging`; docs-only capital header alias `X-Shall-Api-Token` is separately asserted in `docs/guides/SECURITY_AND_PRIVACY.md` at base and head.

## 6. Verification runs (exact, in this worktree)

```text
node --test --test-concurrency=1 apps/local-runtime/test/vanthor-rebrand-security-independent-audit.test.js
  tests 18 · pass 18 · fail 0 · duration ~5.4–7.4 s across repeated runs

node --test apps/local-runtime/test/vanthor-data-cli.test.js apps/local-runtime/test/vanthor-brand-guard.test.js
  tests 13 · pass 13 · fail 0

node --test apps/local-runtime/test/vanthor-runtime-identity.test.js \
  apps/local-runtime/test/vanthor-data-compat.test.js \
  apps/local-runtime/test/vanthor-brand-assets.test.js \
  apps/local-runtime/test/vanthor-docs-identity.test.js \
  apps/local-runtime/test/vanthor-historical-allowlist.test.js \
  apps/local-runtime/test/vanthor-packaging-identity.test.js \
  apps/local-runtime/test/vanthor-ui-brand.test.js
  tests 79 · pass 78 · fail 1 (packaging-identity could not import the unresolved workspace package @shall/shall-marketplace — environment, not a product failure)

node scripts/branding/generate-brand-assets.mjs --check
  exit 0 · "VANTHOR brand assets OK: 124 generated files + manifest.json match the deterministic rebuild (VANTHOR-1)."

node scripts/secret-scan.mjs
  exit 0 · "secret scan passed: 2520 tracked text files, 0 findings (current tree only)"

node scripts/branding/check-legacy-branding.mjs --check --json
  exit 1 (documented non-clean baseline; see §5 and reports/evidence/vanthor-security-audit/audit.json)

git diff --check ceec5232..HEAD
  exit 0 · no whitespace errors
```

The exact command outputs, hashes, counters and test names are in [`reports/evidence/vanthor-security-audit/audit.json`](../../../reports/evidence/vanthor-security-audit/audit.json).

## 7. Deliverables

- Independent test: [`apps/local-runtime/test/vanthor-rebrand-security-independent-audit.test.js`](../../../apps/local-runtime/test/vanthor-rebrand-security-independent-audit.test.js) (18 tests).
- Machine evidence: [`reports/evidence/vanthor-security-audit/audit.json`](../../../reports/evidence/vanthor-security-audit/audit.json).
- This findings report.

**Status label:** BUILT + FIXTURE_TESTED, independent findings report only; **not merged, not pushed, not released, no full L4, no production qualification**.

## 8. Follow-up — L4 clean-container origin handling (same task, 2026-12-25)

The first real L4 local clean-container run failed the `audit subject` test's
original origin assertion because the L4 pipeline creates a disposable
`git clone --no-hardlinks --no-checkout` into a temp directory, whose
`remote.origin.url` is the **local checkout path** (`/tmp/.../src`), not the
GitHub URL. The failure was a test-environment assumption, not a product or
history finding; ancestry, history and all security assertions were unchanged.

The single `audit subject` test now accepts either:

- a GitHub origin, which must still be the renamed repository
  `mshall/vanthor.git`; or
- an **absolute local-path** origin only when the checkout is the validated
  L4 clean-clone contract: current branch is exactly `l4-candidate` (the
  pipeline's non-detached clean checkout branch) and `HEAD` descends from the
  audited head `5b545eba…`. An ordinary working checkout with a local path
  origin, a non-local non-GitHub URL, or a non-`l4-candidate` branch still
  fails the assertion.

No other test, product source, pin, R01 or ledger file was changed. Revalidated
on the synced lead head `1a6c8272652343365d14342575045cc247696691` in the normal
worktree (GitHub origin) **and** in a disposable local clone whose origin is a
temp path on branch `l4-candidate` at that SHA: 18/18 tests pass in both.
The original evidence JSON intentionally keeps the original audit's GitHub
`originUrl` observation; this addendum records the L4 local-origin handle.

## 9. Follow-up — VANTHOR-VSA-FIXES (branch `swarm/vanthor-vsa-fixes`, base `070265cf`, 2026-12-25)

All three findings are fixed locally on top of the audited tree. The original
finding text in §4 and `reports/evidence/vanthor-security-audit/audit.json`
remain the independent audit record at `5b545eba` (not edited). No push, PR,
merge, fetch, network, credentials, live data, deploy or full L4.

| Finding | Fix | Regression evidence |
| --- | --- | --- |
| **VSA-F1** Low — migration "no secrets copied" wording | Source comments in `apps/local-runtime/src/vanthorDataCompat.js` (module header, `classifyCompatPath`/`scanVanthorTree`, `executeVanthorDataMigration` JSDoc) and the data-compat/data-CLI docs now state that exclusion is **relative path name only** via the existing shall-backup secret-path denylist — not content scanning. They state explicitly that the source is preserved (never deleted), that non-denylisted files are read, hashed and copied byte-for-byte into the local target even when their content looks secret, and that plan/result/journal carry metadata only (never file bytes or env values). No behaviour change; the VSA-F1 characterisation test is unchanged. | `vanthor-data-compat.test.js` 33/33, independent audit test 18/18 (VSA-F1 test unchanged). |
| **VSA-F2** Low — stale-lock check-then-unlink TOCTOU | `acquireLock` still creates the lock atomically with `openSync(..., 'wx', 0o600)` + `chmod 0o600`. Stale reclaim now requires the exclusive sibling guard `<lock>.reclaim` (created `wx`, 0600). Under the guard the lock is re-observed; `lstat` dev+ino are compared **immediately before the single unlink** of the exact stale inode; then the normal `wx` creation is retried. A second reclaimer that loses the guard race returns `locked`/`ERR_MIGRATION_LOCKED`; if it gets the guard after release, it re-observes the winner's fresh live lock (or races the atomic `wx`) and never unlinks a live lock. The guard is removed in `finally`; a crashed reclaimer's leftover guard is fail-closed. `hooks.beforeLockReclaim` is a test-only stale-observation barrier point. | New deterministic child-process race test: 3 reclaimers held at a filesystem barrier inside `beforeLockReclaim` after all observed the same stale lock → exactly 1 `migrated`, 2 `locked`/`ERR_MIGRATION_LOCKED`, exactly 1 `enter` event, lock mode 0600, no guard left, target manifest verified. Second test: replacing the stale lock with a fresh live lock before the guard is taken → `locked`, fresh lock bytes/inode untouched, no target; an existing guard blocks reclaim and is not deleted by the loser, and reclaim succeeds after removal. |
| **VSA-F3** Info — generic env helper has no built-in secret-suffix refusal | `vanthorIdentity.js` now exports the frozen `SAFE_ENV_ALIAS_SUFFIXES` allowlist (exactly DATA_DIR, STATE_DIR, RUN_DIR, LOG_DIR, HOST, PROFILE_CONFIG), `STABLE_IDENTITY_ENV_SUFFIXES`, `isSecretEnvSuffix` and `classifyEnvSuffix`. `envAliases` is **default-deny**: any suffix outside the allowlist (all secret-like names such as API_TOKEN / PASSWORD / SECRET / PASSPHRASE / TOKEN / KEY, all stable-identity selectors KEYCHAIN_CHANNEL / PROFILE_NAME / CHANNEL / GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI, and unlisted names such as PORT) throws `TypeError` before any env object/value is read; `resolveEnv`/`resolveEnvEntry` go through `envAliases`. The six CLI call sites are unchanged. `vanthorDataCompat` now imports the same stable-identity list and classifier (single definition) while keeping its own no-prefix validation and aliasable contract. | `vanthor-runtime-identity.test.js` 14/14 (+1 default-deny test: allowlist exact, all secret-like/stable-identity/unlisted refused, Proxy proves 0 env reads); `vanthor-data-compat.test.js` +1 cross-module classification consistency test; CLI env tests unchanged and pass. |

**Verification in this worktree (local, temp fixtures only).**

- `node --test apps/local-runtime/test/vanthor-data-compat.test.js` → 33 tests / 33 pass (was 30: +2 concurrent-stale-reclaim tests, +1 shared-classifier consistency test).
- `node --test apps/local-runtime/test/vanthor-runtime-identity.test.js` → 14 / 14 pass (+1 default-deny allowlist test).
- `node --test apps/local-runtime/test/vanthor-data-cli.test.js` → 6 / 6 pass.
- `node --test apps/local-runtime/test/vanthor-rebrand-security-independent-audit.test.js` → 18 / 18 pass, unchanged.
- `node --test apps/local-runtime/test/vanthor-migration-e2e.test.js` → 2 / 2 pass after `npm ci --offline --ignore-scripts --no-audit --no-fund` in the worktree (node_modules is ignored; before dependencies existed the E2E failed at legacy runtime start — environment only).
- `node scripts/secret-scan.mjs` → 0 findings; `git diff --check` → clean.

**Residual lock limits (unchanged scope):** PID-reuse and cross-host/NFS races are not
defended; a guard left behind by a crashed reclaimer fails closed and needs operator
cleanup after confirming no migration is running. The shared guard is a cooperative
local-filesystem protocol using only Node built-ins.
