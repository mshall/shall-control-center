# V9–V10 compatible context seams (SW-322, steer section 0.3)

**Status:** BUILT · FIXTURE_TESTED · not merged (worker branch only) — **no V9 feature delivered or enabled**.
**Scope:** `packages/shall-product/src/workContextSeams.js`, `packages/shall-product/test/workContextSeams.test.js`, this note. **New files only**; no route, UI, schema, migration or store change.
**Authority:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §15 (V9.0–V10.0 final scope and feature freeze) and §17 (device-enrollment steer: no early V9.4 activation).

## 1. What the steer allows and what this is

Crosswalk §15 "What applies now (section 0)" permits "a small set of compatible
identity/context seams at most". §15 PF-01 asks for a "stable identity seam"
where "membership never grants implicit repo/patient/memory/credential access"
and "existing workspaces default to unchanged standalone behavior". §17 confirms
that V9.4 CP-01–CP-03 stay deferred; its vocabulary (device/worker identity,
scoped permissions, no copied credentials, no implicit admin) is respected here
as labels/references only, with no enrollment or capability implementation.

This workstream is a **pure, versioned reference/context seam**. It gives a
single typed vocabulary for referring to work objects and for carrying the
already-decided authorization/classification/region/provenance/cost/run/audit
context of an operation to a child operation. It **never decides, grants,
checks or enforces access**. It is unwired: no store reads/writes, no HTTP
route, no UI, no scheduler path and no schema migration call one of its
functions yet.

PF-02 profiles, PF-03 cross-repository intelligence, PF-04 architecture
governance, PF-05 institutional memory, QA-01, DE-01..03, ML-01..03, CV-01..03,
CP-01..03, SH-01, RS-01, DS-01 and FR-02..04 remain **deferred**. There is no
capability-profile placeholder and no portfolio feature (create/edit/archive/
restore/membership/roles/linking UI or service) in this module.

## 2. Stable IDs and typed references

Thirteen kinds are defined in `WORK_REF_KINDS`, in this order:

| Kind | ID prefix | Optional? |
|---|---|---|
| `portfolio` | `pf` | **Yes — standalone workspaces have `portfolio: null`** |
| `workspace` | `ws` | No |
| `project` | `prj` | No |
| `repository` | `repo` | No |
| `service` | `svc` | No |
| `artifact` | `art` | No |
| `dataset` | `ds` | No |
| `model` | `mdl` | No |
| `experiment` | `exp` | No |
| `simulation` | `sim` | No |
| `worker` | `wrk` | No |
| `deployment` | `dep` | No |
| `evidence` | `evd` | No |

* A reference is the frozen typed pair `{ kind, id }` (`makeWorkRef(kind, id)`).
  The `id` is opaque: existing workspace IDs such as `w_shall_legacy_01` are
  accepted **unchanged**; this seam never renames an existing ID.
* `stableWorkId(kind, naturalKey)` returns `<prefix>_<sha256(kind + NUL + trimmedKey)[0..24]>`.
  It is deterministic, collision-resistant within a kind and stable across
  processes; a caller-supplied natural key is the only input (no clock/random).
* `formatWorkRef(ref)` is `<kind>:<encodeURIComponent(id)>`; `parseWorkRef(text)`
  returns the exact typed ref. `workRefKey` is the canonical text key and
  `sameWorkRef` compares kind and id. Non-canonical/malformed text is refused.

## 3. Context bundle (schema `shall.workContext.v1`, version 1)

| Field | Required | Shape / allowed values | Meaning |
|---|---|---|---|
| `schema` | yes (validator) | `'shall.workContext.v1'` | schema id |
| `schemaVersion` | yes (validator) | `1` | schema version |
| `tenantId` | yes | non-empty text | tenant scope |
| `workspace` | yes | WorkRef of kind `workspace` | workspace scope |
| `portfolio` | no (default `null`) | WorkRef of kind `portfolio` or `null` | optional explicit link only |
| `portfolioLink` | follows `portfolio` | `{ explicit: true, linkedByPrincipalId, linkedByOperationId }` or `null` | proves the portfolio link is opt-in and names the operation that made it |
| `ownership` | yes | `{ ownerType: 'principal'|'organization'|'tenant', ownerId }` | **descriptive metadata only**; never authorization |
| `visibility` | yes | `{ scope: 'private'|'workspace'|'tenant' }` | recorded audience label only; never an access grant |
| `authorization` | yes | `{ principalId, tenantId, basis, decisionRef }` | reference to an authorization decision made elsewhere; `tenantId` must equal the context tenant |
| `classification` | yes | `public`/`internal`/`confidential`/`highly_confidential`/`unknown` | sensitivity classification, aligned with `EGRESS_CLASSIFICATIONS` |
| `permittedRegion` | yes | lowercase label matching `[a-z0-9][a-z0-9._:-]{0,63}` | permitted region label; `'unrestricted'` is the legacy default |
| `provenance` | yes | `{ origin: user|agent|system|import|legacy-import, sourceRef, recordedBy? , recordedAt? }` | origin of the context values; `recordedAt` must be ISO-8601 UTC |
| `version` | yes | integer ≥ 1 | context version; must strictly advance on propagation when supplied |
| `revision` | yes | non-empty text | opaque source revision label |
| `costReservationId` | no (default `null`) | text or `null` | existing cost reservation reference to carry |
| `runId` | no (default `null`) | text or `null` | run reference to carry |
| `attempt` | no (default `null`) | integer ≥ 1 or `null` | run attempt to carry |
| `auditCorrelationId` | yes | non-empty text | audit correlation reference to carry |
| `operationId` | yes | non-empty text | current (immutable) operation ID; equals the lineage tip |
| `lineage` | no at creation (default genesis) | non-empty array of `{ operationId, parentOperationId }` | contiguous parent chain from genesis to `operationId` |

`authorization.basis` is one of `session`, `explicit-grant`,
`service-principal`, `legacy-claim`. `legacy-claim` is only produced by v0
migration and marks a preserved legacy principal **without** upgrading it to a
verified decision. This module checks none of these bases and grants nothing.

ID/text limits are explicit: IDs/principal/tenant/operation/audit references
are trimmed text ≤ 200 characters with no control characters; `sourceRef` and
`decisionRef` ≤ 300; `permittedRegion` ≤ 64; `revision` ≤ 200; `recordedAt`
must parse as ISO-8601 UTC. All strings must be pre-trimmed.

## 4. Invariants (fail closed with `WorkContextSeamError.code`)

1. **Standalone is the default.** `portfolio` and `portfolioLink` may be omitted
   or `null`. A non-null portfolio requires `portfolioLink.explicit === true`
   and a `linkedByOperationId` that exists in the lineage; a link without a
   portfolio is refused. Absent optional fields normalize to `null` and digest
   the same as their explicit-null form.
2. **Ownership ≠ visibility ≠ authorization.** All three are separate shapes.
   Passing an ownership object or ownership-claim fields (`ownerId`,
   `ownerType`, `owner`, `owners`, `isOwner`, `ownership`, `ownedBy`) as
   authorization, using an ownership `basis`, or a `decisionRef` starting with
   `ownership:` throws `WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION`. A missing
   authorization fails `WORK_CONTEXT_REQUIRED_FIELD` even when ownership and
   `visibility.scope: 'tenant'` are present. The same principal may be owner and
   acting principal only when a separate explicit authorization object with its
   own `decisionRef` is supplied. There is no function in this module that
   turns ownership or visibility into access.
3. **Tenant/workspace scope.** `authorization.tenantId` must equal the context
   `tenantId` (otherwise `WORK_CONTEXT_TENANT_MISMATCH`). Tenant and workspace
   cannot change through propagation or portfolio linking
   (`WORK_CONTEXT_SCOPE_IMMUTABLE`). `assertSameWorkScope(a, b)` throws
   `WORK_CONTEXT_TENANT_MISMATCH` or `WORK_CONTEXT_WORKSPACE_MISMATCH`; an
   operation ledger cannot span tenants/workspaces.
4. **Immutable lineage and operation IDs.** `lineage` is a non-empty contiguous
   parent chain, first `parentOperationId: null`, each later parent equals the
   previous operation, no repeated operation ID, and the tip must equal the
   context `operationId`. Reusing an operation ID already in the lineage throws
   `WORK_CONTEXT_OPERATION_REPLAYED`. `assertOperationImmutability(previous,
   candidate)` refuses the same operation ID with a different digest
   (`WORK_CONTEXT_OPERATION_MUTATED`) and refuses a candidate that does not keep
   the previous lineage as an unchanged prefix (`WORK_CONTEXT_LINEAGE_REWRITTEN`).
   `verifyOperationLedger(contexts)` checks the same rules (plus scope
   constancy) over an ordered ledger and returns `{ ok, count, operationIds,
   tipDigest }`.
5. **Propagation inherits, overrides only the allowed bundle fields, and never
   mutates.** `propagateWorkContext(context, { operationId, ... })` returns a
   new deeply-frozen context. Allowed overrides are exactly
   `WORK_CONTEXT_PROPAGATION_FIELDS` = `authorization`, `classification`,
   `permittedRegion`, `provenance`, `version`, `revision`, `costReservationId`,
   `runId`, `attempt`, `auditCorrelationId`, plus a fresh `operationId`. All
   other fields are inherited. `version` defaults to parent + 1; a supplied
   `version` must be strictly greater (`WORK_CONTEXT_VERSION_NOT_ADVANCED`).
   Tenant, workspace, ownership, visibility, portfolio, portfolioLink, schema
   and lineage are immutable within a lineage. The parent object is never
   changed (it is already frozen; inputs to create/validate are left untouched).
6. **Digest.** `digestWorkContext(context)` returns a 64-hex SHA-256 over
   canonical JSON (object keys sorted recursively) of the validated normalized
   context; it is key-order independent, identical for equal content and
   changes when any material field/lineage changes. `canonicalWorkContextJson`
   exposes the exact canonical text. This is a content digest, not a signature
   or proof of origin.
7. **Unknown fields fail closed.** At the root and inside `workspace`,
   `portfolio`, `portfolioLink`, `ownership`, `visibility`, `authorization`,
   `provenance` and `lineage[]` any unexpected key throws
   `WORK_CONTEXT_UNKNOWN_FIELD` with a dotted `path`. Legacy v0 input and
   propagation/link objects are equally strict.

### Portfolio link is a label, not membership authority

`linkPortfolioToContext(context, { operationId, portfolio, linkedByPrincipalId, ... })`
is the only way a portfolio link enters a lineage. It appends a lineage entry,
records the explicit link with that operation as `linkedByOperationId`, allows
the same propagation overrides, and leaves the parent untouched. Relinking an
already-linked lineage throws `WORK_CONTEXT_PORTFOLIO_ALREADY_LINKED` (use a
fresh context root if a different link is ever authorized).

Any link/link-candidate key in `WORK_CONTEXT_PORTFOLIO_ACCESS_KEYS` (`grants`,
`permissions`, `access`, `roles`, `scopes`, `repositories`, `repositoryIds`,
`credentials`, `memory`, `memoryScopes`, model/dataset-like access names, …)
throws `WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED`; top-level portfolio membership
grant keys (`portfolioMembership`, `portfolioGrants`, `portfolioAccess`,
`portfolioPermissions`) are refused the same way. Other unknown link keys fail
`WORK_CONTEXT_UNKNOWN_FIELD`. Parent/tenant/workspace/ownership/visibility/
lineage still cannot be changed by a link. No credentials, repositories,
memory scopes or roles are ever read, stored or derived here.

## 5. Versioned compatibility and migration

* Current: `WORK_CONTEXT_SCHEMA = 'shall.workContext.v1'`,
  `WORK_CONTEXT_SCHEMA_VERSION = 1`.
* Legacy: `LEGACY_WORK_CONTEXT_SCHEMA = 'shall.workspaceContext.v0'`,
  `LEGACY_WORK_CONTEXT_SCHEMA_VERSION = 0`. Its allowed fields are
  `schema?`, `schemaVersion?`, `tenantId`, `workspaceId`, `ownerId`,
  `principalId`, `visibility`, `classification?`, `permittedRegion?`,
  `provenance?`, `version?`, `revision?`, `costReservationId?`, `runId?`,
  `attempt?`, `auditCorrelationId?`, `operationId?`. A document with neither
  schema marker is also treated as v0 legacy.
* `migrateWorkContext(input)` accepts v0 (migrates) and v1 (validates and
  returns canonical), and refuses every other schema/version with
  `WORK_CONTEXT_UNSUPPORTED_SCHEMA`. It is deterministic and idempotent.

v0 → v1 mapping (all values frozen):

| v0 | v1 |
|---|---|
| `workspaceId` | `workspace: { kind: 'workspace', id: workspaceId }` (ID unchanged) |
| (absent) | `portfolio: null`, `portfolioLink: null` — **standalone** |
| `ownerId` | `ownership: { ownerType: 'principal', ownerId }` — descriptive only |
| `principalId` + `tenantId` | `authorization: { principalId, tenantId, basis: 'legacy-claim', decisionRef: 'legacy:workspaceContext/v0' }` |
| `visibility` string | `visibility: { scope }` |
| `classification` absent | `'internal'` |
| `permittedRegion` absent | `'unrestricted'` |
| `provenance` absent | `{ origin: 'legacy-import', sourceRef: 'shall.workspaceContext.v0' }` |
| `version` absent | `1` |
| `revision` absent | `'legacy-0'` |
| `costReservationId`/`runId`/`attempt` absent | `null` |
| `operationId` absent | deterministic `legacy-op-<24 hex>` from the legacy payload |
| `auditCorrelationId` absent | deterministic `legacy-audit-<24 hex>` from the legacy payload |
| (absent) | `lineage: [{ operationId, parentOperationId: null }]` |

**Ownership never becomes authorization during migration.** A v0 record must
carry a separate `principalId`; if it only has `ownerId`, migration throws
`WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION` at path `principalId`. Unknown v0
fields (including `portfolio`) fail closed; no v0 context is granted a
portfolio implicitly.

## 6. Public API

| Export | Purpose |
|---|---|
| `WORK_REF_KINDS`, `WORK_REF_OPTIONAL_KINDS`, `WORK_REF_PREFIXES` | kind vocabulary / optional kinds / deterministic prefixes |
| `makeWorkRef`, `stableWorkId`, `formatWorkRef`, `parseWorkRef`, `workRefKey`, `sameWorkRef` | typed refs and deterministic stable IDs |
| `createWorkContext(input)` | build canonical frozen v1 context |
| `validateWorkContext(context)` | strict v1 validation → normalized frozen context |
| `migrateWorkContext(input)` | v0→v1 or v1 validation (compat entry point) |
| `canonicalWorkContextJson(context)`, `digestWorkContext(context)` | canonical JSON / SHA-256 content digest |
| `propagateWorkContext(context, changes)` | append-only child operation context |
| `linkPortfolioToContext(context, link)` | explicit optional portfolio link |
| `assertSameWorkScope(left, right)` | tenant/workspace equality or coded throw |
| `assertOperationImmutability(previous, candidate)` | operation ID / lineage immutability check |
| `verifyOperationLedger(contexts)` | ordered ledger verification |
| constants `WORK_CONTEXT_SCHEMA`, `WORK_CONTEXT_SCHEMA_VERSION`, `LEGACY_WORK_CONTEXT_SCHEMA`, `LEGACY_WORK_CONTEXT_SCHEMA_VERSION`, `SUPPORTED_WORK_CONTEXT_SCHEMA_VERSIONS`, `WORK_CONTEXT_DIGEST_ALGORITHM`, `WORK_CONTEXT_CLASSIFICATIONS`, `WORK_CONTEXT_VISIBILITY_SCOPES`, `WORK_CONTEXT_AUTHORIZATION_BASES`, `WORK_CONTEXT_OWNERSHIP_TYPES`, `WORK_CONTEXT_PROVENANCE_ORIGINS`, `WORK_CONTEXT_PORTFOLIO_ACCESS_KEYS`, `WORK_CONTEXT_PROPAGATION_FIELDS`, `WORK_CONTEXT_SEAMS_SCHEMA` | enums and limits |
| `WorkContextSeamError` | `{ code, path, details }` |

Error codes: `WORK_CONTEXT_REQUIRED_FIELD`, `WORK_CONTEXT_INVALID_FIELD`,
`WORK_CONTEXT_UNKNOWN_FIELD`, `WORK_CONTEXT_INVALID_WORK_REF`,
`WORK_CONTEXT_INVALID_WORK_REF_KIND`, `WORK_CONTEXT_UNSUPPORTED_SCHEMA`,
`WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION`, `WORK_CONTEXT_TENANT_MISMATCH`,
`WORK_CONTEXT_WORKSPACE_MISMATCH`, `WORK_CONTEXT_SCOPE_IMMUTABLE`,
`WORK_CONTEXT_OPERATION_REPLAYED`, `WORK_CONTEXT_OPERATION_MUTATED`,
`WORK_CONTEXT_LINEAGE_INVALID`, `WORK_CONTEXT_LINEAGE_REWRITTEN`,
`WORK_CONTEXT_VERSION_NOT_ADVANCED`, `WORK_CONTEXT_PORTFOLIO_LINK_REQUIRED`,
`WORK_CONTEXT_PORTFOLIO_LINK_NOT_EXPLICIT`,
`WORK_CONTEXT_PORTFOLIO_LINK_WITHOUT_PORTFOLIO`,
`WORK_CONTEXT_PORTFOLIO_LINK_INVALID`,
`WORK_CONTEXT_PORTFOLIO_ALREADY_LINKED`,
`WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED`.

## 7. Test evidence (fixture tests, synthetic values only)

New suite: `packages/shall-product/test/workContextSeams.test.js` — **23 tests,
0 fail**. Required-behavior → test coverage:

| Required behavior | Tests |
|---|---|
| backward compatibility, existing standalone workspaces | "existing workspaces default standalone…", "v1 contexts that omit optional portfolio/run/cost fields…", the three legacy v0 migration tests |
| stable ID/ref round-trip for all 13 kinds | "all thirteen reference kinds…", "typed refs round-trip…" |
| ownership ≠ visibility/auth | "ownership can never be supplied as or converted into authorization", "ownership, visibility and authorization stay independent…" |
| cross-tenant blocked | "cross-tenant contexts are blocked at validation, propagation and scope comparison", ledger cross-tenant case |
| required context fields | "every required context field is enforced with its path", "field values are enumerated/typed…" |
| propagation without mutation | "propagation inherits the bundle, applies explicit overrides and never mutates the parent", "propagation refuses replayed operation IDs, scope changes, version regressions…", "inputs are never mutated and every returned structure is deeply frozen" |
| context digest | "context digest is deterministic SHA-256 over canonical JSON and is key-order independent" |
| optional portfolio explicit link | "a portfolio is an opt-in explicit link…", "linkPortfolioToContext links explicitly…", "portfolio links/membership never imply repository, credential, memory or other access" |
| immutable lineage/operation IDs | "lineage must be a contiguous, unique, tip-consistent parent chain", "operation IDs are immutable…" |
| unknown fields fail closed | "unknown fields fail closed at the root and in every nested shape", plus unknown-field cases in migration/propagation/link |
| no capability/profile placeholder | "seam identity is versioned and exposes no capability/profile or portfolio feature API" |

Verification commands were run from the assigned worktree on branch
`swarm/v10-v9-compatible-context-seams` at base `f188230`:

```bash
node --test packages/shall-product/test/workContextSeams.test.js
npm test --workspace packages/shall-product
npm test
npm run secret-scan
```

Recorded results (2026-12-23, local working tree on the worker branch):

* `node --test packages/shall-product/test/workContextSeams.test.js` — **23
  tests, 23 pass, 0 fail**.
* `npm test --workspace packages/shall-product` — **1152 tests, 1152 pass, 0
  fail**.
* `npm test` (all workspaces) — exit 0; **3154 tests, 3105 pass, 49 skipped, 0
  fail, 0 cancelled, 0 todo across 26 workspace test runs**. (The 49 skipped are
  pre-existing platform-conditional skips, not in the new suite which has none.)
* `npm run secret-scan` — exit 0; **1499 tracked text files, 0 findings**
  (current tree only; run before the three new files were staged/tracked).

The full suite rewrites timestamps in
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a test side
effect; that file was restored with `git checkout --` after the run, so the
commit contains only the three new files of this workstream. These are local
fixture test results only — no installed-build, device, deployment or
cross-tenant runtime proof is claimed.

## 8. Deliberate limits and non-goals

* **No V9 feature:** no portfolio CRUD/membership/roles/roll-up, no workspace
  profiles, cross-repo graph, governance, memory, data engineering, ML,
  simulation/capture, worker enrollment/capability profile or self-healing.
  No capability-profile placeholder is added.
* **No persistence/wiring:** this is an unwired pure seam. No table, migration
  file, route, client or existing module is modified; there is no store lookup,
  membership check or revocation listener. A later gated integration task must
  still supply those.
* **No authorization decision:** `authorization` is only a reference. The seam
  does not verify sessions/grants, check roles, revoke access, or decide whether
  a principal may act. It only refuses to accept ownership or portfolio
  membership as a substitute for an explicit authorization reference.
* **Labels are not enforcement:** `classification`, `permittedRegion`,
  `visibility` and `costReservationId` are carried, not enforced. Egress policy,
  spending authority and authorization must still enforce them at their gates.
* **No authenticity claim:** the digest is content integrity over canonical
  JSON, not a signature or trusted timestamp. Callers must persist it in an
  audit store they trust.
* **Self-consistency only for tenant scope:** without a store, cross-tenant
  blocking means the authorization tenant must match the context tenant, tenant
  and workspace cannot change in a lineage/ledger, and scope comparisons throw.
  Verifying that a workspace ID actually belongs to that tenant is the job of a
  later store-backed integration.
* **No clock/randomness/IO:** legacy defaults are derived deterministically
  from the payload; callers that need wall-clock provenance must supply their
  own `recordedAt`/`revision`/IDs.

## 9. Integration guidance (deferred, for the lead)

1. Call `migrateWorkContext` at any future boundary that reads an old
   standalone workspace context; store only the canonical v1 form.
2. At a run/attempt boundary, `propagateWorkContext(parent, { operationId,
   runId, attempt, costReservationId, auditCorrelationId, authorization? })` and
   keep `digestWorkContext` in the audit record; `verifyOperationLedger` can
   re-check a stored sequence.
3. Resolve all authorization through the existing authorization core
   (`principalAuthorization.js`) before constructing the reference. Never map
   `ownership` or `visibility` into an authorization decision.
4. Link a portfolio only through `linkPortfolioToContext` after an owner-driven
   decision outside this seam; treat the link as a label only.
