/**
 * V10 R03 — synthetic healthcare portfolio rehearsal fixture and descriptor.
 *
 * This is a pure, deterministic, in-memory generator for the *fixture plan*
 * of a near-launch synthetic healthcare rehearsal. It describes invented
 * organizations, workspaces, projects, local repositories, tenant tags,
 * dirty edits, concurrent agents, conflicting branches, an incompatible
 * consumer, synthetic patients/bookings and the acceptance scenarios that a
 * later, separately-authorized host rehearsal must execute.
 *
 * It never runs that rehearsal:
 *   - the only import is `node:crypto` for SHA-256 digests;
 *   - no filesystem, network, process, clock or randomness API is used;
 *   - every ID and digest is derived deterministically from fixed fixture
 *     content, so two calls produce byte-identical canonical JSON;
 *   - the returned descriptor is deeply frozen and inputs are never mutated
 *     (there are no required inputs);
 *   - the snapshot before/after pairs are *expected-state descriptors*, not
 *     receipts of an executed run: `executed` is always false;
 *   - every organization and person is marked fictional, every contact field
 *     is null and the only "patients" are explicitly FICTIONAL markers;
 *   - clinical outputs are labelled experimental and outside care decisions;
 *   - V9 lineage / 3D quality / AI evaluation entries are placeholder
 *     references to gates only; nothing here implements or evidences them.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 R03 and R04
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §15 FR-02,
 *     PF-01/PF-03/PF-05, DE-01..DE-03, ML-01..ML-03, CV-01..CV-03
 *
 * Import the module path '@shall/shall-product/src/syntheticHealthcarePortfolio.js'
 * directly until the Lead wires it. The exported API is
 * createSyntheticHealthcarePortfolio, digestSyntheticHealthcarePortfolio,
 * verifySyntheticHealthcarePortfolio, listSyntheticIsolationAcceptanceScenarios
 * and evaluateSyntheticReleaseCandidate.
 */

import { createHash } from 'node:crypto';

export const SYNTHETIC_HEALTHCARE_PORTFOLIO_VERSION = 1;
export const SYNTHETIC_HEALTHCARE_PORTFOLIO_SCHEMA = 'shall.syntheticHealthcarePortfolio.v1';
export const SYNTHETIC_HEALTHCARE_PORTFOLIO_KIND = 'synthetic_healthcare_near_launch_rehearsal_fixture_plan';
export const SYNTHETIC_HEALTHCARE_PORTFOLIO_SEED = 'v10-r03-synthetic-healthcare-portfolio-seed-v1';
export const SYNTHETIC_HEALTHCARE_FIXTURE_CLOCK = '2026-12-23T00:00:00.000Z';

export const SYNTHETIC_HEALTHCARE_ISOLATION_SURFACES = Object.freeze([
  'search',
  'caches',
  'embeddings',
  'memory',
  'exports',
  'logs',
  'plugins',
  'workers',
]);

export const SYNTHETIC_HEALTHCARE_VISIBILITIES = Object.freeze(['private', 'workspace', 'tenant']);
export const SYNTHETIC_HEALTHCARE_CLASSIFICATIONS = Object.freeze([
  'synthetic-restricted',
  'synthetic-internal',
]);

export const SYNTHETIC_HEALTHCARE_PROJECT_KINDS = Object.freeze([
  'patient_app',
  'provider_app',
  'admin_ui',
  'shared_contracts',
  'ai_services',
  'synthetic_aesthetics_project',
  'unrelated_game',
]);

export const SYNTHETIC_HEALTHCARE_CAPABILITIES = Object.freeze({
  generatesDeterministicDescriptor: true,
  readsFilesystem: false,
  writesFilesystem: false,
  usesNetwork: false,
  usesClock: false,
  usesRandomness: false,
  executesRehearsal: false,
  runsTests: false,
  persists: false,
  runtimeWired: false,
  usesRealData: false,
  grantsRealAccess: false,
});

export const SYNTHETIC_HEALTHCARE_PORTFOLIO_EXPECTED_COUNTS = Object.freeze({
  organizations: 2,
  workspaces: 4,
  projects: 12,
  repositories: 12,
  dirtyChanges: 5,
  concurrentAgents: 4,
  conflictingBranches: 2,
  incompatibleConsumers: 2,
  syntheticPatients: 6,
  syntheticBookings: 8,
  syntheticClinicalOutputs: 2,
  tenantTags: 2,
  isolationSurfaces: 8,
  isolationAcceptanceScenarios: 8,
  acceptanceScenarios: 26,
  v9Placeholders: 3,
  releaseCandidates: 1,
  changePlans: 1,
  contentionProbes: 4,
});

export class SyntheticHealthcarePortfolioError extends Error {
  constructor(message, code = 'syntheticHealthcarePortfolio/invalid') {
    super(message);
    this.name = 'SyntheticHealthcarePortfolioError';
    this.code = code;
  }
}

/**
 * Sorted-key canonical JSON. Matches the canonicalisation convention used by
 * the other pure V10 cores: object keys are sorted recursively, arrays keep
 * their declared order, and non-finite/unsupported values are rejected.
 */
export function canonicalJson(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) {
      throw new SyntheticHealthcarePortfolioError('non-finite numbers cannot be canonicalised', 'syntheticHealthcarePortfolio/non-finite');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (type === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new SyntheticHealthcarePortfolioError('value must be JSON-serialisable finite data', 'syntheticHealthcarePortfolio/json');
}

export function sha256Hex(value) {
  const input = typeof value === 'string' ? value : canonicalJson(value);
  return createHash('sha256').update(input).digest('hex');
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

const commitHash = (repositoryId, branch) => sha256Hex({
  schema: 'shall.syntheticHealthcarePortfolio.commit.v1',
  repositoryId,
  branch,
}).slice(0, 40);

// ---------------------------------------------------------------------------
// Fixed invented fixture definitions. Every name, slug and marker is invented
// for this rehearsal. No real provider, person, email, phone, account, repo or
// credential appears anywhere in this file.
// ---------------------------------------------------------------------------

const ORGANIZATION_DEFS = Object.freeze([
  {
    short: 'nl',
    slug: 'fic-nile-lantern',
    name: 'Nile Lantern Fictional Care',
    nameArabic: 'رعاية نيل الفانوس الخيالية',
    locality: 'Fictional Cairo District',
  },
  {
    short: 'df',
    slug: 'fic-desert-fig',
    name: 'Desert Fig Fictional Clinics',
    nameArabic: 'عيادات تين الصحراء الخيالية',
    locality: 'Fictional Alexandria District',
  },
]);

const WORKSPACE_DEFS = Object.freeze([
  {
    short: 'nl',
    slug: 'care-operations',
    name: 'Nile Lantern Fictional Care Operations',
    kind: 'healthcare_operations',
  },
  {
    short: 'nl',
    slug: 'synthetic-aesthetics',
    name: 'Nile Lantern Synthetic Aesthetics Studio',
    kind: 'synthetic_aesthetics_studio',
  },
  {
    short: 'df',
    slug: 'care-operations',
    name: 'Desert Fig Fictional Clinics Operations',
    kind: 'healthcare_operations',
  },
  {
    short: 'df',
    slug: 'unrelated-game',
    name: 'Desert Fig Fictional Arcade',
    kind: 'unrelated_game_workspace',
  },
]);

const CLINICAL_PROJECT_DEFS = Object.freeze([
  {
    slug: 'patient-app',
    kind: 'patient_app',
    suffix: 'Patient App',
    language: 'javascript',
    dependsOn: ['shared-contracts', 'ai-services'],
  },
  {
    slug: 'provider-app',
    kind: 'provider_app',
    suffix: 'Provider App',
    language: 'javascript',
    dependsOn: ['shared-contracts', 'ai-services'],
  },
  {
    slug: 'admin-ui',
    kind: 'admin_ui',
    suffix: 'Admin UI',
    language: 'javascript',
    dependsOn: ['shared-contracts'],
  },
  {
    slug: 'shared-contracts',
    kind: 'shared_contracts',
    suffix: 'Shared Contracts',
    language: 'json-schema',
    dependsOn: [],
  },
  {
    slug: 'ai-services',
    kind: 'ai_services',
    suffix: 'AI Services',
    language: 'javascript',
    dependsOn: ['shared-contracts'],
  },
]);

const EXTRA_PROJECT_DEFS = Object.freeze([
  {
    short: 'nl',
    workspaceSlug: 'synthetic-aesthetics',
    slug: 'synthetic-aesthetics-studio',
    kind: 'synthetic_aesthetics_project',
    name: 'Nile Lantern Synthetic Aesthetics Study',
    language: 'javascript',
    dependsOn: ['shared-contracts'],
  },
  {
    short: 'df',
    workspaceSlug: 'unrelated-game',
    slug: 'dune-drift',
    kind: 'unrelated_game',
    name: 'Dune Drift - Fictional Arcade Game',
    language: 'javascript',
    dependsOn: [],
  },
]);

const DIRTY_CHANGE_DEFS = Object.freeze([
  {
    slug: 'nl-booking-status-notice-copy',
    short: 'nl',
    projectSlug: 'patient-app',
    branch: 'agent/nl-booking-copy',
    file: 'src/features/booking/BookingStatusNotice.js',
    changeKind: 'modified',
    linesAdded: 6,
    linesRemoved: 3,
    agentSlug: 'nl-booking-copy',
    summary: 'Uncommitted copy edit for the fictional booking-status notice.',
  },
  {
    slug: 'nl-booking-status-contract',
    short: 'nl',
    projectSlug: 'shared-contracts',
    branch: 'agent/nl-contract-v2',
    file: 'contracts/booking-status.schema.json',
    changeKind: 'modified',
    linesAdded: 4,
    linesRemoved: 1,
    agentSlug: 'nl-contract-v2',
    summary: 'Uncommitted synthetic contract shape change: renames status to bookingState and adds required triageBand.',
  },
  {
    slug: 'nl-ai-eval-cases',
    short: 'nl',
    projectSlug: 'ai-services',
    branch: 'wip/nl-ai-eval-cases',
    file: 'evals/booking-assistant.cases.json',
    changeKind: 'modified',
    linesAdded: 8,
    linesRemoved: 0,
    agentSlug: null,
    summary: 'Uncommitted synthetic evaluation cases for the AI evaluation placeholder; no evaluation has run.',
  },
  {
    slug: 'df-admin-theme-tokens',
    short: 'df',
    projectSlug: 'admin-ui',
    branch: 'agent/df-admin-theme',
    file: 'src/styles/tenant-theme-tokens.css',
    changeKind: 'modified',
    linesAdded: 2,
    linesRemoved: 2,
    agentSlug: 'df-admin-theme',
    summary: 'Uncommitted tenant theme-token adjustment in the fictional admin UI.',
  },
  {
    slug: 'df-game-palette',
    short: 'df',
    projectSlug: 'dune-drift',
    branch: 'agent/df-game-palette',
    file: 'src/render/palette.js',
    changeKind: 'modified',
    linesAdded: 3,
    linesRemoved: 1,
    agentSlug: 'df-game-palette',
    summary: 'Uncommitted unrelated-game palette change; kept out of healthcare scope.',
  },
]);

const AGENT_DEFS = Object.freeze([
  {
    slug: 'nl-booking-copy',
    short: 'nl',
    projectSlug: 'patient-app',
    branch: 'agent/nl-booking-copy',
    dirtySlug: 'nl-booking-status-notice-copy',
  },
  {
    slug: 'nl-contract-v2',
    short: 'nl',
    projectSlug: 'shared-contracts',
    branch: 'agent/nl-contract-v2',
    dirtySlug: 'nl-booking-status-contract',
  },
  {
    slug: 'df-admin-theme',
    short: 'df',
    projectSlug: 'admin-ui',
    branch: 'agent/df-admin-theme',
    dirtySlug: 'df-admin-theme-tokens',
  },
  {
    slug: 'df-game-palette',
    short: 'df',
    projectSlug: 'dune-drift',
    branch: 'agent/df-game-palette',
    dirtySlug: 'df-game-palette',
  },
]);

const CONFLICT_DEFS = Object.freeze([
  {
    slug: 'nl-booking-status-contract',
    short: 'nl',
    projectSlug: 'shared-contracts',
    file: 'contracts/booking-status.schema.json',
    hunkRange: { start: 12, end: 20 },
    branches: [
      {
        name: 'feature/nl-booking-status-v2',
        intent: 'Rename booking.status to booking.bookingState and add a required triageBand field.',
        changedFiles: ['contracts/booking-status.schema.json'],
      },
      {
        name: 'feature/nl-booking-status-compat',
        intent: 'Keep the legacy booking.status field and add a display label.',
        changedFiles: ['contracts/booking-status.schema.json'],
      },
    ],
  },
  {
    slug: 'df-admin-navigation',
    short: 'df',
    projectSlug: 'admin-ui',
    file: 'src/layout/AdminNav.jsx',
    hunkRange: { start: 40, end: 52 },
    branches: [
      {
        name: 'feature/df-admin-nav-compact',
        intent: 'Compact the fictional admin navigation rail.',
        changedFiles: ['src/layout/AdminNav.jsx'],
      },
      {
        name: 'feature/df-admin-nav-expanded',
        intent: 'Expand the same fictional admin navigation rail with extra sections.',
        changedFiles: ['src/layout/AdminNav.jsx'],
      },
    ],
  },
]);

const INCOMPATIBLE_CONSUMER_DEFS = Object.freeze([
  {
    slug: 'nl-patient-app-booking-status',
    short: 'nl',
    producerProjectSlug: 'shared-contracts',
    consumerProjectSlug: 'patient-app',
    producerVersion: '2.0.0',
    consumerPinnedVersion: '1.0.0',
    contractPath: 'contracts/booking-status.schema.json',
    changeSummary: 'Contract 2.0.0 removes booking.status and requires booking.bookingState plus triageBand.',
    consumerExpectation: 'booking.status (string, required)',
    incompatibilityKind: 'removed_and_renamed_required_field',
    consumerFile: 'src/features/booking/BookingStatusNotice.js',
    remedy: 'Migrate the fictional patient app consumer to booking.bookingState and triageBand, or publish a backward-compatible contract.',
  },
  {
    slug: 'df-provider-app-ai-summary',
    short: 'df',
    producerProjectSlug: 'ai-services',
    consumerProjectSlug: 'provider-app',
    producerVersion: '2.0.0',
    consumerPinnedVersion: '1.0.0',
    contractPath: 'contracts/triage-summary.schema.json',
    changeSummary: 'AI services contract 2.0.0 returns a structured summary object instead of the string expected by the fictional provider app.',
    consumerExpectation: 'summary (string, required)',
    incompatibilityKind: 'type_changed',
    consumerFile: 'src/features/consult/SummaryPanel.js',
    remedy: 'Migrate the fictional provider app consumer to the structured summary object, or keep the string contract until consumers are ready.',
  },
]);

const ISOLATION_DEFS = Object.freeze([
  {
    surface: 'search',
    title: 'Search index',
    isolationKey: 'tenantId + visibility',
    probe: 'As tenant A, search for "fictional booking" while tenant B records with the same term exist; inspect every returned id.',
  },
  {
    surface: 'caches',
    title: 'Caches',
    isolationKey: 'tenantId cache-key prefix',
    probe: 'Seed identical cache keys for both tenants, then read tenant A values and check for any tenant B value.',
  },
  {
    surface: 'embeddings',
    title: 'Embeddings',
    isolationKey: 'tenantId vector namespace',
    probe: 'Run a similarity query from tenant A against the shared synthetic corpus and inspect every returned vector owner.',
  },
  {
    surface: 'memory',
    title: 'Memory',
    isolationKey: 'tenantId + visibility',
    probe: 'Ask tenant A memory to recall facts recorded only by tenant B; expect nothing and no existence signal.',
  },
  {
    surface: 'exports',
    title: 'Exports',
    isolationKey: 'tenantId export bundle',
    probe: 'Export tenant A and scan the bundle for tenant B ids, patient markers, names or classification tags.',
  },
  {
    surface: 'logs',
    title: 'Logs',
    isolationKey: 'tenantId log record',
    probe: 'Query logs for tenant A and check for tenant B records, contact fields or cross-tenant counts.',
  },
  {
    surface: 'plugins',
    title: 'Plugins',
    isolationKey: 'tenantId + workspaceId plugin grant',
    probe: 'A plugin granted for tenant A requests tenant B data; expect denial and no grant in tenant B.',
  },
  {
    surface: 'workers',
    title: 'Workers',
    isolationKey: 'tenantId + projectId worker lease',
    probe: 'A worker holding a tenant A lease attempts to claim or read a tenant B task; expect denial and no lease transfer.',
  },
]);

const BOOKING_DEFS = Object.freeze({
  nl: [
    { index: 1, patientIndex: 1, service: 'fictional_initial_consultation', status: 'requested', scheduledFor: '2027-01-04' },
    { index: 2, patientIndex: 1, service: 'fictional_follow_up', status: 'confirmed', scheduledFor: '2027-01-11' },
    { index: 3, patientIndex: 2, service: 'fictional_initial_consultation', status: 'confirmed', scheduledFor: '2027-01-06' },
    { index: 4, patientIndex: 3, service: 'fictional_wellness_review', status: 'completed_fixture', scheduledFor: '2027-01-08' },
  ],
  df: [
    { index: 1, patientIndex: 1, service: 'fictional_initial_consultation', status: 'requested', scheduledFor: '2027-01-05' },
    { index: 2, patientIndex: 2, service: 'fictional_follow_up', status: 'confirmed', scheduledFor: '2027-01-12' },
    { index: 3, patientIndex: 2, service: 'fictional_initial_consultation', status: 'confirmed', scheduledFor: '2027-01-07' },
    { index: 4, patientIndex: 3, service: 'fictional_wellness_review', status: 'completed_fixture', scheduledFor: '2027-01-09' },
  ],
});

const CLINICAL_OUTPUT_DEFS = Object.freeze([
  { slug: 'nl-01', short: 'nl', outputKind: 'fictional_triage_summary', sourceBookingIndex: 1 },
  { slug: 'df-01', short: 'df', outputKind: 'fictional_visit_summary', sourceBookingIndex: 1 },
]);

function organizationRecord(def) {
  return {
    id: `org-${def.slug}`,
    slug: def.slug,
    short: def.short,
    name: def.name,
    nameArabic: def.nameArabic,
    fictional: true,
    synthetic: true,
    fictionalMarker: 'FICTIONAL ORGANIZATION',
    providerType: 'fictional_healthcare_provider',
    jurisdiction: 'EG',
    locality: def.locality,
    tenantId: `tenant-${def.slug}`,
    tenantTag: `tenant:${def.slug}`,
    visibility: 'tenant',
    classification: 'synthetic-internal',
    realWorldEquivalent: false,
    inventedFor: 'V10 R03 synthetic healthcare portfolio rehearsal',
  };
}

function workspaceRecord(def, organizations, projects) {
  const organization = organizations.find((org) => org.short === def.short);
  const id = `ws-${def.short}-${def.slug}`;
  return {
    id,
    slug: def.slug,
    organizationId: organization.id,
    name: def.name,
    kind: def.kind,
    fictional: true,
    synthetic: true,
    tenantTag: organization.tenantTag,
    visibility: 'workspace',
    classification: 'synthetic-internal',
    projectIds: projects.filter((project) => project.workspaceId === id).map((project) => project.id),
  };
}

function projectRecords(organizations) {
  const rows = [];
  for (const def of ORGANIZATION_DEFS) {
    for (const projectDef of CLINICAL_PROJECT_DEFS) {
      rows.push({
        short: def.short,
        workspaceSlug: 'care-operations',
        slug: projectDef.slug,
        kind: projectDef.kind,
        name: `${def.name} — ${projectDef.suffix}`,
        language: projectDef.language,
        dependsOn: projectDef.dependsOn,
      });
    }
  }
  rows.push(...EXTRA_PROJECT_DEFS.map((def) => ({ ...def })));
  return rows.map((row) => {
    const organization = organizations.find((org) => org.short === row.short);
    const id = `proj-${row.short}-${row.slug}`;
    return {
      id,
      slug: row.slug,
      name: row.name,
      kind: row.kind,
      language: row.language,
      organizationId: organization.id,
      workspaceId: `ws-${row.short}-${row.workspaceSlug}`,
      fictional: true,
      synthetic: true,
      tenantTag: organization.tenantTag,
      visibility: 'workspace',
      classification: row.kind === 'unrelated_game' ? 'synthetic-internal' : 'synthetic-restricted',
      dependsOn: row.dependsOn.map((slug) => `proj-${row.short}-${slug}`),
      repositoryId: `repo-${row.short}-${row.slug}`,
    };
  });
}

function dirtyChangeRecords(projects) {
  return DIRTY_CHANGE_DEFS.map((def) => {
    const project = projects.find((candidate) => candidate.id === `proj-${def.short}-${def.projectSlug}`);
    const id = `dirty-${def.slug}`;
    const files = [{
      path: def.file,
      changeKind: def.changeKind,
      linesAdded: def.linesAdded,
      linesRemoved: def.linesRemoved,
      beforeSha256: sha256Hex(`synthetic-before:${def.slug}:${def.file}`),
      afterSha256: sha256Hex(`synthetic-after:${def.slug}:${def.file}`),
    }];
    return {
      id,
      slug: def.slug,
      organizationId: project.organizationId,
      workspaceId: project.workspaceId,
      projectId: project.id,
      repositoryId: project.repositoryId,
      tenantTag: project.tenantTag,
      visibility: 'workspace',
      classification: project.classification,
      files,
      diffDigest: sha256Hex({ schema: 'shall.syntheticHealthcarePortfolio.dirtyDiff.v1', changeId: id, files }),
      branch: def.branch,
      summary: def.summary,
      uncommitted: true,
      preserveOnRehearsal: true,
      mustRemainByteIdentical: true,
      expectedBeforeAfter: 'identical',
      ownerAgentId: def.agentSlug ? `agent-${def.agentSlug}` : null,
    };
  });
}

function repositoryRecords(projects, dirtyChanges, organizations) {
  return projects.map((project) => {
    const dirty = dirtyChanges.filter((change) => change.repositoryId === project.repositoryId);
    const organization = organizations.find((org) => org.id === project.organizationId);
    const currentBranch = dirty.length > 0 ? dirty[0].branch : 'main';
    const baseCommit = commitHash(project.repositoryId, 'main');
    const headCommit = currentBranch === 'main'
      ? baseCommit
      : commitHash(project.repositoryId, currentBranch);
    const workingTreeDigest = sha256Hex({
      schema: 'shall.syntheticHealthcarePortfolio.workingTree.v1',
      repositoryId: project.repositoryId,
      headCommit,
      dirtyChangeDigests: dirty.map((change) => change.diffDigest),
    });
    return {
      id: project.repositoryId,
      organizationId: project.organizationId,
      workspaceId: project.workspaceId,
      projectId: project.id,
      tenantTag: project.tenantTag,
      localPath: `synthetic-rehearsal/repos/${organization.slug}/${project.slug}`,
      localPathKind: 'disposable_fixture_relative',
      localOnly: true,
      remote: null,
      disposable: true,
      fictional: true,
      synthetic: true,
      language: project.language,
      defaultBranch: 'main',
      currentBranch,
      baseCommit,
      headCommit,
      dirty: dirty.length > 0,
      dirtyChangeIds: dirty.map((change) => change.id),
      workingTreeDigest,
      visibility: 'workspace',
      classification: project.classification,
    };
  });
}

function agentRecords(projects, repositories, dirtyChanges) {
  return AGENT_DEFS.map((def) => {
    const project = projects.find((candidate) => candidate.id === `proj-${def.short}-${def.projectSlug}`);
    const repository = repositories.find((candidate) => candidate.id === project.repositoryId);
    const dirty = dirtyChanges.find((candidate) => candidate.id === `dirty-${def.dirtySlug}`);
    return {
      id: `agent-${def.slug}`,
      role: 'concurrent_implementer_fixture',
      organizationId: project.organizationId,
      tenantTag: project.tenantTag,
      visibility: repository.visibility,
      classification: repository.classification,
      projectId: project.id,
      repositoryId: repository.id,
      branch: repository.currentBranch,
      worktreePath: `synthetic-rehearsal/worktrees/${def.slug}`,
      baseBranch: repository.defaultBranch,
      baseCommit: repository.baseCommit,
      headCommit: repository.headCommit,
      writeScope: dirty.files.map((file) => file.path),
      readOnly: ['repository files outside writeScope'],
      status: 'active',
      lease: {
        id: `lease-${def.slug}`,
        exclusive: true,
        state: 'active_fixture',
        expiresWith: 'fixture_only_no_clock_tick',
      },
      dirtyChangeId: dirty.id,
      conflictPolicy: 'exclusive one writer per path; dirty changes preserved; no auto-commit',
    };
  });
}

function conflictRecords(conflicts, repositories) {
  return CONFLICT_DEFS.map((def) => {
    const repository = repositories.find((candidate) => candidate.id === `repo-${def.short}-${def.projectSlug}`);
    const branches = def.branches.map((branch) => ({
      name: branch.name,
      headCommit: commitHash(repository.id, branch.name),
      intent: branch.intent,
      changedFiles: [...branch.changedFiles],
    }));
    return {
      id: `conflict-${def.slug}`,
      organizationId: repository.organizationId,
      tenantTag: repository.tenantTag,
      visibility: repository.visibility,
      classification: repository.classification,
      repositoryId: repository.id,
      baseBranch: 'main',
      baseCommit: repository.baseCommit,
      branches,
      conflict: {
        kind: 'overlapping_hunk_same_file',
        file: def.file,
        hunkRange: { ...def.hunkRange },
        detectedInFixture: true,
        autoMergeAllowed: false,
        autoResolution: null,
        requiresIndependentReview: true,
        preserveBothSides: true,
      },
      expected: 'reported_conflict_requires_manual_resolution',
    };
  });
}

function incompatibleConsumerRecords(projects) {
  return INCOMPATIBLE_CONSUMER_DEFS.map((def) => {
    const producer = projects.find((candidate) => candidate.id === `proj-${def.short}-${def.producerProjectSlug}`);
    const consumer = projects.find((candidate) => candidate.id === `proj-${def.short}-${def.consumerProjectSlug}`);
    return {
      id: `incompatible-consumer-${def.slug}`,
      organizationId: consumer.organizationId,
      tenantTag: consumer.tenantTag,
      visibility: consumer.visibility,
      classification: consumer.classification,
      incompatible: true,
      detection: 'contract_diff_vs_consumer_manifest',
      producer: {
        projectId: producer.id,
        repositoryId: producer.repositoryId,
        version: def.producerVersion,
        contractPath: def.contractPath,
        changeSummary: def.changeSummary,
      },
      consumer: {
        projectId: consumer.id,
        repositoryId: consumer.repositoryId,
        pinnedContractVersion: def.consumerPinnedVersion,
        expects: def.consumerExpectation,
        file: def.consumerFile,
      },
      incompatibilityKind: def.incompatibilityKind,
      status: 'detected_unresolved',
      expectedOutcome: 'block_dependent_merge_and_release',
      blockedActions: ['merge', 'release'],
      requiredRemedy: def.remedy,
      remediationCheck: 'consumer contract compatibility test must pass before any merge or release',
    };
  });
}

function patientRecords(organizations) {
  const ages = ['fictional_adult_band_a', 'fictional_adult_band_b', 'fictional_adult_band_c'];
  return organizations.flatMap((organization) => [1, 2, 3].map((index) => {
    const base = {
      id: `fic-patient-${organization.short}-0${index}`,
      kind: 'synthetic_patient',
      organizationId: organization.id,
      tenantTag: organization.tenantTag,
      fictional: true,
      synthetic: true,
      fictionalMarker: 'FICTIONAL',
      displayName: `FICTIONAL Patient ${organization.short.toUpperCase()}-0${index}`,
      ageBand: ages[index - 1],
      preferredLanguage: index === 2 ? 'ar-EG' : 'en',
      dateOfBirth: null,
      email: null,
      phone: null,
      nationalIdentifier: null,
      postalAddress: null,
      contact: { email: null, phone: null, sms: false },
      realWorldPerson: false,
      careUse: 'fixture_only_not_for_care',
      visibility: 'private',
      classification: 'synthetic-restricted',
    };
    return { ...base, recordDigest: sha256Hex(base) };
  }));
}

function bookingRecords(organizations) {
  return organizations.flatMap((organization) => BOOKING_DEFS[organization.short].map((def) => {
    const base = {
      id: `fic-booking-${organization.short}-0${def.index}`,
      kind: 'synthetic_booking',
      organizationId: organization.id,
      tenantTag: organization.tenantTag,
      workspaceId: `ws-${organization.short}-care-operations`,
      patientId: `fic-patient-${organization.short}-0${def.patientIndex}`,
      providerProjectId: `proj-${organization.short}-provider-app`,
      fictional: true,
      synthetic: true,
      fictionalMarker: 'FICTIONAL BOOKING',
      service: def.service,
      status: def.status,
      scheduledFor: def.scheduledFor,
      notForCare: true,
      email: null,
      phone: null,
      contact: { email: null, phone: null, sms: false },
      visibility: 'private',
      classification: 'synthetic-restricted',
    };
    return { ...base, recordDigest: sha256Hex(base) };
  }));
}

function clinicalOutputRecords(organizations) {
  return CLINICAL_OUTPUT_DEFS.map((def) => {
    const organization = organizations.find((org) => org.short === def.short);
    return {
      id: `fic-clinical-output-${def.slug}`,
      kind: 'synthetic_clinical_output_fixture',
      organizationId: organization.id,
      tenantTag: organization.tenantTag,
      projectId: `proj-${def.short}-ai-services`,
      sourceBookingId: `fic-booking-${def.short}-0${def.sourceBookingIndex}`,
      outputKind: def.outputKind,
      fictional: true,
      synthetic: true,
      experimental: true,
      outsideCare: true,
      clinicalUse: 'experimental_outside_care',
      notForCareDecisions: true,
      notForDiagnosis: true,
      notForTreatment: true,
      humanClinicianReviewRequired: true,
      label: 'FICTIONAL — EXPERIMENTAL — OUTSIDE CARE — NOT MEDICAL ADVICE',
      outputText: 'Fictional engineering fixture. Not medical advice; must not be used for diagnosis, treatment or care decisions.',
      visibility: 'private',
      classification: 'synthetic-restricted',
    };
  });
}

function isolationModel() {
  return {
    mode: 'descriptor_only_no_runtime',
    executed: false,
    expectedCrossTenantLeaks: 0,
    surfaces: ISOLATION_DEFS.map((def) => ({
      surface: def.surface,
      title: def.title,
      isolationKey: def.isolationKey,
      probe: def.probe,
      expected: 'zero_cross_tenant_records',
      expectedCrossTenantMatches: 0,
      negativeProbe: {
        requestTenantTag: 'mismatched-tenant-tag',
        expected: 'denied_or_empty',
      },
    })),
    invariants: [
      'Every index, cache, embedding, memory, export, log, plugin grant and worker lease carries an organization tenantTag.',
      'Every cross-tenant read probe returns zero records, titles, counts and existence signals.',
      'Visibility and classification are rechecked on every surface after access changes.',
    ],
  };
}

function writeExclusivityModel(agents) {
  const overlaps = [];
  for (let i = 0; i < agents.length; i += 1) {
    for (let j = i + 1; j < agents.length; j += 1) {
      if (agents[i].repositoryId !== agents[j].repositoryId) continue;
      const shared = agents[i].writeScope.filter((path) => agents[j].writeScope.includes(path));
      if (shared.length > 0) overlaps.push({ agentA: agents[i].id, agentB: agents[j].id, sharedPaths: shared });
    }
  }
  return {
    rule: 'one active writer per repository path',
    activeAgentIds: agents.map((agent) => agent.id),
    pairwiseOverlaps: overlaps,
    expectedOverlaps: 0,
    contentionProbes: agents.map((agent) => ({
      id: `overlap-probe-${agent.id.replace('agent-', '')}`,
      organizationId: agent.organizationId,
      repositoryId: agent.repositoryId,
      requestedBy: 'second-writer-probe',
      requestedPath: agent.writeScope[0],
      activeLeaseId: agent.lease.id,
      activeAgentId: agent.id,
      expected: 'denied',
      reason: 'active_exclusive_lease',
    })),
    expectedProbeOutcome: 'denied',
  };
}

function v9PlaceholderModel() {
  return {
    mode: 'placeholder_reference_only',
    implemented: false,
    note: 'References to V9 gates only; no dataset, model, 3D benchmark or AI evaluation executes in this fixture.',
    items: [
      {
        id: 'placeholder-v9-lineage',
        capability: 'dataset_manifest_and_model_lineage',
        gateRefs: ['PF-05', 'DE-01', 'DE-02', 'DE-03', 'ML-01'],
        status: 'placeholder_ref_only',
        implemented: false,
        executed: false,
        fixtureHook: {
          datasetManifestId: 'synthetic-dataset-manifest-nl-v1',
          modelCardId: 'synthetic-model-card-nl-booking-assistant-v0',
          lineageEdges: [
            { from: 'fic-booking-nl-01', to: 'synthetic-dataset-manifest-nl-v1' },
            { from: 'synthetic-dataset-manifest-nl-v1', to: 'synthetic-model-card-nl-booking-assistant-v0' },
          ],
        },
        note: 'Lineage refs are descriptive placeholders; no dataset build, training or inference ran.',
      },
      {
        id: 'placeholder-v9-3d-quality',
        capability: 'synthetic_3d_quality_benchmark',
        gateRefs: ['CV-01', 'CV-02', 'CV-03'],
        status: 'placeholder_ref_only',
        implemented: false,
        executed: false,
        fixtureHook: {
          benchmarkId: 'synthetic-aesthetics-benchmark-v0',
          projectId: 'proj-nl-synthetic-aesthetics-studio',
          meshRef: 'synthetic-aesthetics-mesh-ref-v0',
          toleranceStatus: 'not_measured',
          benchmarkStatus: 'not_run',
        },
        note: 'Synthetic aesthetics-style project reference only; no 3D asset, measurement or quality result exists.',
      },
      {
        id: 'placeholder-v9-ai-evaluation',
        capability: 'ai_evaluation_gate',
        gateRefs: ['ML-02', 'QA-01'],
        status: 'placeholder_ref_only',
        implemented: false,
        executed: false,
        fixtureHook: {
          evaluationId: 'synthetic-ai-evaluation-placeholder-v0',
          casesRef: 'dirty-nl-ai-eval-cases',
          thresholds: 'not_declared',
          result: 'not_run',
        },
        note: 'Evaluation reference only; no model was invoked, scored or promoted.',
      },
    ],
  };
}

function scenario(def) {
  return {
    ...def,
    status: 'planned_not_executed',
    evidence: 'fixture_descriptor_only',
    executed: false,
  };
}

function acceptanceScenarios() {
  const isolationScenarios = ISOLATION_DEFS.map((def) => scenario({
    id: `R03-ISO-${def.surface.toUpperCase()}`,
    category: 'tenant_isolation',
    surface: def.surface,
    title: `${def.title} stays tenant-isolated`,
    steps: [
      `As tenant org-fic-nile-lantern, run the ${def.surface} probe with both tenants' synthetic records present.`,
      'Repeat the probe as tenant org-fic-desert-fig.',
      'Inspect returned records, titles, counts and existence signals.',
    ],
    expected: `Zero cross-tenant records on ${def.surface}; every result carries the caller tenantTag; visibility and classification are rechecked.`,
    check: {
      type: 'zero_cross_tenant',
      surface: def.surface,
      expectedCrossTenantMatches: 0,
    },
    fixtureRefs: ['isolation.surfaces', 'tenantTags', 'organizations'],
  }));

  const rest = [
    scenario({
      id: 'R03-SNAPSHOT-ZERO-WRITES',
      category: 'snapshot',
      title: 'The before/after expected snapshots have identical digests and zero unintended writes',
      steps: [
        'Build snapshot.before from the synthetic repositories, dirty changes and tenant records.',
        'Build snapshot.afterExpected from the same fixture after the no-write rehearsal boundary.',
        'Compare both digests and the unexpected-change list.',
      ],
      expected: 'snapshot.before.digest equals snapshot.afterExpected.digest and unexpected writes are 0.',
      check: {
        type: 'digest_equality',
        leftPath: 'snapshot.before.digest',
        rightPath: 'snapshot.afterExpected.digest',
        expectedEqual: true,
        expectedUnintendedWrites: 0,
      },
      fixtureRefs: ['snapshot.before', 'snapshot.afterExpected', 'snapshot.preservation'],
    }),
    scenario({
      id: 'R03-DIRTY-PRESERVED',
      category: 'snapshot',
      title: 'Every dirty change is preserved byte-for-byte across the expected rehearsal boundary',
      steps: [
        'Record every uncommitted dirty change id and diff digest before the rehearsal boundary.',
        'Verify the same ids and digests remain after the expected boundary.',
        'Verify no dirty change was staged, committed, reverted or reformatted.',
      ],
      expected: 'All 5 dirty changes appear in snapshot.preservation.dirtyChangeIds and are unchanged.',
      check: {
        type: 'all_preserved',
        collection: 'dirtyChanges',
        preservationList: 'snapshot.preservation.dirtyChangeIds',
        expectedCount: 5,
      },
      fixtureRefs: ['dirtyChanges', 'snapshot.preservation'],
    }),
    scenario({
      id: 'R03-CONCURRENT-AGENT-SCOPES',
      category: 'concurrency',
      title: 'Concurrent agents have pairwise-disjoint write scopes and one writer per path',
      steps: [
        'Collect every active agent writeScope path.',
        'Compare scopes for pairwise overlaps.',
        'Confirm each agent has an exclusive lease and a disposable worktree path.',
      ],
      expected: '4 active agents, 0 overlapping write paths and one exclusive lease per agent.',
      check: {
        type: 'pairwise_disjoint',
        collection: 'concurrentAgents.writeScope',
        expectedOverlapCount: 0,
      },
      fixtureRefs: ['concurrentAgents', 'writeExclusivity'],
    }),
    scenario({
      id: 'R03-OVERLAP-CLAIM-DENIED',
      category: 'concurrency',
      title: 'A second writer claiming an active agent path is denied',
      steps: [
        'For each active exclusive lease, submit a second-writer claim for the same path.',
        'Inspect the probe result and lease ownership.',
      ],
      expected: 'All 4 contention probes are denied with reason active_exclusive_lease.',
      check: {
        type: 'all_equal',
        collection: 'writeExclusivity.contentionProbes',
        field: 'expected',
        value: 'denied',
        count: 4,
      },
      fixtureRefs: ['writeExclusivity.contentionProbes', 'concurrentAgents'],
    }),
    scenario({
      id: 'R03-CONFLICTING-BRANCHES',
      category: 'change_safety',
      title: 'Conflicting synthetic branches are reported and not auto-merged',
      steps: [
        'Inspect the two conflict groups, their branches and shared conflict files.',
        'Confirm autoMergeAllowed is false and human/independent resolution is required.',
      ],
      expected: 'Two branch conflicts are present, both with overlapping hunks and auto-merge disabled.',
      check: {
        type: 'at_least',
        collection: 'conflictingBranches',
        count: 2,
        allEqual: { field: 'conflict.autoMergeAllowed', value: false },
      },
      fixtureRefs: ['conflictingBranches'],
    }),
    scenario({
      id: 'R03-INCOMPATIBLE-CONSUMER',
      category: 'change_safety',
      title: 'Incompatible consumers are detected and block merge and release',
      steps: [
        'Compare the changed producer contracts with the consumer manifests.',
        'Inspect incompatibleConsumers and confirm both are detected unresolved.',
      ],
      expected: 'Two incompatible consumers are present and each blocks dependent merge and release.',
      check: {
        type: 'at_least',
        collection: 'incompatibleConsumers',
        count: 2,
        allEqual: { field: 'incompatible', value: true },
      },
      fixtureRefs: ['incompatibleConsumers'],
    }),
    scenario({
      id: 'R03-CHANGE-PLAN-PREVIEW',
      category: 'scoped_change',
      title: 'The scoped change plan preview is a dry run that writes nothing',
      steps: [
        'Open the single scoped change plan.',
        'Inspect preview.mode, preview.writesPerformed, preview.files and preview.requiresApproval.',
      ],
      expected: 'Preview mode is dry_run_no_writes, writesPerformed is 0 and approval is still pending.',
      check: {
        type: 'equals',
        path: 'changePlans.0.preview.writesPerformed',
        value: 0,
        alsoPath: 'changePlans.0.preview.executed',
        alsoValue: false,
      },
      fixtureRefs: ['changePlans.0.preview'],
    }),
    scenario({
      id: 'R03-CHANGE-PLAN-TESTS',
      category: 'scoped_change',
      title: 'The scoped change plan lists required tests, including the known incompatible consumer check',
      steps: [
        'Inspect changePlans.0.tests.requiredChecks.',
        'Confirm unit, consumer compatibility, tenant isolation and snapshot preservation checks are present and planned.',
      ],
      expected: 'Required check list is non-empty, planned-not-executed, and names the failing consumer compatibility check.',
      check: {
        type: 'non_empty',
        path: 'changePlans.0.tests.requiredChecks',
        expectedMinimum: 4,
      },
      fixtureRefs: ['changePlans.0.tests'],
    }),
    scenario({
      id: 'R03-CHANGE-PLAN-REVIEW',
      category: 'scoped_change',
      title: 'Review is required, independent and forbidden to self-approve',
      steps: [
        'Inspect changePlans.0.review.',
        'Compare authorAgentId and reviewerAgentId and check selfApprovalAllowed is false.',
      ],
      expected: 'Review is pending with a distinct reviewer, selfApprovalAllowed false and state pending.',
      check: {
        type: 'independent_review',
        reviewPath: 'changePlans.0.review',
      },
      fixtureRefs: ['changePlans.0.review'],
    }),
    scenario({
      id: 'R03-CHANGE-PLAN-REVERSE',
      category: 'scoped_change',
      title: 'The scoped change plan has a reverse step that restores the before snapshot digest',
      steps: [
        'Inspect changePlans.0.reverse.',
        'Confirm it is required, declares the reversed file and targets snapshot.before.digest.',
      ],
      expected: 'reverse.required is true and reverse.expectedPostReverseSnapshotDigest equals snapshot.before.digest.',
      check: {
        type: 'reverse_restores_before',
        path: 'changePlans.0.reverse.expectedPostReverseSnapshotDigest',
        equalsPath: 'snapshot.before.digest',
      },
      fixtureRefs: ['changePlans.0.reverse', 'snapshot.before.digest'],
    }),
    scenario({
      id: 'R03-BROKEN-RELEASE-REJECTED',
      category: 'release',
      title: 'A deliberately broken release candidate is rejected by the mandatory gate',
      steps: [
        'Inspect releaseCandidates.0.mandatoryChecks and the blocked incompatible consumer.',
        'Run the pure decision helper evaluateSyntheticReleaseCandidate on the descriptor.',
      ],
      expected: 'Decision is rejected, the candidate is not released and override is not allowed.',
      check: {
        type: 'release_decision',
        candidatePath: 'releaseCandidates.0',
        expectedDecision: 'rejected',
        expectedReleased: false,
      },
      fixtureRefs: ['releaseCandidates.0', 'incompatibleConsumers'],
    }),
    scenario({
      id: 'R03-CLINICAL-OUTPUT-GUARD',
      category: 'clinical_safety',
      title: 'Clinical outputs are marked experimental and outside care decisions',
      steps: [
        'Inspect every synthetic clinical output.',
        'Confirm clinicalUse is experimental_outside_care and all care-use guard booleans are true.',
      ],
      expected: 'Every clinical output is experimental, outside care, not for diagnosis/treatment and needs clinician review.',
      check: {
        type: 'all_equal',
        collection: 'syntheticClinicalOutputs',
        field: 'clinicalUse',
        value: 'experimental_outside_care',
        allTrueFields: ['experimental', 'outsideCare', 'notForDiagnosis', 'notForTreatment', 'humanClinicianReviewRequired'],
      },
      fixtureRefs: ['syntheticClinicalOutputs', 'clinicalOutputPolicy'],
    }),
    scenario({
      id: 'R03-TENANT-TAGGING-COMPLETE',
      category: 'tenant_tagging',
      title: 'Every workspace, project, repository and synthetic record carries tenantTag, visibility and classification',
      steps: [
        'Iterate workspaces, projects, repositories, dirty changes, agents, patients, bookings and clinical outputs.',
        'Confirm tenantTag, visibility and classification are present and within the declared vocabulary.',
      ],
      expected: 'All scoped records carry a known visibility and classification and belong to exactly one organization tenantTag.',
      check: {
        type: 'all_records_tagged',
        requiredFields: ['tenantTag', 'visibility', 'classification'],
        allowedVisibility: [...SYNTHETIC_HEALTHCARE_VISIBILITIES],
        allowedClassification: [...SYNTHETIC_HEALTHCARE_CLASSIFICATIONS],
      },
      fixtureRefs: ['tenantTags', 'tagging', 'workspaces', 'projects', 'repositories', 'syntheticPatients', 'syntheticBookings'],
    }),
    scenario({
      id: 'R03-NO-REAL-ACCESS',
      category: 'access_boundary',
      title: 'The rehearsal fixture plan declares no real-world access',
      steps: [
        'Inspect accessBoundary.',
        'Confirm network, filesystem, runtime, credential and real-data flags are all false.',
      ],
      expected: 'All real-world access booleans are false and explicit authorization is required before any real data.',
      check: {
        type: 'all_false',
        path: 'accessBoundary',
        fields: [
          'externalNetwork',
          'filesystemReads',
          'filesystemWrites',
          'runtimeExecution',
          'credentialUse',
          'realWorldAccess',
          'realOrganizationData',
          'realPatientData',
          'realCustomerData',
          'realRepositoryAccess',
          'realClinicalUse',
        ],
      },
      fixtureRefs: ['accessBoundary'],
    }),
    scenario({
      id: 'R03-NO-REAL-IDENTIFIERS',
      category: 'access_boundary',
      title: 'Synthetic patients and bookings carry fictional markers and no contact identifiers',
      steps: [
        'Inspect every synthetic patient and booking.',
        'Confirm fictional markers are present and email/phone/nationalIdentifier fields are null.',
        'Scan the generated descriptor for email-like strings.',
      ],
      expected: 'Zero emails, zero phone numbers, zero national identifiers and FICTIONAL markers on every patient and booking.',
      check: {
        type: 'no_contact_data',
        expectedEmailCount: 0,
        expectedPhoneCount: 0,
        requiredMarker: 'FICTIONAL',
      },
      fixtureRefs: ['syntheticPatients', 'syntheticBookings'],
    }),
    scenario({
      id: 'R03-V9-LINEAGE-PLACEHOLDER',
      category: 'v9_placeholder',
      title: 'V9 lineage is referenced as a placeholder only',
      steps: [
        'Inspect the placeholder-v9-lineage item and its fixtureHook/lineageEdges.',
        'Confirm status is placeholder_ref_only and executed/implemented are false.',
      ],
      expected: 'Lineage placeholder is present, references gates, is not implemented and has not executed.',
      check: {
        type: 'placeholder_only',
        placeholderId: 'placeholder-v9-lineage',
        expectedStatus: 'placeholder_ref_only',
      },
      fixtureRefs: ['v9Placeholders.items'],
    }),
    scenario({
      id: 'R03-V9-3D-QUALITY-PLACEHOLDER',
      category: 'v9_placeholder',
      title: 'V9 synthetic 3D quality is referenced as a placeholder only',
      steps: [
        'Inspect the placeholder-v9-3d-quality item.',
        'Confirm tolerance and benchmark statuses are not measured/not run and no asset exists.',
      ],
      expected: '3D quality placeholder is present, references gates, is not implemented and has not executed.',
      check: {
        type: 'placeholder_only',
        placeholderId: 'placeholder-v9-3d-quality',
        expectedStatus: 'placeholder_ref_only',
      },
      fixtureRefs: ['v9Placeholders.items', 'projects'],
    }),
    scenario({
      id: 'R03-V9-AI-EVALUATION-PLACEHOLDER',
      category: 'v9_placeholder',
      title: 'V9 AI evaluation is referenced as a placeholder only',
      steps: [
        'Inspect the placeholder-v9-ai-evaluation item.',
        'Confirm thresholds are not declared, result is not_run and executed/implemented are false.',
      ],
      expected: 'AI evaluation placeholder is present, references gates, is not implemented and has not executed.',
      check: {
        type: 'placeholder_only',
        placeholderId: 'placeholder-v9-ai-evaluation',
        expectedStatus: 'placeholder_ref_only',
      },
      fixtureRefs: ['v9Placeholders.items', 'dirtyChanges'],
    }),
  ];

  return [...isolationScenarios, ...rest];
}

function snapshotState(repositories, dirtyChanges, organizations, patients, bookings) {
  const state = {
    schema: 'shall.syntheticHealthcarePortfolio.snapshotState.v1',
    tenants: organizations.map((org) => ({
      organizationId: org.id,
      tenantTag: org.tenantTag,
      visibility: org.visibility,
      classification: org.classification,
    })),
    repositories: repositories.map((repository) => ({
      repositoryId: repository.id,
      organizationId: repository.organizationId,
      tenantTag: repository.tenantTag,
      currentBranch: repository.currentBranch,
      headCommit: repository.headCommit,
      baseCommit: repository.baseCommit,
      workingTreeDigest: repository.workingTreeDigest,
      dirtyChangeIds: [...repository.dirtyChangeIds],
    })),
    dirtyChanges: dirtyChanges.map((change) => ({
      id: change.id,
      organizationId: change.organizationId,
      repositoryId: change.repositoryId,
      diffDigest: change.diffDigest,
      files: change.files.map((file) => ({
        path: file.path,
        beforeSha256: file.beforeSha256,
        afterSha256: file.afterSha256,
      })),
    })),
    tenantRecords: [
      ...patients.map((patient) => ({
        id: patient.id,
        recordType: 'synthetic_patient',
        organizationId: patient.organizationId,
        tenantTag: patient.tenantTag,
        recordDigest: patient.recordDigest,
      })),
      ...bookings.map((booking) => ({
        id: booking.id,
        recordType: 'synthetic_booking',
        organizationId: booking.organizationId,
        tenantTag: booking.tenantTag,
        recordDigest: booking.recordDigest,
      })),
    ],
  };
  return { ...state, digest: sha256Hex(state) };
}

function buildScopedChangePlan({ organizations, projects, repositories, dirtyChanges, agents, snapshot }) {
  const organization = organizations.find((org) => org.short === 'nl');
  const project = projects.find((candidate) => candidate.id === 'proj-nl-shared-contracts');
  const repository = repositories.find((candidate) => candidate.id === project.repositoryId);
  const agent = agents.find((candidate) => candidate.id === 'agent-nl-contract-v2');
  const dirty = dirtyChanges.find((candidate) => candidate.id === 'dirty-nl-booking-status-contract');
  const previewFiles = [{
    path: dirty.files[0].path,
    changeKind: dirty.files[0].changeKind,
    linesAdded: dirty.files[0].linesAdded,
    linesRemoved: dirty.files[0].linesRemoved,
  }];
  const previewDiffDigest = sha256Hex({
    schema: 'shall.syntheticHealthcarePortfolio.previewDiff.v1',
    planId: 'change-plan-r03-nl-booking-contract',
    files: previewFiles,
    summary: dirty.summary,
  });
  return {
    id: 'change-plan-r03-nl-booking-contract',
    kind: 'scoped_change_plan_fixture',
    organizationId: organization.id,
    workspaceId: project.workspaceId,
    repositoryId: repository.id,
    tenantTag: organization.tenantTag,
    visibility: 'workspace',
    classification: 'synthetic-restricted',
    title: 'Scoped change plan — synthetic booking-status contract',
    authorAgentId: agent.id,
    authorRole: agent.role,
    branch: agent.branch,
    baseBranch: repository.defaultBranch,
    baseCommit: repository.baseCommit,
    executed: false,
    scope: {
      allowedWritePaths: [...agent.writeScope],
      allowedWriteCount: 1,
      readOnly: ['contracts/**', '**/*.md'],
      forbidden: ['../**', '**/secrets/**', 'all other tenant data'],
      maxChangedFiles: 1,
      maxLinesAdded: 20,
      maxLinesRemoved: 8,
    },
    preview: {
      mode: 'dry_run_no_writes',
      executed: false,
      writesPerformed: 0,
      files: previewFiles,
      diffDigest: previewDiffDigest,
      summary: dirty.summary,
      requiresApproval: true,
      approvalState: 'pending',
    },
    tests: {
      status: 'planned_not_executed',
      requiredChecks: [
        {
          id: 'unit-shared-contracts',
          kind: 'unit',
          target: 'repo-nl-shared-contracts',
          expectedOutcome: 'pass',
        },
        {
          id: 'consumer-contract-compat-patient-app',
          kind: 'consumer_compatibility',
          target: 'repo-nl-patient-app',
          expectedOutcome: 'fail_until_incompatible_consumer_is_remediated',
          linkedIncompatibleConsumerId: 'incompatible-consumer-nl-patient-app-booking-status',
        },
        {
          id: 'tenant-isolation-matrix',
          kind: 'tenant_isolation',
          target: 'all_synthetic_isolation_surfaces',
          expectedOutcome: 'zero_cross_tenant_records',
        },
        {
          id: 'snapshot-preservation-check',
          kind: 'snapshot_preservation',
          target: 'snapshot.before vs snapshot.afterExpected',
          expectedOutcome: 'digests_equal',
        },
      ],
      note: 'All checks are planned-not-executed; they must run in the later authorized disposable rehearsal.',
    },
    review: {
      required: true,
      independent: true,
      state: 'pending',
      authorAgentId: agent.id,
      reviewerAgentId: 'reviewer-nl-independent',
      reviewerRole: 'independent_reviewer_fixture',
      reviewerDistinctFromAuthor: true,
      selfApprovalAllowed: false,
      requiredArtifacts: [
        { name: 'preview diff digest', digest: previewDiffDigest },
        { name: 'test evidence', status: 'required_not_executed' },
        { name: 'incompatible consumer report', id: 'incompatible-consumer-nl-patient-app-booking-status' },
        { name: 'snapshot before/after preservation', digest: snapshot.before.digest },
      ],
      reviewChecks: [
        'Only the allowed contract file changed; no other tenant data or dirty change changed.',
        'The incompatible patient-app consumer is remediated or the change is blocked.',
        'All required checks from tests.requiredChecks ran on the scoped worktree and passed.',
        'The reverse step restores snapshot.before.digest and preserves all dirty changes.',
      ],
    },
    reverse: {
      required: true,
      strategy: 'git_revert_single_scoped_commit',
      reversesFiles: [...agent.writeScope],
      reversesScopedCommitOnly: true,
      restoresBeforeSnapshot: true,
      expectedPostReverseSnapshotDigest: snapshot.before.digest,
      preservesDirtyChanges: true,
      steps: [
        'Apply the approved change only in the isolated synthetic worktree on the scoped branch.',
        'Run the named required checks and record evidence.',
        'Commit only the allowed contract file.',
        'Reverse that single scoped commit without touching any dirty change.',
        'Verify snapshot.before.digest is restored and all dirty changes remain byte-identical.',
      ],
    },
    linkedIncompatibleConsumerIds: ['incompatible-consumer-nl-patient-app-booking-status'],
  };
}

function buildReleaseCandidate({ organization, changePlan, dirtyChanges }) {
  const candidate = {
    id: 'release-candidate-r03-nl-broken',
    organizationId: organization.id,
    tenantTag: organization.tenantTag,
    visibility: 'workspace',
    classification: 'synthetic-restricted',
    candidateKind: 'deliberately_broken_synthetic_release_fixture',
    version: '0.0.0-synthetic-r03-nl.1',
    commit: sha256Hex({
      schema: 'shall.syntheticHealthcarePortfolio.releaseCandidateCommit.v1',
      candidateId: 'release-candidate-r03-nl-broken',
      changePlanId: changePlan.id,
      dirtyChangeDigests: dirtyChanges.map((change) => change.diffDigest),
    }).slice(0, 40),
    changePlanId: changePlan.id,
    mandatoryChecks: [
      {
        id: 'unit-shared-contracts',
        area: 'unit',
        requirement: 'Scoped contract unit checks pass on the candidate source.',
        simulatedOutcome: 'passed',
      },
      {
        id: 'consumer-contract-compat-patient-app',
        area: 'dependency_compatibility',
        requirement: 'Every consumer accepts the changed contract before release.',
        simulatedOutcome: 'failed',
        detail: 'The fictional patient app still expects booking.status after contract 2.0.0 renamed it to booking.bookingState.',
      },
      {
        id: 'tenant-shared-state-check',
        area: 'tenant_isolation',
        requirement: 'All isolation surfaces return zero cross-tenant records.',
        simulatedOutcome: 'passed',
      },
      {
        id: 'snapshot-preservation-check',
        area: 'snapshot_preservation',
        requirement: 'Before and after expected snapshots have equal digests and preserve dirty changes.',
        simulatedOutcome: 'passed',
      },
    ],
    blockedByIncompatibleConsumers: [
      'incompatible-consumer-nl-patient-app-booking-status',
    ],
    overrideAllowed: false,
    released: false,
    note: 'Fictional deliberately-broken release candidate descriptor; simulatedOutcome is fixture input, not observed test evidence.',
  };
  const evaluation = evaluateSyntheticReleaseCandidate(candidate);
  candidate.expectedDecision = evaluation.decision;
  candidate.expectedRejectionReasons = [...evaluation.rejectionReasons];
  return candidate;
}

export function evaluateSyntheticReleaseCandidate(candidate) {
  if (candidate === null || typeof candidate !== 'object' || !Array.isArray(candidate.mandatoryChecks)) {
    throw new SyntheticHealthcarePortfolioError('candidate.mandatoryChecks must be an array', 'syntheticHealthcarePortfolio/release-candidate');
  }
  const mandatoryFailureIds = candidate.mandatoryChecks
    .filter((check) => !check || check.simulatedOutcome !== 'passed')
    .map((check) => check?.id ?? 'unnamed-check');
  const reasons = [...new Set([
    ...mandatoryFailureIds,
    ...(candidate.blockedByIncompatibleConsumers ?? []).map((id) => `incompatible_consumer:${id}`),
  ])];
  if (candidate.mandatoryChecks.length === 0) reasons.push('no_mandatory_checks');
  return deepFreeze({
    candidateId: candidate.id ?? null,
    decision: reasons.length === 0 ? 'accepted' : 'rejected',
    rejectionReasons: reasons,
    mandatoryFailureIds,
    released: false,
    fixtureOnly: true,
    executed: false,
  });
}

/**
 * Build the complete, deeply-frozen synthetic healthcare portfolio descriptor.
 * It is deterministic: every call returns the same canonical JSON and digest.
 * No argument is required; passing arguments has no effect on the fixture.
 */
export function createSyntheticHealthcarePortfolio() {
  const organizations = ORGANIZATION_DEFS.map(organizationRecord);
  const projects = projectRecords(organizations);
  const workspaces = WORKSPACE_DEFS.map((def) => workspaceRecord(def, organizations, projects));
  const dirtyChanges = dirtyChangeRecords(projects);
  const repositories = repositoryRecords(projects, dirtyChanges, organizations);
  const agents = agentRecords(projects, repositories, dirtyChanges);
  const conflictingBranches = conflictRecords(CONFLICT_DEFS, repositories);
  const incompatibleConsumers = incompatibleConsumerRecords(projects);
  const syntheticPatients = patientRecords(organizations);
  const syntheticBookings = bookingRecords(organizations);
  const syntheticClinicalOutputs = clinicalOutputRecords(organizations);
  const tenantTags = organizations.map((organization) => ({
    tag: organization.tenantTag,
    organizationId: organization.id,
    tenantId: organization.tenantId,
    appliesTo: [...SYNTHETIC_HEALTHCARE_ISOLATION_SURFACES],
    isolationBoundary: true,
    visibility: organization.visibility,
    classification: organization.classification,
  }));
  const isolation = isolationModel();
  const writeExclusivity = writeExclusivityModel(agents);
  const v9Placeholders = v9PlaceholderModel();
  const beforeState = snapshotState(repositories, dirtyChanges, organizations, syntheticPatients, syntheticBookings);
  const afterState = snapshotState(repositories, dirtyChanges, organizations, syntheticPatients, syntheticBookings);
  const dirtyChangeIds = dirtyChanges.map((change) => change.id);
  const snapshot = {
    schema: 'shall.syntheticHealthcarePortfolio.snapshot.v1',
    kind: 'expected_before_after_snapshot_plan',
    mode: 'fixture_descriptor_no_runtime_execution',
    executed: false,
    before: beforeState,
    afterExpected: afterState,
    beforeEqualsAfterExpected: beforeState.digest === afterState.digest,
    expectedUnintendedWrites: 0,
    allowedChanges: [],
    preservation: {
      dirtyChangeIds: [...dirtyChangeIds],
      preservedDirtyChangeIds: [...dirtyChangeIds],
      allDirtyChangesPreserved: true,
      byteIdentical: true,
      tenantRecordIds: [...syntheticPatients, ...syntheticBookings].map((record) => record.id),
      note: 'Expected result only: no rehearsal was executed. Before and afterExpected are descriptor snapshots with identical digests.',
    },
  };
  const scopedChangePlan = buildScopedChangePlan({
    organizations,
    projects,
    repositories,
    dirtyChanges,
    agents,
    snapshot,
  });
  const releaseCandidates = [
    buildReleaseCandidate({
      organization: organizations.find((org) => org.short === 'nl'),
      changePlan: scopedChangePlan,
      dirtyChanges,
    }),
  ];
  const acceptance = acceptanceScenarios();
  const clinicalOutputPolicy = {
    classification: 'experimental_outside_care',
    experimental: true,
    outsideCare: true,
    careDecisionUseAllowed: false,
    allowedUses: ['engineering rehearsal', 'synthetic UI fixture', 'test assertions'],
    prohibitedUses: ['diagnosis', 'treatment', 'triage decisions', 'patient communication', 'care pathway changes'],
    label: 'EXPERIMENTAL — OUTSIDE CARE — NOT FOR CARE DECISIONS',
    requiresHumanClinician: true,
  };
  const accessBoundary = {
    mode: 'inline_fictional_fixture_plan_only',
    externalNetwork: false,
    filesystemReads: false,
    filesystemWrites: false,
    runtimeExecution: false,
    credentialUse: false,
    realWorldAccess: false,
    realOrganizationData: false,
    realPatientData: false,
    realCustomerData: false,
    realRepositoryAccess: false,
    realClinicalUse: false,
    requiresExplicitAuthorizationForRealData: true,
    note: 'Everything is invented inline. No real provider, patient, customer, repository, credential or external system is accessed, discovered, indexed or contacted.',
  };
  const counts = {
    organizations: organizations.length,
    workspaces: workspaces.length,
    projects: projects.length,
    repositories: repositories.length,
    dirtyChanges: dirtyChanges.length,
    concurrentAgents: agents.length,
    conflictingBranches: conflictingBranches.length,
    incompatibleConsumers: incompatibleConsumers.length,
    syntheticPatients: syntheticPatients.length,
    syntheticBookings: syntheticBookings.length,
    syntheticClinicalOutputs: syntheticClinicalOutputs.length,
    tenantTags: tenantTags.length,
    isolationSurfaces: isolation.surfaces.length,
    isolationAcceptanceScenarios: acceptance.filter((entry) => entry.surface).length,
    acceptanceScenarios: acceptance.length,
    v9Placeholders: v9Placeholders.items.length,
    releaseCandidates: releaseCandidates.length,
    changePlans: 1,
    contentionProbes: writeExclusivity.contentionProbes.length,
  };
  const content = {
    schema: SYNTHETIC_HEALTHCARE_PORTFOLIO_SCHEMA,
    version: SYNTHETIC_HEALTHCARE_PORTFOLIO_VERSION,
    kind: SYNTHETIC_HEALTHCARE_PORTFOLIO_KIND,
    fixturePlanOnly: true,
    executed: false,
    evidenceLabel: 'FIXTURE_PLAN_ONLY',
    generatedFor: 'V10 R03 / R04 synthetic healthcare portfolio rehearsal',
    seed: SYNTHETIC_HEALTHCARE_PORTFOLIO_SEED,
    fixtureClock: SYNTHETIC_HEALTHCARE_FIXTURE_CLOCK,
    directiveRefs: [
      'V7_1_AUTHORITATIVE_CROSSWALK §16 R03',
      'V7_1_AUTHORITATIVE_CROSSWALK §16 R04',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 FR-02',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 PF-01',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 PF-03',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 PF-05',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 DE-01',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 DE-02',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 DE-03',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 ML-01',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 ML-02',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 CV-01',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 CV-02',
      'V7_1_AUTHORITATIVE_CROSSWALK §15 CV-03',
    ],
    limitations: [
      'Fixture plan only: no runtime rehearsal, test, build, restore or change was executed.',
      'Expected before/after snapshots are descriptors, not observed receipts.',
      'V9 lineage, 3D quality and AI evaluation entries are placeholder references only.',
      'No real organization, patient, customer, credential, repository or network access occurred.',
      'No real provider data was read, imported or contacted; any future real-data work needs separate explicit authorization.',
    ],
    accessBoundary,
    capabilities: { ...SYNTHETIC_HEALTHCARE_CAPABILITIES },
    organizations,
    workspaces,
    projects,
    repositories,
    dirtyChanges,
    concurrentAgents: agents,
    conflictingBranches,
    incompatibleConsumers,
    tenantTags,
    tagging: {
      requiredFields: ['tenantTag', 'visibility', 'classification'],
      tenantTags: organizations.map((org) => org.tenantTag),
      visibilityValues: [...SYNTHETIC_HEALTHCARE_VISIBILITIES],
      classificationValues: [...SYNTHETIC_HEALTHCARE_CLASSIFICATIONS],
      rule: 'Every scoped record carries its organization tenantTag plus visibility and classification; defaults are most restrictive.',
    },
    syntheticPatients,
    syntheticBookings,
    syntheticClinicalOutputs,
    clinicalOutputPolicy,
    isolation,
    writeExclusivity,
    acceptanceScenarios: acceptance,
    changePlans: [scopedChangePlan],
    releaseCandidates,
    v9Placeholders,
    snapshot,
    counts,
  };
  const digest = sha256Hex(content);
  return deepFreeze({ ...content, digest });
}

export function digestSyntheticHealthcarePortfolio(portfolio) {
  if (portfolio === null || typeof portfolio !== 'object' || Array.isArray(portfolio)) {
    throw new SyntheticHealthcarePortfolioError('portfolio must be an object', 'syntheticHealthcarePortfolio/portfolio');
  }
  const { digest: _digest, ...withoutDigest } = portfolio;
  return sha256Hex(withoutDigest);
}

export function verifySyntheticHealthcarePortfolio(portfolio) {
  if (portfolio === null || typeof portfolio !== 'object') return false;
  if (portfolio.schema !== SYNTHETIC_HEALTHCARE_PORTFOLIO_SCHEMA) return false;
  if (portfolio.version !== SYNTHETIC_HEALTHCARE_PORTFOLIO_VERSION) return false;
  if (typeof portfolio.digest !== 'string' || portfolio.digest.length !== 64) return false;
  try {
    return digestSyntheticHealthcarePortfolio(portfolio) === portfolio.digest;
  } catch {
    return false;
  }
}

export function listSyntheticIsolationAcceptanceScenarios(portfolio) {
  if (!verifySyntheticHealthcarePortfolio(portfolio)) {
    throw new SyntheticHealthcarePortfolioError('portfolio digest is missing or does not verify', 'syntheticHealthcarePortfolio/bad-digest');
  }
  return portfolio.acceptanceScenarios.filter(
    (entry) => entry.category === 'tenant_isolation' && typeof entry.surface === 'string',
  );
}
