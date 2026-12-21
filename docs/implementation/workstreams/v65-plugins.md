# V6.5 §5/6 — Offline plugin catalog, adapter contract and local/SaaS adapters

**Status:** BUILT · FIXTURE_TESTED (33 SaaS request builders) + LIVE_READ_VERIFIED (4 local tools) · not merged
**Branch:** `swarm/v65-plugins` · **Base:** `fd92cfb` · **Worktree:** `.worktrees/worker-49-plugins` · **As of:** 2026-12-21 (Asia/Dubai)
**Owner:** worker `w49-plugins` (report to lead / Integrator; this worker never merges or pushes)

> **Headline:** all **40** required catalog entries exist as distinct, versioned, offline-readable entries with a validated adapter each. **4 / 40 are live verified** (`git`, `sqlite`, `docker`, `ollama`). The remaining **36 / 40 are Configuration required** — the 33 cloud/SaaS entries have real credential-gated HTTP request builders + parsers (fixture-tested only, never labelled live) and 3 local tools are honest about the missing dependency/context (`playwright`, `kubernetes`, `blender`). **0** entries are labelled "Implemented and simulated only". No provider was called without a credential.

## Files added (new files only; no existing registry, app, client or doc edited)

| File | Purpose |
| --- | --- |
| `packages/shall-plugins/src/catalog.js` | Versioned offline catalog (schema 1, catalog `6.5.0`, asOf `2026-12-21`): 40 entries, groups, aliases, localized keywords, auth methods, scopes, prerequisites, actions, risk, cost, icon reference, verification snapshot; normalized typo-tolerant search (Damerau–Levenshtein), category/auth/status/capability filters, grouped results, counts, empty state, favorites/recents helpers; `toPluginManifest()` bridge to the existing registry. |
| `packages/shall-plugins/src/adapter-contract.js` | Contract `1.0.0` / API `1`: descriptor validation (`defineAdapter`, `validateAdapterContract`), typed action input validation + defaults, bounded `invokeAdapter` (race-enforced timeout), stable `ok`/`fail` envelope with `AdapterError` codes, secret redaction, `createAdapterRegistry` (single enable/tool-discovery/permission path) and `pluginServiceGate` for the existing `PluginService.assertPermission`. |
| `packages/shall-plugins/src/local-adapters.js` | 7 real bounded read-only local adapters: Git (status/diff), Playwright (headless Chromium check), SQLite (`node:sqlite` schema, read-only), Docker (engine info + container metadata), Kubernetes (contexts + deployments), Blender (fixed read-only scene inspect with auto-exec disabled), Ollama (executable discovery + `/api/tags`). |
| `packages/shall-plugins/src/saas-adapters.js` | Credential-gated HTTP runtime: credential resolution, request builder, redirect-refusal, timeout/size bounds, HTTP→typed error mapping, follow-up requests, health/discoverAccounts/disconnect hooks; AWS SigV4 signer (matches the published AWS documentation example), AWS adapter. |
| `packages/shall-plugins/src/saas-providers.js` | Declarative request/parse specs for the other 32 cloud/SaaS entries (all read-only). |
| `packages/shall-plugins/src/adapters.js` | Barrel: `createCatalogAdapters()` → 40 adapters in catalog order; `adapterCoverage()` matrix helper. |
| `packages/shall-plugins/test/v65-catalog.test.js` | 11 tests: count/uniqueness/order, required fields, icons/licences, honesty of verification, searches (typos, Arabic, common names), filters/counts, pagination, favorites/recents, registry-manifest bridge. |
| `packages/shall-plugins/test/v65-contract.test.js` | 7 tests: contract validation, typed params/defaults, timeout race, error mapping/no raw error leakage, redaction, registry gating, real `PluginService` gate for a built-in manifest **and** a user plugin. |
| `packages/shall-plugins/test/v65-local-adapters.test.js` | 10 tests: real git/sqlite/docker reads in temp dirs; kubectl/blender/ollama/playwright stub + policy tests; missing-tool errors; env scrubbing; optional live Playwright probe. |
| `packages/shall-plugins/test/v65-saas-adapters.test.js` | 13 tests: coverage, no-credential configuration_required with **zero** fetch calls, one real request+parse fixture for each of the 33 providers, follow-ups (GitHub/Notion/Gmail), SigV4 vector, error mapping, Slack `ok:false`, redaction, base-URL policy, credential alternatives, 31 health fixtures, disconnect/account hooks. |

No changes to `packages/shall-plugins/src/index.js`, `app.js`, `v3-client.js`, other docs, package manifests or lockfiles. No new dependencies were added.

## Test evidence (2026-12-21)

```bash
cd packages/shall-plugins
node --test test/*.test.js
# tests 44 · pass 43 · fail 0 · skipped 1 (the optional live Playwright probe) · duration ≈2.5 s
```

With the locally cached Playwright module + Chromium binary supplied explicitly (see Playwright below):

```bash
SHALL_V65_PLAYWRIGHT_CORE_PATH=<cached>/playwright-core \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH=<cached>/chrome-headless-shell \
node --test test/*.test.js
# tests 44 · pass 44 · fail 0 · skipped 0
```

- Existing `test/plugins.test.js` (3 tests) still passes.
- `node scripts/secret-scan.mjs` → `secret scan passed` after commit (761 tracked text files, 0 findings).
- All test credential values are synthetic fixture markers (`fixture-*`); no real token exists in this branch.

### Local live verification (this macOS machine, 2026-12-21)

| Tool | Observed | Result |
| --- | --- | --- |
| Git | `git --version` → `git version 2.54.0 (Apple Git-157)` | **LIVE verified** — real temp repo: status showed `main`, modified `a.txt`, untracked `new.txt`; diff showed `-one/+two`, staged diff, 1024-byte truncation; paths outside approval / symlink escape → `policy_denied`. |
| SQLite | Node v24.15.0 `node:sqlite` | **LIVE verified** — read-only schema of a temp DB: 2 tables, 1 view, 1 index, column names/NOT NULL/PK; rows never returned; no DB mutation. |
| Docker | `docker info` → server `29.9.3` (Docker Desktop, aarch64, 18 CPU, 4 running containers) | **LIVE verified** — `engine.info` + `containers.list` (bounded, labels/env excluded). |
| Ollama | CLI + server `0.40.25`; `GET 127.0.0.1:11434/api/tags` → 4 models (`gpt-oss:20b`, `qwen2.5-coder:7b`, `qwen2.5:0.5b`, …) | **LIVE verified** — `models.list` + `runtime.discover`. Server was offline at the start of the session and came online later; state is a snapshot, re-run `healthCheck` for current state. |
| Playwright | Default resolution: `playwright-core` not installed in the repo → `missing_tool`. With explicit config: cached `playwright-core@1.66.0` + cached `chromium_headless_shell-1260` | **Configuration required** (out-of-box) — live probe passed: HTTP 200, title `Shall Playwright Probe`, text `probe ok`, console error captured, PNG screenshot written; unapproved origin → `policy_denied`. Not a dependency of this repo (no package.json change allowed). |
| Kubernetes | `kubectl` client `v1.36.1`; `kubectl config current-context` → not set | **Configuration required** — health returns `configuration_required` with remedy; stub test proves explicit-context args and deployment parsing; no cluster contacted. |
| Blender | no `blender` executable on PATH (and no `/Applications/Blender.app`) | **Configuration required** — health/action return `missing_tool` with remedy; stub executable test proves `--background --factory-startup --disable-autoexec --python-expr` fixed expression, marker parsing and policy checks. |

### Exact verification counts (snapshot)

| State | Count | Entries |
| --- | --- | --- |
| **Live verified** | **4** | git, sqlite, docker, ollama |
| Implemented and simulated only | 0 | — |
| Configuration required | 36 | 33 cloud/SaaS entries + playwright, kubernetes, blender |
| Blocked | 0 | — |
| Missing | 0 | — (Blender *binary* is missing on this machine, but the adapter exists → Configuration required) |

## Integration notes for the lead (no existing files were edited)

```js
import {
  queryCatalog, createCatalogPreferences, getCatalogSnapshot, CATALOG_GROUPS, toPluginManifest,
} from './packages/shall-plugins/src/catalog.js';
import {
  createAdapterRegistry, pluginServiceGate, invokeAdapter, validateAdapterContract,
} from './packages/shall-plugins/src/adapter-contract.js';
import { createCatalogAdapters, adapterCoverage } from './packages/shall-plugins/src/adapters.js';

const registry = createAdapterRegistry({ adapters: createCatalogAdapters(), permissionCheck: pluginServiceGate(pluginService) });
registry.enable('git'); // installation/enablement is a host decision; tool discovery only shows enabled adapters
const tools = registry.discoverTools(); // [{ name: 'git.status', adapterId, actionId, access:'read', risk:'low', input }]
const res = await registry.invoke('git', 'status', {}, { approvedRoots: [repoDir], projectId, timeoutMs: 5000 });
```

- **Catalog query shape** — `queryCatalog({ query, group|groups, auth, status, capability, favoritesOnly, favoriteIds, recentIds, sort, limit, offset })` returns `{ query, total, count, entries, hits[{id,score,matched,isFavorite,isRecent,entry}], groups[{id,label,description,count,entries}], counts{total,catalogTotal,byGroup,byStatus,byAuthKind,favorites,recents}, applied, empty, emptyState, suggestions }`. `searchCatalog(query)` is the quick entry-list variant. Type “githbu” → GitHub; “ملفات” → Drive/OneDrive/Dropbox/Notion; “سحابة” → the six cloud entries; “tickets” → Jira/Linear/Asana/Trello. Empty query + filters gives counts and meaningful empty state.
- **Favorites/recents** — `createCatalogPreferences({ favorites, recents })` is pure state (host persists `state()`); it validates ids, keeps order, dedupes, caps recents. Local-tool bulk-enable candidates: `listLocalToolIds()` → `['git','playwright','sqlite','blender','ollama']` (caller must still run its own permission checks; Docker/Kubernetes are in delivery-infrastructure and follow the same registry path).
- **Existing registry bridge** — `toPluginManifest(entry)` returns a manifest validated by `validatePluginManifest` (already tested for all 40) so built-in entries use the same install → permission-review → enable flow as user plugins. `pluginServiceGate(pluginService)` calls `assertPermission(id, 'project:read', {projectId})`; the contract test proves the built-in `git` adapter and a user-created adapter are both allowed after `PluginService.enable` and denied after `PluginService.disable`.
- **Adapter contract shape** — descriptor: `id, apiVersion:'1', version, name, category, description, aliases, icon{reference,license}, prerequisites, environments, authMethods, scopes, actions[{id,title,description,access,risk,input}], risk, timeouts{defaultMs,maxMs}, capabilities, healthCheck(ctx), discoverAccounts(ctx), disconnect(ctx), execute(actionId, params, ctx)`. Every result is `{ok:true,data,meta}` or `{ok:false,error:{code,message,remedy,retryable,details}}`; codes include `configuration_required, missing_tool, policy_denied, disabled, invalid_request, unauthorized, forbidden, not_found, rate_limited, timeout, cancelled, provider_unavailable, invalid_response, unsupported, blocked, adapter_error`.
- **Credentials** — supplied by host at call time via `ctx.credentials[id]` (flat object allowed when it already carries the fields), `ctx.getCredential(id)` async callback, or `ctx.credentials` per-provider map. Missing credential → `configuration_required` before any network call, with remedy. The host must store tokens in Keychain (not implemented here), pass only the credential for the invoked adapter, and use `ctx.removeCredential` + `revocationUrl` from `disconnect()`.
- **Approvals** — local adapters require `ctx.approvedRoots` (realpath-checked; symlinks cannot escape), `ctx.approvedContexts` (Kubernetes), `ctx.approvedOrigins`/`ctx.approvedUrls` (Playwright), `ctx.screenshotDir` (Playwright screenshot). Playwright blocks all off-origin requests and reports `blockedRequests`.
- **Icons** — entries carry `icon.reference = "simple-icons:<slug>"`, `source`, `sourceUrl`, `license`, `attribution`, `bundled:false`, `status`. **No SVG artwork is bundled by this workstream** (scope was src JS/tests/doc only). A UI icon component should resolve the slug from a licensed local Simple Icons set (16.41.0; CC0-1.0 pack, brand marks remain vendor trademarks) or official vendor press assets. `huawei-cloud` uses `simple-icons:huawei` (parent mark only); the Huawei Cloud product glyph is **not** available in Simple Icons — artwork rights are unconfirmed, so it needs official artwork with permission.

---

## Catalog verification matrix — all 40 rows, tracked individually

Every entry's `verification.state` is a **snapshot** (`asOf: 2026-12-21`); call `adapter.healthCheck(ctx)` for the live state. For all 33 cloud/SaaS rows: **account identity is NOT verified** (no credential exists in this workspace); `healthCheck` without a credential returns `configuration_required` and makes no request. Where a health probe is implemented it was exercised with a fixture only. Tested actions listed as “fixture” mean a scripted `fetch` proved the real URL/headers/body builder and the response parser — none is a live vendor call.

| # | Plugin (`id`) | Status | Account / health verification | Tested action → result |
| --- | --- | --- | --- | --- |
| 01 | Amazon Web Services (AWS) (`aws`) | Configuration required | Not verified — no AWS profile credential. Health probe = STS GetCallerIdentity (fixture). | `signAwsV4` matches published AWS doc example signature `5d672d79…b5d7`; fixture `identity.verify` → account `111122223333`, role ARN parsed; `lambda.list` → 1 function (`fn-one`, nodejs24.x), SigV4 headers on request. |
| 02 | Google Cloud (GCP) (`google-cloud`) | Configuration required | Not verified — no OAuth token. Health = `oauth2/v3/userinfo` fixture. | Fixture `run.services.list` (project `demo-project`, us-central1) → 1 service `svc-one`, state `CONDITION_SUCCEEDED`, URI, revision. `projects.list` builder included. |
| 03 | Microsoft Azure (`microsoft-azure`) | Configuration required | Not verified — no ARM token. Health = subscriptions fixture. | Fixture `resourceGroups.list` (GUID subscription) → `rg-one`, `eastus`, `Succeeded`. `subscriptions.list` builder included. |
| 04 | Huawei Cloud (`huawei-cloud`) | Configuration required | Not verified — no KooCLI/token. Health = IAM `/v3/auth/projects` fixture. | Fixture `ecs.list` (eu-west-101, project `proj-123`) → `ecs-one`, `ACTIVE`, flavor, addresses. Token only (X-Auth-Token); AK/SK signing **not** implemented. |
| 05 | Cloudflare (`cloudflare`) | Configuration required | Not verified — no API token. Health = `/user/tokens/verify` fixture (`active`). | Fixture `zones.list` → `example.com` active, plan `Free`, account; `zone.get` fixture → name servers. |
| 06 | DigitalOcean (`digitalocean`) | Configuration required | Not verified — no token. Health = `/v2/account` fixture. | Fixture `droplets.list` → `web-1`, region `nyc3`, public IPv4 `203.0.113.5`, total 1. |
| 07 | GitHub (`github`) | Configuration required | Not verified — no token. Health = `/user` fixture. | Fixture `repos.list` → 1 repo; fixture `pulls.summary` → PR #7 author `octo` + 1 check-run `success` (2 requests, second uses head SHA). |
| 08 | GitLab (`gitlab`) | Configuration required | Not verified — no token. Health = `/api/v4/user` fixture. | Fixture `projects.list` → `group/project` private; fixture `pipelines.list` → latest `success`; encoded project path in URL. |
| 09 | Bitbucket (`bitbucket`) | Configuration required | Not verified — no token. Health = `/2.0/user` fixture. | Fixture `repositories.list` → `ws/repo` private. Basic-auth alternative (email+app password) fixture-tested. |
| 10 | Azure DevOps (`azure-devops`) | Configuration required | Not verified — no PAT. No zero-param health probe (documented; returns configured-but-unverified). | Fixture `projects.list` → `Project One`; fixture `builds.list` → build `20261221.1` `succeeded` (definition `CI`). |
| 11 | CircleCI (`circleci`) | Configuration required | Not verified — no token. Health = `/api/v2/me` fixture. | Fixture `pipelines.recent` → pipeline #5 `success`, branch main; `pipeline.workflows` builder included. |
| 12 | Docker (`docker`) | **Live verified** | `docker info` answered: server **29.9.3**, Docker Desktop, 18 CPU, 4 running containers. | **Live** `engine.info` + `containers.list` limit 2 (4 total, `truncated:true`); labels/env intentionally absent. Missing binary → `missing_tool`. |
| 13 | Kubernetes (`kubernetes`) | Configuration required | `kubectl` client **v1.36.1**; **no current-context** → `configuration_required` + remedy. | Stub-kubectl test: `contexts.list` → 2 contexts; `deployments.list --context demo-context --namespace prod` → `api` 2 desired / 1 ready, image parsed; approval/namespace validation. |
| 14 | Vercel (`vercel`) | Configuration required | Not verified — no token. Health = `/v2/user` fixture. | Fixture `deployments.latest` (project `prj_demo123`) → `dpl_1` READY, target production, commit SHA. `projects.list` builder included. |
| 15 | Netlify (`netlify`) | Configuration required | Not verified — no token. Health = `/api/v1/user` fixture. | Fixture `sites.list` → `mysite`, published deploy `ready`. `deployments.list` builder included. |
| 16 | HCP Terraform (`hcp-terraform`) | Configuration required | Not verified — no token. No zero-param health probe (documented). | Fixture `runs.latest` (org `acme-org`, workspace `prod`) → run `run-1` `applied`, has-changes true. `workspaces.list` builder included. |
| 17 | Jira (`jira`) | Configuration required | Not verified — no OAuth/API token. Health = `/rest/api/3/myself` fixture. | Fixture `issues.search` on `/rest/api/3/search/jql` → `ENG-1` In Progress, assignee `Octo`; fixture `projects.list` with email+apiToken Basic auth → `ENG`. |
| 18 | Linear (`linear`) | Configuration required | Not verified — no API key. Health GraphQL viewer fixture. | Fixture `issues.assigned` (team ENG) → `ENG-1`, state In Progress; GraphQL body captured. `teams.list` builder included. |
| 19 | Asana (`asana`) | Configuration required | Not verified — no token. Health = `/users/me` fixture. | Fixture `tasks.list` (project GID) → `Task one`, assignee `Octo`, completed false. `projects.list`/`workspaces.list` builders included. |
| 20 | Trello (`trello`) | Configuration required | Not verified — no key/token. Health = `/1/members/me` fixture. | Fixture `board.view` → 2 lists (Todo/Done sorted by pos) + 1 card with URL; key/token only in query as documented, never in result/error. |
| 21 | Figma (`figma`) | Configuration required | Not verified — no token. Health = `/v1/me` fixture. | Fixture `file.metadata` → `Design Token Kit`, version `1234567890`. `nodes.inspect` builder included. |
| 22 | Slack (`slack`) | Configuration required | Not verified — no token. Health = `auth.test` fixture. | Fixture `conversations.history` → message text, `untrustedContent:true`; fixture `search.messages`; HTTP-200 `ok:false` mapped (`invalid_auth`→unauthorized, `missing_scope`→forbidden, `ratelimited`→rate_limited). |
| 23 | Microsoft Teams (`microsoft-teams`) | Configuration required | Not verified — no Graph token. Health = `/me` fixture. | Fixture `teams.list` → `Team One`; `channels.list` builder. |
| 24 | Discord (`discord`) | Configuration required | Not verified — no bot token. Health = `/users/@me` fixture. | Fixture `guilds.list` → `Guild One`, features; `channels.list` (type names) builder; `Authorization: Bot …` header captured. |
| 25 | Gmail (`gmail`) | Configuration required | Not verified — no OAuth token. Health = `/users/me/profile` fixture. | Fixture `messages.search` (limit 2) → 1 list request + 2 metadata requests; subjects/From/Date parsed; repeated `metadataHeaders` params verified; bodies never requested. |
| 26 | Google Calendar (`google-calendar`) | Configuration required | Not verified — no OAuth token. Health = calendarList fixture. | Fixture `events.upcoming` (primary, fixed timeMin) → `Design sync` start/end. `calendarList.list` builder included. |
| 27 | Google Drive (`google-drive`) | Configuration required | Not verified — no OAuth token. Health = `/about` fixture. | Fixture `files.search` (query `name contains 'report' and trashed = false`) → `Q4-report.pdf`, owner `Octo`. |
| 28 | OneDrive (`onedrive`) | Configuration required | Not verified — no Graph token. Health = `/me/drive` fixture. | Fixture `children.list` (root) → `Docs` folder, isFolder true. |
| 29 | Dropbox (`dropbox`) | Configuration required | Not verified — no token. Health = `users/get_current_account` fixture. | Fixture `folders.list` (POST JSON body) → folder + file entries, `hasMore:false`. |
| 30 | Notion (`notion`) | Configuration required | Not verified — no integration token. Health = `/users/me` fixture. | Fixture `search` → page `Shared page`; fixture `pages.get` → properties + `/blocks/.../children` follow-up paragraph/heading text. `Notion-Version: 2025-09-03` header captured. |
| 31 | Confluence (`confluence`) | Configuration required | Not verified — no OAuth/API token. Health = `/rest/api/user/current` fixture. | Fixture `pages.search` (CQL) → `Runbook`, space `ENG`, web URL; `pages.get` HTML→text excerpt builder included. |
| 32 | Sentry (`sentry`) | Configuration required | Not verified — no auth token. Health = `/api/0/organizations/` fixture. | Fixture `issues.list` (org acme, project web, `is:unresolved`) → `WEB-1` error, count 12, lastSeen. |
| 33 | Grafana (`grafana`) | Configuration required | Not verified — no service token. Health = `/api/user` fixture. | Fixture `dashboards.search` (query overview) → `Overview`, folder General, tags `['prod']`. Basic-auth alternative fixture-tested. |
| 34 | Datadog (`datadog`) | Configuration required | Not verified — no API/application keys. Health = `/api/v1/validate` fixture (`valid:true`). | Fixture `monitors.list` → `High CPU` overall_state `Alert`; `monitors.get` builder included. |
| 35 | Dynatrace (`dynatrace`) | Configuration required | Not verified — no API token. Health = problems probe fixture. | Fixture `problems.list` (`status("OPEN")`) → `P-1` CPU saturation, severity AVAILABILITY, totalCount 1. |
| 36 | Git (`git`) | **Live verified** | `git --version` → **2.54.0 (Apple Git-157)**. | **Live** temp repo: `status` (branch main, modified a.txt, untracked new.txt), `diff` (`-one`/`+two`), staged diff, `maxBytes:1024` truncation, out-of-approval + symlink escape → policy_denied; missing git → missing_tool. |
| 37 | Playwright (`playwright`) | Configuration required | Default: `playwright-core` not resolvable → `missing_tool`. With explicit module+Chromium config: health ok. | **Live probe (configured)** vs local HTTP page: status 200, title `Shall Playwright Probe`, text excerpt, console error captured, screenshot PNG written; unapproved origin denied. Without config: missing_tool with remedy; URL/scheme/screenshot policy tested. |
| 38 | SQLite (`sqlite`) | **Live verified** | `node:sqlite` available on Node **v24.15.0**. | **Live** temp DB opened `{readOnly:true}` + `PRAGMA query_only=1`: 2 tables / 1 view / 1 index, column PK/NOT NULL parsed, SQL excerpt; row data absent; invalid file → invalid_request; outside root → policy_denied. |
| 39 | Blender (`blender`) | Configuration required | **No Blender executable on PATH** → health/action `missing_tool` + remedy. | Stub-executable test: args `--background --factory-startup --disable-autoexec --python-exit-code 1 <file> --python-expr <fixed>`; marker JSON parsed (scene, frame range, objects); `.txt` rejected; outside root denied. **No real Blender was run.** |
| 40 | Ollama (`ollama`) | **Live verified** | CLI **0.40.25** + server **0.40.25** on 127.0.0.1:11434. | **Live** `models.list` → 4 installed models (family/parameter size/quantization parsed); `runtime.discover`; non-loopback URL refused before fetch; unreachable server → configuration_required + remedy. |

### Icon source / licence / auth / scopes (all 40 rows)

Common note for `simple-icons:<slug>` rows: **Simple Icons 16.41.0** (icon pack **CC0-1.0**; vendor brand marks remain the vendor's trademarks; attribution “Simple Icons contributors”); **reference only, SVG not bundled**; slugs verified to exist in 16.41.0 during this workstream.

| # | Plugin | Icon reference | Icon source / licence note | Auth mode(s) | Scopes / permissions requested |
| --- | --- | --- | --- | --- | --- |
| 01 | AWS | `simple-icons:amazonwebservices` | Simple Icons 16.41.0 · CC0-1.0 pack; AWS trademarks; ref only | AWS SSO profile (CLI), access key + session token | `sts:GetCallerIdentity`, `lambda:ListFunctions` |
| 02 | Google Cloud | `simple-icons:googlecloud` | Simple Icons 16.41.0 · CC0-1.0 pack; Google trademarks; ref only | Google OAuth loopback+PKCE, gcloud ADC profile | `cloud-platform.read-only`, `run.viewer` |
| 03 | Microsoft Azure | `simple-icons:microsoftazure` | Simple Icons 16.41.0 · CC0-1.0 pack; Microsoft trademarks; ref only | MSAL system-browser auth code + PKCE | `https://management.azure.com/user_impersonation` |
| 04 | Huawei Cloud | `simple-icons:huawei` **(parent mark only)** | Simple Icons 16.41.0 · CC0-1.0 pack; **Huawei Cloud product artwork NOT bundled / rights unconfirmed** | KooCLI profile/SSO, IAM temporary token (X-Auth-Token) | `ecs:servers:list`, `iam:projects:list` |
| 05 | Cloudflare | `simple-icons:cloudflare` | Simple Icons 16.41.0 · CC0-1.0 pack; Cloudflare trademarks; ref only | Scoped API token, OAuth | `Zone:Read` (token verify) |
| 06 | DigitalOcean | `simple-icons:digitalocean` | Simple Icons 16.41.0 · CC0-1.0 pack; DO trademarks; ref only | Personal access token, OAuth | `droplet:read`, `account:read` |
| 07 | GitHub | `simple-icons:github` | Simple Icons 16.41.0 · CC0-1.0 pack; GitHub trademarks; ref only | PAT, OAuth app, device flow, GitHub App installation | `repo:status`, `public_repo`, `read:user`, `checks:read`, `pull_requests:read` |
| 08 | GitLab | `simple-icons:gitlab` | Simple Icons 16.41.0 · CC0-1.0 pack; GitLab trademarks; ref only | PAT (`PRIVATE-TOKEN`), OAuth 2.0 PKCE (`Bearer`) | `read_api`, `read_user` |
| 09 | Bitbucket | `simple-icons:bitbucket` | Simple Icons 16.41.0 · CC0-1.0 pack; Atlassian trademarks; ref only | Access token (Bearer), email+app password (Basic), OAuth consumer | `repository:read`, `pullrequest:read`, `account:read` |
| 10 | Azure DevOps | `simple-icons:azuredevops` | Simple Icons 16.41.0 · CC0-1.0 pack; Microsoft trademarks; ref only | PAT (Basic), Entra OAuth (Bearer) | `vso.build_read`, `vso.project_read` |
| 11 | CircleCI | `simple-icons:circleci` | Simple Icons 16.41.0 · CC0-1.0 pack; CircleCI trademarks; ref only | Personal API token (`Circle-Token`) | `read:project`, `build:read` |
| 12 | Docker | `simple-icons:docker` | Simple Icons 16.41.0 · CC0-1.0 pack; Docker trademarks; ref only | Ready · No sign-in required (local Docker context) | Read-only selected engine/containers |
| 13 | Kubernetes | `simple-icons:kubernetes` | Simple Icons 16.41.0 · CC0-1.0 pack; CNCF trademarks; ref only | Existing kubeconfig context (explicitly selected) | get/list deployments in selected namespace |
| 14 | Vercel | `simple-icons:vercel` | Simple Icons 16.41.0 · CC0-1.0 pack; Vercel trademarks; ref only | Access token (Bearer) | read deployments, read projects |
| 15 | Netlify | `simple-icons:netlify` | Simple Icons 16.41.0 · CC0-1.0 pack; Netlify trademarks; ref only | Personal access token (Bearer) | `sites:read`, `deploys:read` |
| 16 | HCP Terraform | `simple-icons:terraform` | Simple Icons 16.41.0 · CC0-1.0 pack; HashiCorp trademarks; ref only | API token (Bearer), Terraform CLI login | `workspaces:read`, `runs:read` |
| 17 | Jira | `simple-icons:jira` | Simple Icons 16.41.0 · CC0-1.0 pack; Atlassian trademarks; ref only | Atlassian 3LO OAuth, email+API token (Basic) | `read:jira-work`, `read:jira-user` |
| 18 | Linear | `simple-icons:linear` | Simple Icons 16.41.0 · CC0-1.0 pack; Linear trademarks; ref only | Personal API key, OAuth (Bearer) | read issues, read teams |
| 19 | Asana | `simple-icons:asana` | Simple Icons 16.41.0 · CC0-1.0 pack; Asana trademarks; ref only | OAuth 2.0 (PKCE supported), PAT (Bearer) | `tasks:read`, `projects:read`, `workspaces:read` |
| 20 | Trello | `simple-icons:trello` | Simple Icons 16.41.0 · CC0-1.0 pack; Atlassian trademarks; ref only | API key + user token (documented query params; never logged) | read boards, cards, members |
| 21 | Figma | `simple-icons:figma` | Simple Icons 16.41.0 · CC0-1.0 pack; Figma trademarks; ref only | PAT (`X-Figma-Token`), OAuth (Bearer) | `file_content:read`, `file_metadata:read`, `library_content:read` |
| 22 | Slack | `simple-icons:slack` | Simple Icons 16.41.0 · CC0-1.0 pack; Salesforce trademarks; ref only | OAuth 2.0 PKCE (user token), bot token | `channels:read`, `channels:history`, `groups:read`, `groups:history`, `search:read` |
| 23 | Microsoft Teams | `simple-icons:microsoftteams` | Simple Icons 16.41.0 · CC0-1.0 pack; Microsoft trademarks; ref only | MSAL system-browser auth code + PKCE | `User.Read`, `Team.ReadBasic.All`, `Channel.ReadBasic.All` |
| 24 | Discord | `simple-icons:discord` | Simple Icons 16.41.0 · CC0-1.0 pack; Discord trademarks; ref only | Approved app/bot installation (Bot token) | `bot`, View Channels on installed guild |
| 25 | Gmail | `simple-icons:gmail` | Simple Icons 16.41.0 · CC0-1.0 pack; Google trademarks; ref only | Google OAuth loopback+PKCE | `gmail.metadata` (metadata only) |
| 26 | Google Calendar | `simple-icons:googlecalendar` | Simple Icons 16.41.0 · CC0-1.0 pack; Google trademarks; ref only | Google OAuth loopback+PKCE | `calendar.events.readonly`, `calendar.readonly` |
| 27 | Google Drive | `simple-icons:googledrive` | Simple Icons 16.41.0 · CC0-1.0 pack; Google trademarks; ref only | Google OAuth loopback+PKCE | `drive.metadata.readonly` |
| 28 | OneDrive | `simple-icons:onedrive` | Simple Icons 16.41.0 · CC0-1.0 pack; Microsoft trademarks; ref only | MSAL system-browser auth code + PKCE (Graph) | `User.Read`, `Files.Read` |
| 29 | Dropbox | `simple-icons:dropbox` | Simple Icons 16.41.0 · CC0-1.0 pack; Dropbox trademarks; ref only | OAuth 2.0 PKCE, access token (Bearer) | `files.metadata.read`, `account_info.read` |
| 30 | Notion | `simple-icons:notion` | Simple Icons 16.41.0 · CC0-1.0 pack; Notion trademarks; ref only | Internal integration token, OAuth 2.0 | read content, read user info without email |
| 31 | Confluence | `simple-icons:confluence` | Simple Icons 16.41.0 · CC0-1.0 pack; Atlassian trademarks; ref only | Atlassian 3LO OAuth, email+API token (Basic) | `read:confluence-content.all`, `read:confluence-space.summary` |
| 32 | Sentry | `simple-icons:sentry` | Simple Icons 16.41.0 · CC0-1.0 pack; Sentry trademarks; ref only | Auth token (Bearer) | `org:read`, `project:read`, `event:read` |
| 33 | Grafana | `simple-icons:grafana` | Simple Icons 16.41.0 · CC0-1.0 pack; Grafana trademarks; ref only | Service account token (Bearer), user+password (Basic) | `dashboards:read`, `folders:read` |
| 34 | Datadog | `simple-icons:datadog` | Simple Icons 16.41.0 · CC0-1.0 pack; Datadog trademarks; ref only | API key + Application key | `monitors_read` |
| 35 | Dynatrace | `simple-icons:dynatrace` | Simple Icons 16.41.0 · CC0-1.0 pack; Dynatrace trademarks; ref only | API token (`Api-Token`) | `problems.read` |
| 36 | Git | `simple-icons:git` | Simple Icons 16.41.0 · CC0-1.0 pack; Git trademarks; ref only | Ready · No sign-in required (approve repository path) | Read-only git status/diff in approved worktree |
| 37 | Playwright | `simple-icons:playwright` | Simple Icons 16.41.0 · CC0-1.0 pack; Microsoft trademarks; ref only | Ready · No sign-in required (requires playwright-core + approved URL) | Headless navigation to approved origins/paths |
| 38 | SQLite | `simple-icons:sqlite` | Simple Icons 16.41.0 · CC0-1.0 pack; SQLite trademarks; ref only | Ready · No sign-in required (approve DB file) | Read-only schema catalog queries |
| 39 | Blender | `simple-icons:blender` | Simple Icons 16.41.0 · CC0-1.0 pack; Blender Foundation trademarks; ref only | Ready · No sign-in required (approve .blend file) | Fixed read-only inspect, `--factory-startup --disable-autoexec` |
| 40 | Ollama | `simple-icons:ollama` | Simple Icons 16.41.0 · CC0-1.0 pack; Ollama trademarks; ref only | Ready · No sign-in required (loopback only) | Loopback HTTP 127.0.0.1:11434 + PATH discovery |

Cost notes: each entry carries `cost` + `costNote`; all actions are read-only and create no billable resource. `risk:'low'`, `accessLevel:'read-only'` everywhere; write/delete/billing operations are not implemented.

## Remaining work / limits (honest)

1. **Live vendor verification is absent for all 33 cloud/SaaS entries** — no credentials were used and no provider was contacted. Fixture-tested request builders/parsers are not a working integration; status stays **Configuration required**. Account identity, real scopes/consent and provider rate limits remain unverified.
2. **OAuth / token acquisition flows, Keychain storage, account switching, refresh and revocation are not implemented** here (only the credential contract, `disconnect` hook + `revocationUrl`, and UI selection data are supplied). The lead still needs to wire `Plugins → Discover`, the prompt-composer Tools picker, icon resolution and the actual browser OAuth flows.
3. **Playwright** needs `playwright-core` (and a Chromium binary) installed or configured; it is not a dependency of this repo (no package.json edit in scope). Live probe required explicit `playwrightModulePath` + `playwrightExecutablePath`.
4. **Kubernetes** needs a kubeconfig context; **Blender** is not installed on this machine. Both adapters return actionable errors and are stub-tested.
5. **Huawei Cloud** only supports X-Auth-Token; AK/SK request signing is not implemented. **AWS** SigV4 covers GET calls with optional session token; no retry/pagination beyond first page (limit 50).
6. **Pagination everywhere is bounded** (usually the first page, 10–200 items); there are no write actions. Some secondary operations (e.g. Cloudflare `zone.get`, Jira `projects.list`, Asana `workspaces.list`) are implemented but only their primary actions carry fixture assertions unless listed above.
7. **Icons**: no actual SVG assets were added (scope = src JS/tests/doc); the UI must resolve `simple-icons:<slug>` from a licensed set. **Huawei Cloud product artwork is missing/unconfirmed** — only the parent `huawei` mark is referenced.
8. **Not wired**: no edit to `index.js`/`app.js`/`v3-client.js`; `toPluginManifest`, `createAdapterRegistry` and `pluginServiceGate` are ready for the Integrator to wire. `CREATE TABLE`/migrations are untouched (registry already exists).
9. Catalog verification snapshots are timestamped `2026-12-21`; environment state (Docker/Ollama/Kubernetes contexts) can change — use `adapter.healthCheck(ctx)` for current state.

## Re-run / verify commands

```bash
cd packages/shall-plugins
node --test test/*.test.js
# optional live Playwright probe (owner machine; cached playwright-core 1.66.0 + chromium_headless_shell-1260):
SHALL_V65_PLAYWRIGHT_CORE_PATH="$HOME/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-mac-arm64/chrome-headless-shell" \
node --test test/v65-local-adapters.test.js
cd ../.. && node scripts/secret-scan.mjs
```
