# V7.1 P1-08 — guided workspace onboarding discovery (pure core)

**Status:** **BUILT · FIXTURE_TESTED — pure deterministic module and tests only. No runtime/UI/HTTP/DB wiring, no `index.js` re-export, no filesystem scan, no script execution and no V9 feature.**
**Branch:** `swarm/v71-p108-onboarding-discovery` · **Base:** `1980d84dc77a65ba25473de0026989219527dea1` · **Worktree:** `.worktrees/worker-344-onboarding-discovery`
**Task ID:** SW-344/P1-08 · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-08; `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` V7-C3-01..04; `docs/guides/PROJECT_ONBOARDING.md`; prior P1-08 pure cores `executionReplay.js`, `contextQuality.js`; shared project-intelligence core `projectDependencyGraph.js`.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/onboardingDiscovery.js` | NEW — pure deterministic guided workspace discovery: authorization gate, safe manifest parsing, stack/language/framework/package-manager/test-runner detections, repository and nested-repository boundaries, basic dependency graph, commands, missing capabilities, risks, unknowns, low-confidence findings, confirmation steps, proposed team roles per task, read-only effects and canonical digest |
| `packages/shall-product/test/onboardingDiscovery.test.js` | NEW — 13 tests: synthetic React + TypeScript, FastAPI Python, pnpm monorepo, nested repository boundary, unknown stack, explicit low confidence, unauthorized/restricted exclusion, secret/absolute-path privacy, structured invalid input errors, malformed/unavailable manifests, proposed team, deterministic/frozen/digest behaviour, purity/no execution |
| `docs/implementation/workstreams/v71-p108-onboarding-discovery.md` | NEW — this handoff |

No `app.js`, route, migration, `index.js`, UI/client, scheduler, prompt bridge, package manifest, `projectDependencyGraph.js`, `contextQuality.js` or `executionReplay.js` was touched. The module is not imported anywhere else yet.

> **Unwired pure core only.** P1-08 remains **Partial**: this adds the guided discovery foundation and nothing else. Register/crosswalk rows and other workers' files were not edited (file scope excludes them).

## 2. Public API

```js
import {
  ONBOARDING_DISCOVERY_SCHEMA,       // 'shall.onboardingDiscovery.v1'
  ONBOARDING_DISCOVERY_VERSION,      // 1
  ONBOARDING_CONFIDENCE_LEVELS,      // ['high','medium','low','unknown']
  ONBOARDING_CONFIDENCE_RANK,        // unknown 0, low 1, medium 2, high 3
  ONBOARDING_DISCOVERY_EFFECTS,      // readOnly:true; executesScripts:false; executesCommands:false;
                                     // filesWritten:false; networkAccessed:false; userConfirmed:false
  ONBOARDING_OWNER_REVIEW,           // required:true; requiredBefore:'running_any_discovered_script_or_command';
                                     // confirmationStepId:'approve_discovered_script_execution';
                                     // automaticExecutionAllowed:false
  ONBOARDING_CONFIRMATION_STEP_IDS,  // 6 ordered step ids (see §6)
  ONBOARDING_TEAM_ROLE_IDS,          // owner, tech_lead, frontend_engineer, backend_engineer,
                                     // qa_engineer, build_release_engineer, security_reviewer, repository_maintainer
  OnboardingDiscoveryError,          // .code, message never contains a rejected path or raw content
  buildOnboardingDiscovery,          // (input) -> deeply frozen DTO (no clock option; no timestamp)
  digestOnboardingDiscovery,         // (result) -> 64 lowercase hex characters
} from './packages/shall-product/src/onboardingDiscovery.js';
```

There is **no injected clock, no `now` option and no generated timestamp**. Discovery is a pure function of the supplied descriptors; the same descriptors always produce the same canonical DTO and digest. Invalid inputs throw `OnboardingDiscoveryError`; `digestOnboardingDiscovery` throws `invalid_result` for anything that is not a discovery DTO.

## 3. Input contract and authorization

```js
buildOnboardingDiscovery({
  scope: {
    authorizedFolderIds: ['folder-web', 'folder-root', 'folder-ui'], // required, non-empty
    authorizedProjectIds: [],   // optional narrowing for descriptors carrying a projectId
    restrictedFolderIds: [],    // deny always wins, even if also allowlisted
    restrictedProjectIds: [],   // deny always wins for folders/files carrying this projectId
  },
  folders: [{
    id: 'folder-web',           // allowlisted id
    path: 'apps/web',           // workspace-relative label only; '.' is allowed for the root
    projectId: 'project-web',   // optional
    boundary: 'repository',     // optional; aliases: repository, repository_root, nested_repository
                                // folder/subfolder/directory/workspace => not a repository root
    repositoryRoot: true,       // optional boolean; must not conflict with boundary
    files: [
      { path: 'package.json', kind: 'file', content: '{"name":"web",...}' }, // content parsed, never echoed
      { path: 'src/App.tsx' },           // presence-only descriptor is fine
      { path: 'src/link.ts', kind: 'symlink' }, // never followed; counted as ignored
      { path: '.git/HEAD', content: '...' },    // repository marker; content never parsed or echoed
      { path: 'private/x.ts', restricted: true },        // excluded before validation
      { path: 'private/y.ts', projectId: 'project-secret' }, // excluded before validation
    ],
  }],
});
```

### Authorization gate (applied BEFORE validation)

- A folder is considered only when its id is in `authorizedFolderIds` and not in `restrictedFolderIds`, and any `projectId` it carries is not restricted and passes `authorizedProjectIds` when that list is non-empty.
- A file is excluded when `restricted: true` or its `projectId` is restricted/not allowed. Excluded files are checked before their path or content is validated.
- Denied records are dropped before any validation, so garbage restricted records cannot throw or leak. Only aggregate counters survive in `scope.opaqueExcludedFolderCount` / `scope.opaqueExcludedFileCount`. No excluded id, path, name, dependency, framework, command or projectId appears in the result.
- `scope.authorizedFolderIds` echoes **only ids that passed the gate and were actually visible**; `scope.authorizedProjectIds` never includes a restricted project id. `scope.restrictedScopePrecedence === true`, `scope.restrictedScopeIdsExposed === false`, `scope.ownershipGrantsVisibility === false`.
- A folder id that is both allowlisted and restricted is denied; a folder id allowlisted but tied to a restricted project is denied and not echoed as an authorized folder id.

### Descriptor path rules

- Folder paths are workspace-relative labels; `'.'` is allowed only for the folder root. File paths must be file paths below their folder.
- Absolute paths (`/...`), home paths (`~...`), drive prefixes, `:`/URL schemes, NUL/control characters, empty segments, `.` segments and `..` segments are rejected (`invalid_folder_path` / `invalid_file_path`). Error messages do not include the rejected value.
- Duplicate visible folder ids, duplicate folder paths, duplicate file paths in one folder, invalid kinds/boundaries/content types fail closed with structured codes (`duplicate_folder_id`, `duplicate_folder_path`, `duplicate_file_path`, `invalid_boundary`, `conflicting_boundary`, `invalid_file_kind`, `invalid_file_content`, `invalid_files`, `invalid_file_descriptor`, `invalid_scope`, `invalid_folders`, `missing_scope`, `empty_scope`, `invalid_input`).
- `kind` may be `file` (default), `directory` (presence only, no parsing) or `symlink` (ignored and counted in `safety.ignoredSymlinkCount`). Only regular file descriptors are parsed.

## 4. What is detected (from authorized descriptors only)

### Stack and catalogs

- **Languages** from source extensions (`.js/.jsx/.mjs/.cjs/.vue/.svelte/.astro`, `.ts/.tsx/.mts/.cts`, `.py/.pyi`, `.go`, `.rs`, `.rb`, `.java`, `.kt/.kts`, `.cs`, `.php`, `.swift`, `.scala`, `.lua`) plus manifest evidence (`package.json`, lockfiles, `tsconfig.json`, Python manifests, `go.mod`, `Cargo.toml`, `Gemfile`, `composer.json`, `pom.xml`, Gradle files). Confidence is `high` when manifest + source agree, `medium` from a manifest alone or multiple source files, `low` for a single source file without a manifest. `stack.primary` is the single language, `typescript` for a TS/JS-only mix, `polyglot` for multiple unrelated languages, or `unknown`.
- **Frameworks** from declared dependencies plus config/source corroboration: `react`, `nextjs`, `vue`, `nuxt`, `svelte`, `angular`, `astro`, `remix`, `react_native`, `electron`, `express`, `fastify`, `koa`, `nestjs` (npm) and `django`, `flask`, `fastapi` (Python). Config-only evidence (`manage.py`, `next.config.*`, `nuxt.config.*`, `svelte.config.*`, `astro.config.*`, `angular.json`) is medium; a declared dependency with config or matching source files is high.
- **Test runners** from declared dependencies and config files: `jest`, `vitest`, `mocha`, `ava`, `tap`, `jasmine`, `playwright`, `cypress`, `karma` (npm) and `pytest` (Python). Dependency + config is high, one source is medium. Python `pytest.ini`/`conftest.py` are package-level pytest configuration.
- **Package managers** from lockfiles (`package-lock.json`/`npm-shrinkwrap.json` → npm, `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, `bun.lockb`/`bun.lock` → bun) and the `package.json` `packageManager` field. Resolution is per package: nearest ancestor declaration/lockfile within the same repository. A package-manager declaration wins over a conflicting lockfile but the conflict is flagged and confidence drops to medium. Ambiguous lockfiles or an unconfirmed manager leave `manager.id: null`; commands then use npm only as an explicit **low-confidence** fallback (`manager.assumedForCommands: 'npm'`). Global `stack.packageManagers` has `detected[]`, `selected`, `selectedBasis`, `conflict`, `assumedDefaultForUnmanagedJavaScript`.
- **Workspace roots** are declared `workspaces` in `package.json` and `packages` in `pnpm-workspace.yaml`; only safe workspace globs are kept. `workspaces.isMonorepo` is true when a workspace root is declared or at least two package nodes exist. Globs are not expanded by this module.

### Parsed manifests and safety allowlist

- Strict JSON: `package.json`. Field allowlist: safe `name`; safe dependency names + safe version specs from `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`; **script names only** matching `test*` / `build*` with safe names; safe workspace globs; package-manager field prefix. Raw script values, descriptions, authors, repository/homepage URLs, arbitrary scripts and all other fields are never copied.
- Minimal TOML subset: `pyproject.toml` (`[project] name/dependencies`, `[project.optional-dependencies]`, `[tool.pytest.ini_options]`, `[build-system]`, `[tool.poetry]` and poetry dependency groups). `requirements*.txt`, `Pipfile` and `setup.cfg` name are also parsed with leading-name/allowlist extraction. Python dependency versions are not surfaced (`version: null`).
- Presence-only recognition (no dependency parsing): `go.mod`, `Cargo.toml`, `Gemfile`, `composer.json`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `setup.py`.
- Safe value rules reject malformed or unsafe metadata: dependency/package names must match npm/Python name grammars; version specs only semver-like, `workspace:*`/`workspace:^`, `latest`, `next`, `*`; globs must be relative safe glob characters; secret-like values (GitHub/Slack/OpenAI-style keys, AWS access key ids, bearer patterns) are rejected even if they match a name grammar. Tracked rejections (JavaScript names/versions/script names/workspace globs and a few other allowlist checks) increment `safety.omittedUnsafeFieldsCount`; no rejected value is echoed. Some unsupported Python/TOML syntax is skipped without a counter.
- Manifests without usable content are flagged `manifest_content_unavailable`; invalid `package.json` JSON is flagged `malformed_manifest` with the path only. Raw content is never included (`safety.rawFileContentIncluded: false`, `discoveredScriptBodiesIncluded: false`, `secretValuesIncluded: false`, `absolutePathsAccepted: false`, `commandsSynthesizedNotCopied: true`).

### Repository boundaries and nested repositories

- A folder is a repository boundary when it declares `boundary: 'repository'` (or alias) / `repositoryRoot: true`, or contains a `.git` marker descriptor (`.git` or a `.git/*` path). Evidence is recorded (`<path>#repository_boundary_descriptor`, `<path>.git/...`→`#git_marker`) and confidence is `high`.
- Path-prefix containment computes `parentRepositoryId`: a boundary nested below another boundary is `nested: true` and appears in `nestedRepositories[]` with `parentPath` and `relativePath`. The nearest repository gets package containment; a parent repository gets a `contains` edge to the nested repository but **not** to packages inside it. Nested boundaries add a `nested_repository_boundaries` risk and a `confirm_repository_boundaries` confirmation step.
- Repository ids are `repository:<folderId>`; package ids are `package:<folderId>:npm` or `package:<folderId>:python`.

### Basic dependency graph

- `dependencyGraph.nodes`: repository nodes + package nodes (name, path, folderId, repositoryId, ecosystem, manifestPath).
- `edges`: `contains` (repository → nested repository, repository → its packages) and `depends_on` (package → package when a declared dependency name resolves to exactly one internal package in the same ecosystem).
- `depends_on.confidence` is `high` for an explicit `workspace:` protocol or `medium` for an internal name match; `resolution` is `workspace_protocol` or `internal_name_match`; `scopes[]` aggregates runtime/development/peer/optional.
- Ambiguous internal name matches create no edge and are listed in `risks[ambiguous_internal_dependencies]` + `unknowns[ambiguous_internal_dependency_target]`. External dependencies stay in each package's `dependencies[]` and are counted, not turned into graph nodes. Graph edges are deterministic and deduplicated by `(from,to)`.

### Commands (discovered, never run)

- npm `scripts.test*` / `scripts.build*` names produce synthesized commands using the resolved manager: `npm run <name>`, `pnpm run <name>`, `yarn run <name>`, `bun run <name>` (npm fallback is low confidence). Script **values** are never read into the result.
- Python: `python -m pytest` when pytest config or a pytest dependency exists (high with both, medium otherwise); `python -m build` when `[build-system]` exists (high when `build` is a declared dependency, otherwise medium).
- Each command has `id`, `kind`, `ecosystem`, `packageId`, `folderId`, `cwd` (workspace-relative package path), `runner`, `scriptName` (or null), `command`, `confidence`, `confidenceBasis`, `discoveredFrom`, `executed: false`, `approved: false`, `requiresOwnerReview: true`, `confirmationStepId: 'approve_discovered_script_execution'`.
- `commands.test[]` and `commands.build[]` are sorted by id. Counts are in `summary.testCommandCount` / `summary.buildCommandCount`.

### Capabilities, gaps, risks, unknowns and low confidence

- `capabilities`: `stack` (detected/confidence), `tests` (detected, commandDetected, testFilesDetected, testFilesCount, testRunnerIds, confidence, evidence), `build` (detected, commandDetected, buildConfigurationDetected, confidence, evidence), `dependencyManifest` (detected, manifestPaths, parsedManifestCount, malformedManifestCount, contentUnavailableCount), `packageManager` (detected, selected, conflict).
- `missingCapabilities[]` (`{ id, capability, severity, message, confirmationStepId, suggestedRoleIds }`) can include `stack_detection`, `test_command`, `build_command`, `dependency_manifest`, `package_manager`, `repository_boundary`.
- `risks[]` (`{ id, severity, message, evidence, requiresOwnerConfirmation: true, confirmationStepId }`) include (when applicable) `no_authorized_folders`, `stack_unknown`, `stack_low_confidence`, `nested_repository_boundaries`, `package_manager_conflict`, `package_manager_not_detected`, `script_execution_requires_owner_review`, `malformed_manifest`, `manifest_content_unavailable`, `ambiguous_internal_dependencies`.
- `unknowns[]` is a sorted unique token list (for example `stack_not_detected`, `framework_not_detected`, `test_command_not_detected`, `build_command_not_detected`, `dependency_manifest_not_detected`, `repository_boundary_not_declared`, `package_manager_not_detected`, `package_manager_assumed_npm`, `stack_confidence_low`, `test_files_without_confirmed_test_command`, `manifest_parse_failure`, `manifest_content_unavailable`, `ambiguous_internal_dependency_target`).
- `lowConfidenceFindings[]` (`{ id, kind, confidence, message, confirmationStepId }`) lists every unknown/low-confidence stack, weak language evidence, unconfirmed package manager, low-confidence command and missing repository boundary. `summary.lowConfidenceCount` counts them. Nothing is silently upgraded.

## 5. Discovery DTO (`shall.onboardingDiscovery.v1`)

```
{
  schema, version, mode: 'guided_workspace_discovery',
  readOnly: true, automatic: false, executesScripts: false,
  scope: { policy:'authorized_folder_descriptors_only', authorizedFolderIds, authorizedProjectIds,
           restrictedScopePrecedence:true, restrictedScopeIdsExposed:false, ownershipGrantsVisibility:false,
           visibleFolderCount, opaqueExcludedFolderCount, opaqueExcludedFileCount },
  summary: { folderCount, repositoryCount, nestedRepositoryCount, packageCount, isMonorepo, languageCount,
             frameworkCount, dependencyCount, internalDependencyCount, testCommandCount, buildCommandCount,
             missingCapabilityCount, riskCount, lowConfidenceCount, stackConfidence },
  stack: { primary, confidence, languages[], frameworks[], packageManagers{}, testRunners[] },
  repositoryBoundaries: [{ id, folderId, path, parentRepositoryId, nested, evidence[], confidence }],
  nestedRepositories: [{ id, folderId, path, parentRepositoryId, parentPath, relativePath, evidence[], confidence }],
  workspaces: { declared, isMonorepo, roots:[{ folderId, path, manifestPath, source, globs[] }] },
  packages: [{ id, folderId, path, ecosystem, name, manifestPath, manifestPaths[], repositoryId,
               dependencies:[{ name, version, scope, declaredIn, internal, targetPackageId }],
               manager:{ id, source, confidence, conflict, assumedForCommands }, scripts:{ test[], build[] },
               // python packages instead carry: pytestConfigured, pytestEvidence[], buildSystem, buildSystemEvidence
             }],
  dependencyGraph: { nodes[], edges[], summary:{ nodeCount, edgeCount, repositoryNodeCount, packageNodeCount,
                                                 containsEdgeCount, dependsOnEdgeCount } },
  capabilities: { ... }, commands: { test[], build[] },
  missingCapabilities[], risks[], unknowns[], lowConfidenceFindings[],
  confirmation: { required:true, requiredBeforeAnyScriptExecution:true, currentStepId, steps[] },
  proposedTeam: { status:'proposed_not_assigned', requiresOwnerConfirmation:true, assignmentApplied:false,
                  roles:[{ id, title, responsibility }], tasks:[{ id, order, title, rationale, proposedRoleIds[],
                  status:'proposed', requiresOwnerConfirmation:true, requiresExplicitOwnerApprovalBeforeExecution,
                  confirmationStepId? }] },
  ownerReview: { ...ONBOARDING_OWNER_REVIEW },
  effects: { ...ONBOARDING_DISCOVERY_EFFECTS },
  safety: { rawFileContentIncluded:false, absolutePathsAccepted:false, discoveredScriptBodiesIncluded:false,
            secretValuesIncluded:false, commandsSynthesizedNotCopied:true, omittedUnsafeFieldsCount, ignoredSymlinkCount },
  digest, // sha256 of canonical JSON without the digest field
}
```

- Every object/array is deeply frozen; the input is never mutated. Output arrays are deterministically sorted; reordering input folders/files yields a byte-equivalent DTO and digest.
- Evidence strings use only workspace-relative descriptor labels plus static markers such as `#dependency:react`, `#source`, `#config`, `#lockfile`, `#repository_boundary_descriptor`, `#git_marker`. No raw content, absolute path or rejected value is an evidence string.
- `digestOnboardingDiscovery(result)` recomputes the canonical SHA-256; it is an integrity checksum, not a signature.

## 6. Confirmation steps, owner review and proposed team

`confirmation.steps[]` is an ordered, always-pending checklist (`status: 'pending'`; nothing is marked confirmed by this pure call):

1. `confirm_authorized_scope` — confirm the authorized descriptors are the complete intended scope.
2. `confirm_stack_assumptions` — review detected stack plus every unknown/low-confidence finding.
3. `confirm_repository_boundaries` — confirm roots and nested repository boundaries.
4. `confirm_dependency_graph` — confirm graph edges and unresolved internal names.
5. `confirm_test_and_build_commands` — review every proposed command and missing capability.
6. `approve_discovered_script_execution` — **required only when commands were discovered**; explicit owner approval is required before any discovered script or command runs in a later, separate step.

`ownerReview.required` is always true (`requiredBefore: 'running_any_discovered_script_or_command'`, `automaticExecutionAllowed: false`). Every command carries `requiresOwnerReview: true`, `executed: false`, `approved: false`; when commands exist a `script_execution_requires_owner_review` risk points at the approval step. `effects` and the top-level flags state that nothing was executed, written or fetched.

`proposedTeam` is **proposed only**, never assigned (`status: 'proposed_not_assigned'`, `assignmentApplied: false`, `requiresOwnerConfirmation: true`). Only roles used by tasks are listed, in `ONBOARDING_TEAM_ROLE_IDS` order. Tasks are deterministic and conditional on findings:

- `confirm_authorized_scope` → owner, tech_lead
- `confirm_stack_assumptions` → owner, tech_lead + frontend_engineer and/or backend_engineer from detected frameworks/languages
- `confirm_repository_boundaries` → tech_lead (+ repository_maintainer when repository boundaries exist)
- `review_dependency_graph` → tech_lead, security_reviewer when dependencies exist, + engineering roles
- `confirm_test_plan` → tech_lead, qa_engineer, + engineering roles
- `confirm_build_plan` → tech_lead, build_release_engineer, + engineering roles
- `resolve_missing_capabilities` → owner, tech_lead, qa_engineer and/or build_release_engineer from the missing ids
- `approve_discovered_script_execution` → owner, security_reviewer, tech_lead; `requiresExplicitOwnerApprovalBeforeExecution: true` and `confirmationStepId` set; only when commands exist

## 7. Tests and evidence

Commands run from the worktree (2026-12-23, Asia/Dubai, Node v24.15.0):

```bash
cd packages/shall-product && node --test test/onboardingDiscovery.test.js
cd packages/shall-product && npm test
npm test                     # full workspace
npm run secret-scan
```

- `node --test test/onboardingDiscovery.test.js` → **13 tests, 13 pass, 0 fail**.
- `npm test` (`shall-product`) → **1344 tests, 1344 pass, 0 fail** (includes the 13 new).
- Full workspace `npm test` → exit 0; **3456 tests, 3404 pass, 0 fail, 52 skipped, 0 cancelled** across 26 test summary blocks.
- `npm run secret-scan` → **passed: 1562 tracked text files, 0 findings** (current tree only; includes the three new files).
- Test-run side effect: the existing full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` so the commit contains only the three NEW scope files.

Test coverage highlights:

1. **React + TypeScript**: `package.json` + lockfile + `tsconfig` + TSX sources + vitest config; detects TS/JS, react high, vitest high, npm, `npm run test`, `npm run test:watch`, `npm run build`; commands carry executed/approved false and owner review; confirmation steps pending; risk points to approval step; no secret/script-body sentinel leaks.
2. **Python FastAPI**: `pyproject.toml` + requirements + pytest config; Python, FastAPI high, pytest high, `python -m pytest` high, `python -m build` medium, Python package name/deps; a `pytest.ini`-only case yields pytest at medium confidence without inventing a build command.
3. **pnpm monorepo**: root package workspaces + `pnpm-workspace.yaml` + `pnpm-lock.yaml`; 3 packages; root/ancestor lockfile resolution; `workspace:*` edge `api → ui` high; contains edges; `selected: pnpm`; all commands pnpm.
4. **Nested repository**: root repo at `.` plus nested repo at `vendor/widget` (`boundary` + `.git/HEAD` marker); parent/relative fields; nearest-repository package containment; parent has `contains` edge to nested repo but not to its packages; nested risk + boundary role.
5. **Unknown stack**: only README/text assets → primary/confidence unknown, empty languages/frameworks/commands/graph; `stack_detection`, `test_command`, `build_command`, `dependency_manifest`, `repository_boundary` missing; explicit unknown tokens, `stack_unknown` risk, unknown low-confidence findings; approval step not required; no approval task.
6. **Explicit low confidence**: JS package with test script and no lockfile/`packageManager` → npm assumed at low confidence, `package_manager_not_detected` risk, missing `package_manager`, findings for package manager and command; a single `.py` file → python low, `stack_confidence_low`, low finding and `stack_low_confidence` risk.
7. **Unauthorized/restricted exclusion**: restricted folder id (also allowlisted), folder tied to restricted project, non-allowlisted folder, restricted file flag, restricted-project file, duplicate restricted garbage record, symlink → only public folder discovered; opaque counts; restricted/sentinel ids, paths, names, frameworks, commands all absent from serialized output.
8. **Privacy**: manifest description/author/URLs/script bodies, unsafe dependency name/version, traversal workspace glob, integration-hash suffix and a runtime-constructed GitHub-token-shaped dependency name are never echoed; omission count increments; safe globs/manager still detected; absolute/traversal paths rejected with messages that do not echo them.
9. **Fail-closed invalid input**: structured `OnboardingDiscoveryError.code` assertions for missing/invalid scope, folder/file duplicates, bad boundary/kind/content and invalid digest input.
10. **Malformed/unavailable manifest**: invalid JSON and content-less `package.json` produce risks/unknown tokens/counters without throwing or leaking the content; no packages/commands invented.
11. **Proposed team**: all task role ids exist in the listed roles; React adds frontend engineer, Python adds backend engineer, unknown stack adds missing-capability roles; approval task has owner + security reviewer and explicit-execution flag; it is absent when no commands exist; no assignment is applied.
12. **Determinism/purity**: shuffled folders/files give a deep-equal DTO and same digest; input snapshot unchanged; recursive deep-freeze; full key set; digest tamper check; source scan finds no `Date.now`, bare `new Date()`, randomness, fs/net/child_process, fetch, require, timers, process access, bare exec/spawn/eval; only `node:crypto`; exported functions are just build/digest/error.
13. **No execution**: all discovered commands are descriptors with `executed:false`, `approved:false`, `requiresOwnerReview:true`; effects flags false for execution/writes/network/user confirmation; script bodies never included and command text is synthesized.

## 8. Limits (explicit — not claimed)

- **Nothing is wired.** This is an unwired pure core: no runtime route, no UI, no scheduler, no persistence, no background discovery, no `index.js` export, no Context Quality/replay changes, no V9 feature (PF-03 stays deferred). No existing register/crosswalk labels were edited; P1-08 remains Partial.
- **Caller-supplied descriptors are the entire input.** The module does not scan a filesystem, follow symlinks, call Git, read environment variables, contact a registry or otherwise verify what the descriptors claim. The authorization list is only as trustworthy as the caller/adapter that supplies it; this pure function is not by itself a tenant or filesystem security boundary. Absolute paths are rejected rather than canonicalized; an adapter must map authorized directories to opaque folder ids and workspace-relative labels before calling.
- **Parsing is a strict subset, not a full project analyzer.** `package.json` uses JSON; `pyproject.toml`/`Pipfile`/`pnpm-workspace.yaml` use limited line-oriented parsing; Python versions are null; lockfile contents are not parsed; other-language manifests are presence-only; workspace globs are recorded but not expanded; packages are the parsed manifests' nodes. Framework/runner detection is a fixed catalog (unknown frameworks remain undetected or only low/medium evidence).
- **Dependency graph is deliberately basic.** Only direct declared dependency names that uniquely match a discovered internal package in the same ecosystem become `depends_on` edges; no transitive resolution, lockfile graph, version compatibility, API/contract/schema analysis, cycle analysis or downstream change impact (the separate `projectDependencyGraph.js` core covers authorized graph impact; this module does not call it).
- **No risk scoring or scheduling.** Missing capabilities and risks are deterministic evidence-derived descriptors, not a complete project-health score. Team roles are proposals only; no assignment, capacity, availability, permission or identity check occurs.
- **Unknowns are conservative, not exhaustive.** `unknowns[]` and `lowConfidenceFindings[]` flag the gaps above; they do not prove absence of a capability. A stack/framework/command can be missed if its manifest syntax is outside the supported subset or the descriptor lacks content.
- **No execution gate is enforced here.** The owner-review requirement is represented in descriptors and confirmation steps; actual enforcement, user confirmation capture, audit persistence and a safe process runner must be built separately and must not treat discovery as approval.
- **Secret protection is structural + pattern-based.** Raw content is never copied and allowlisted identifiers are filtered against common credential-shaped values, but this is not a data-loss-prevention guarantee for arbitrary caller-created names/paths. Callers must not place secrets in package/dependency names or relative path labels.
- **No clock/timestamps/staleness.** Discovery is deterministic content-only; no generatedAt, freshness, cache, revision history, incremental re-index or persistence is included. Digest is an unkeyed integrity checksum, not a signature or tamper-proof audit.

**Prior claims reopened:** none. This adds an unwired pure onboarding-discovery core and its tests/doc only.
