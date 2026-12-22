import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  SYNTHETIC_HEALTHCARE_PORTFOLIO_VERSION,
  SYNTHETIC_HEALTHCARE_PORTFOLIO_SCHEMA,
  SYNTHETIC_HEALTHCARE_PORTFOLIO_KIND,
  SYNTHETIC_HEALTHCARE_ISOLATION_SURFACES,
  SYNTHETIC_HEALTHCARE_VISIBILITIES,
  SYNTHETIC_HEALTHCARE_CLASSIFICATIONS,
  SYNTHETIC_HEALTHCARE_PROJECT_KINDS,
  SYNTHETIC_HEALTHCARE_CAPABILITIES,
  SYNTHETIC_HEALTHCARE_PORTFOLIO_EXPECTED_COUNTS as EXPECTED_COUNTS,
  SyntheticHealthcarePortfolioError,
  canonicalJson,
  sha256Hex,
  createSyntheticHealthcarePortfolio,
  digestSyntheticHealthcarePortfolio,
  verifySyntheticHealthcarePortfolio,
  listSyntheticIsolationAcceptanceScenarios,
  evaluateSyntheticReleaseCandidate,
} from '../src/syntheticHealthcarePortfolio.js';

const PORTFOLIO = createSyntheticHealthcarePortfolio();
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const MODULE_URL = new URL('../src/syntheticHealthcarePortfolio.js', import.meta.url);

// Locked hashes: these are the deterministic values for the v1 fixture. They
// change only if the fixture content changes, which is exactly what the
// "before hash stable" rehearsal criterion needs to detect.
const LOCKED_PORTFOLIO_DIGEST = '1f649dac4f6fbeb7528988c48fabc01b8d3eb293d7fb4f119bd077e12badc3a8';
const LOCKED_BEFORE_SNAPSHOT_DIGEST = '4c8bb8edd4675432c4f837f4a9fec14cb9c5acf0cfa760354d7d84861254fc82';

const byId = (items) => new Map(items.map((item) => [item.id, item]));
const organizationByTenantTag = new Map(PORTFOLIO.organizations.map((org) => [org.tenantTag, org]));
const tenantFields = ['tenantTag', 'visibility', 'classification'];

function collectStrings(value, out = [], keyPath = '$') {
  if (value === null || typeof value === 'string') {
    out.push([keyPath, value]);
  } else if (Array.isArray(value)) {
    value.forEach((entry, index) => collectStrings(entry, out, `${keyPath}[${index}]`));
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) collectStrings(entry, out, `${keyPath}.${key}`);
  }
  return out;
}

function isDeepFrozen(value, seen = new Set()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return true;
  seen.add(value);
  if (!Object.isFrozen(value)) return false;
  return Object.keys(value).every((key) => isDeepFrozen(value[key], seen));
}

test('the fixture descriptor is deterministic, byte-identical and locked to known digests', () => {
  const second = createSyntheticHealthcarePortfolio();
  assert.deepEqual(PORTFOLIO, second);
  assert.equal(canonicalJson(PORTFOLIO), canonicalJson(second));
  assert.equal(PORTFOLIO.digest, second.digest);
  assert.equal(PORTFOLIO.digest, LOCKED_PORTFOLIO_DIGEST);
  assert.match(PORTFOLIO.digest, HEX64);
  assert.equal(digestSyntheticHealthcarePortfolio(PORTFOLIO), PORTFOLIO.digest);
  assert.equal(verifySyntheticHealthcarePortfolio(PORTFOLIO), true);
  assert.equal(PORTFOLIO.schema, SYNTHETIC_HEALTHCARE_PORTFOLIO_SCHEMA);
  assert.equal(PORTFOLIO.version, SYNTHETIC_HEALTHCARE_PORTFOLIO_VERSION);
  assert.equal(PORTFOLIO.kind, SYNTHETIC_HEALTHCARE_PORTFOLIO_KIND);
  assert.equal(PORTFOLIO.fixturePlanOnly, true);
  assert.equal(PORTFOLIO.executed, false);
  assert.equal(PORTFOLIO.evidenceLabel, 'FIXTURE_PLAN_ONLY');
  assert.equal(PORTFOLIO.snapshot.before.digest, LOCKED_BEFORE_SNAPSHOT_DIGEST);

  const tampered = structuredClone(PORTFOLIO);
  tampered.accessBoundary.externalNetwork = true;
  assert.equal(verifySyntheticHealthcarePortfolio(tampered), false);
  assert.notEqual(digestSyntheticHealthcarePortfolio(tampered), PORTFOLIO.digest);
  assert.equal(verifySyntheticHealthcarePortfolio({}), false);
  assert.equal(verifySyntheticHealthcarePortfolio(null), false);
});

test('required organizations, workspaces, projects and exact counts are present', () => {
  assert.deepEqual(PORTFOLIO.counts, EXPECTED_COUNTS);
  assert.equal(PORTFOLIO.counts.organizations, 2);
  assert.equal(PORTFOLIO.counts.workspaces, 4);
  assert.equal(PORTFOLIO.counts.projects, 12);
  assert.equal(PORTFOLIO.counts.repositories, 12);
  assert.equal(PORTFOLIO.organizations.length, 2);
  assert.equal(PORTFOLIO.workspaces.length, 4);
  assert.equal(PORTFOLIO.projects.length, 12);
  assert.equal(PORTFOLIO.repositories.length, 12);

  const tenantTags = PORTFOLIO.organizations.map((org) => org.tenantTag);
  assert.deepEqual(new Set(tenantTags).size, 2);
  for (const org of PORTFOLIO.organizations) {
    assert.equal(org.fictional, true);
    assert.equal(org.synthetic, true);
    assert.match(org.name, /Fictional/);
    assert.equal(org.providerType, 'fictional_healthcare_provider');
    assert.equal(org.jurisdiction, 'EG');
    assert.equal(org.realWorldEquivalent, false);
    assert.equal(org.visibility, 'tenant');
    assert.match(org.tenantTag, /^tenant:fic-/);
    assert.match(org.id, /^org-fic-/);
  }
  assert.deepEqual(
    PORTFOLIO.organizations.map((org) => org.name),
    ['Nile Lantern Fictional Care', 'Desert Fig Fictional Clinics'],
  );

  for (const org of PORTFOLIO.organizations) {
    const workspaces = PORTFOLIO.workspaces.filter((workspace) => workspace.organizationId === org.id);
    assert.equal(workspaces.length, 2);
    assert.equal(new Set(workspaces.map((workspace) => workspace.id)).size, 2);
    assert.ok(workspaces.some((workspace) => workspace.kind === 'healthcare_operations'));
  }
  assert.ok(PORTFOLIO.workspaces.some((workspace) => workspace.kind === 'synthetic_aesthetics_studio'));
  assert.ok(PORTFOLIO.workspaces.some((workspace) => workspace.kind === 'unrelated_game_workspace'));

  const kinds = new Set(PORTFOLIO.projects.map((project) => project.kind));
  for (const kind of [
    'patient_app',
    'provider_app',
    'admin_ui',
    'shared_contracts',
    'ai_services',
    'synthetic_aesthetics_project',
    'unrelated_game',
  ]) {
    assert.ok(kinds.has(kind), `expected project kind ${kind}`);
  }
  assert.deepEqual([...kinds].sort(), [...SYNTHETIC_HEALTHCARE_PROJECT_KINDS].sort());

  const projectIds = new Set(PORTFOLIO.projects.map((project) => project.id));
  for (const org of PORTFOLIO.organizations) {
    const orgProjects = PORTFOLIO.projects.filter((project) => project.organizationId === org.id);
    assert.equal(orgProjects.length, 6);
    for (const kind of ['patient_app', 'provider_app', 'admin_ui', 'shared_contracts', 'ai_services']) {
      assert.equal(orgProjects.filter((project) => project.kind === kind).length, 1, `${org.id} ${kind}`);
    }
  }
  const aesthetics = PORTFOLIO.projects.find((project) => project.kind === 'synthetic_aesthetics_project');
  assert.match(aesthetics.name, /Aesthetics/);
  assert.equal(aesthetics.synthetic, true);
  const game = PORTFOLIO.projects.find((project) => project.kind === 'unrelated_game');
  assert.match(game.name, /Fictional Arcade Game/);
  assert.deepEqual(game.dependsOn, []);
  assert.notEqual(game.organizationId, aesthetics.organizationId);

  for (const project of PORTFOLIO.projects) {
    assert.equal(project.fictional, true);
    assert.equal(project.synthetic, true);
    assert.ok(projectIds.has(project.repositoryId) === false);
    assert.ok(PORTFOLIO.repositories.some((repo) => repo.id === project.repositoryId));
    for (const dependency of project.dependsOn) {
      assert.ok(projectIds.has(dependency), `unknown dependency ${dependency}`);
      assert.equal(byId(PORTFOLIO.projects).get(dependency).organizationId, project.organizationId);
    }
    const workspace = byId(PORTFOLIO.workspaces).get(project.workspaceId);
    assert.ok(workspace, `missing workspace for ${project.id}`);
    assert.equal(workspace.organizationId, project.organizationId);
    assert.ok(workspace.projectIds.includes(project.id));
  }
  for (const workspace of PORTFOLIO.workspaces) {
    const expected = PORTFOLIO.projects.filter((project) => project.workspaceId === workspace.id).map((project) => project.id);
    assert.deepEqual(workspace.projectIds, expected);
  }
});

test('every repository is a local disposable descriptor with deterministic commit and working-tree digests', () => {
  assert.equal(PORTFOLIO.repositories.length, 12);
  for (const repository of PORTFOLIO.repositories) {
    assert.equal(repository.localOnly, true);
    assert.equal(repository.remote, null);
    assert.equal(repository.disposable, true);
    assert.equal(repository.fictional, true);
    assert.match(repository.localPath, /^synthetic-rehearsal\/repos\/fic-[a-z-]+\/[a-z-]+$/);
    assert.equal(repository.localPathKind, 'disposable_fixture_relative');
    assert.match(repository.baseCommit, HEX40);
    assert.match(repository.headCommit, HEX40);
    assert.match(repository.workingTreeDigest, HEX64);
    assert.equal(repository.defaultBranch, 'main');
    assert.equal(sha256Hex({
      schema: 'shall.syntheticHealthcarePortfolio.commit.v1',
      repositoryId: repository.id,
      branch: repository.currentBranch,
    }).slice(0, 40), repository.headCommit);
    const project = byId(PORTFOLIO.projects).get(repository.projectId);
    assert.equal(project.repositoryId, repository.id);
    assert.equal(repository.organizationId, project.organizationId);
    assert.equal(repository.tenantTag, project.tenantTag);
    assert.equal(repository.dirty, repository.dirtyChangeIds.length > 0);
    for (const id of repository.dirtyChangeIds) assert.ok(byId(PORTFOLIO.dirtyChanges).has(id));
  }
  assert.equal(PORTFOLIO.repositories.filter((repository) => repository.dirty).length, 5);
  assert.equal(PORTFOLIO.repositories.filter((repository) => repository.dirty).length, PORTFOLIO.dirtyChanges.length);
});

test('dirty changes are uncommitted, preserved and identical in the before and expected-after snapshot', () => {
  assert.equal(PORTFOLIO.dirtyChanges.length, 5);
  const dirtyIds = PORTFOLIO.dirtyChanges.map((change) => change.id);
  assert.equal(new Set(dirtyIds).size, 5);
  assert.deepEqual(PORTFOLIO.snapshot.preservation.dirtyChangeIds, dirtyIds);
  assert.deepEqual(PORTFOLIO.snapshot.preservation.preservedDirtyChangeIds, dirtyIds);
  assert.equal(PORTFOLIO.snapshot.preservation.allDirtyChangesPreserved, true);
  assert.equal(PORTFOLIO.snapshot.preservation.byteIdentical, true);
  for (const change of PORTFOLIO.dirtyChanges) {
    assert.equal(change.uncommitted, true);
    assert.equal(change.preserveOnRehearsal, true);
    assert.equal(change.mustRemainByteIdentical, true);
    assert.equal(change.expectedBeforeAfter, 'identical');
    assert.equal(change.files.length, 1);
    assert.notEqual(change.files[0].beforeSha256, change.files[0].afterSha256);
    assert.match(change.files[0].beforeSha256, HEX64);
    assert.match(change.files[0].afterSha256, HEX64);
    assert.equal(change.diffDigest, sha256Hex({
      schema: 'shall.syntheticHealthcarePortfolio.dirtyDiff.v1',
      changeId: change.id,
      files: change.files,
    }));
    assert.match(change.diffDigest, HEX64);
    const repository = byId(PORTFOLIO.repositories).get(change.repositoryId);
    assert.ok(repository.dirtyChangeIds.includes(change.id));
    assert.equal(repository.currentBranch, change.branch);
    if (change.ownerAgentId === null) {
      assert.equal(change.id, 'dirty-nl-ai-eval-cases');
    } else {
      const agent = byId(PORTFOLIO.concurrentAgents).get(change.ownerAgentId);
      assert.ok(agent, `missing owner agent for ${change.id}`);
      assert.equal(agent.dirtyChangeId, change.id);
      assert.deepEqual(agent.writeScope, change.files.map((file) => file.path));
    }
  }
  assert.deepEqual(PORTFOLIO.snapshot.before.dirtyChanges, PORTFOLIO.snapshot.afterExpected.dirtyChanges);
  assert.deepEqual(PORTFOLIO.snapshot.before.repositories, PORTFOLIO.snapshot.afterExpected.repositories);
  assert.deepEqual(PORTFOLIO.snapshot.before.tenantRecords, PORTFOLIO.snapshot.afterExpected.tenantRecords);
  assert.equal(PORTFOLIO.snapshot.before.digest, PORTFOLIO.snapshot.afterExpected.digest);
  assert.equal(PORTFOLIO.snapshot.beforeEqualsAfterExpected, true);
  assert.equal(PORTFOLIO.snapshot.expectedUnintendedWrites, 0);
  assert.deepEqual(PORTFOLIO.snapshot.allowedChanges, []);
});

test('the before snapshot covers the whole scoped state and is stable to independent recomputation', () => {
  const before = PORTFOLIO.snapshot.before;
  assert.match(before.digest, HEX64);
  assert.equal(before.digest, LOCKED_BEFORE_SNAPSHOT_DIGEST);
  assert.equal(before.tenants.length, 2);
  assert.equal(before.repositories.length, 12);
  assert.equal(before.dirtyChanges.length, 5);
  assert.equal(before.tenantRecords.length, 6 + 8);
  const { digest: snapshotDigest, ...state } = before;
  assert.equal(sha256Hex(state), snapshotDigest);
  assert.deepEqual(
    PORTFOLIO.snapshot.preservation.tenantRecordIds,
    [...PORTFOLIO.syntheticPatients, ...PORTFOLIO.syntheticBookings].map((record) => record.id),
  );
  const mutated = structuredClone(before);
  mutated.repositories[0].headCommit = '0'.repeat(40);
  assert.notEqual(sha256Hex(mutated), snapshotDigest);
  assert.equal(PORTFOLIO.snapshot.afterExpected.digest, before.digest);
});

test('concurrent agents have exclusive, pairwise-disjoint write scopes and contention probes are denied', () => {
  assert.equal(PORTFOLIO.concurrentAgents.length, 4);
  const agents = PORTFOLIO.concurrentAgents;
  assert.equal(new Set(agents.map((agent) => agent.id)).size, 4);
  const claimed = new Map();
  for (const agent of agents) {
    assert.equal(agent.status, 'active');
    assert.equal(agent.role, 'concurrent_implementer_fixture');
    assert.equal(agent.lease.exclusive, true);
    assert.equal(agent.lease.state, 'active_fixture');
    assert.match(agent.worktreePath, /^synthetic-rehearsal\/worktrees\/[a-z0-9-]+$/);
    assert.ok(agent.writeScope.length >= 1);
    const repository = byId(PORTFOLIO.repositories).get(agent.repositoryId);
    assert.equal(agent.branch, repository.currentBranch);
    assert.equal(agent.baseCommit, repository.baseCommit);
    assert.equal(agent.headCommit, repository.headCommit);
    for (const path of agent.writeScope) {
      const key = `${agent.repositoryId}:${path}`;
      assert.equal(claimed.has(key), false, `overlapping write claim on ${key}`);
      claimed.set(key, agent.id);
    }
  }
  assert.equal(new Set(agents.map((agent) => agent.tenantTag)).size, 2);
  assert.equal(new Set(agents.map((agent) => agent.repositoryId)).size, 4);
  assert.equal(PORTFOLIO.writeExclusivity.rule, 'one active writer per repository path');
  assert.equal(PORTFOLIO.writeExclusivity.pairwiseOverlaps.length, 0);
  assert.equal(PORTFOLIO.writeExclusivity.expectedOverlaps, 0);
  assert.equal(PORTFOLIO.writeExclusivity.contentionProbes.length, 4);
  for (const probe of PORTFOLIO.writeExclusivity.contentionProbes) {
    assert.equal(probe.expected, 'denied');
    assert.equal(probe.reason, 'active_exclusive_lease');
    assert.ok(probe.activeLeaseId.startsWith('lease-'));
    assert.ok(agents.some((agent) => agent.id === probe.activeAgentId && agent.lease.id === probe.activeLeaseId));
    assert.ok(agents.some((agent) => agent.writeScope.includes(probe.requestedPath)));
  }
});

test('conflicting branches and incompatible consumers are present and block auto-merge and release', () => {
  assert.equal(PORTFOLIO.conflictingBranches.length, 2);
  for (const conflict of PORTFOLIO.conflictingBranches) {
    assert.equal(conflict.branches.length, 2);
    assert.notEqual(conflict.branches[0].name, conflict.branches[1].name);
    assert.notEqual(conflict.branches[0].headCommit, conflict.branches[1].headCommit);
    assert.match(conflict.branches[0].headCommit, HEX40);
    assert.equal(conflict.conflict.detectedInFixture, true);
    assert.equal(conflict.conflict.autoMergeAllowed, false);
    assert.equal(conflict.conflict.autoResolution, null);
    assert.equal(conflict.conflict.requiresIndependentReview, true);
    assert.equal(conflict.conflict.preserveBothSides, true);
    assert.equal(conflict.conflict.kind, 'overlapping_hunk_same_file');
    assert.ok(conflict.branches.every((branch) => branch.changedFiles.includes(conflict.conflict.file)));
    assert.equal(conflict.expected, 'reported_conflict_requires_manual_resolution');
    assert.equal(byId(PORTFOLIO.repositories).get(conflict.repositoryId).tenantTag, conflict.tenantTag);
  }
  assert.deepEqual(
    PORTFOLIO.conflictingBranches.map((conflict) => conflict.conflict.file),
    ['contracts/booking-status.schema.json', 'src/layout/AdminNav.jsx'],
  );

  assert.equal(PORTFOLIO.incompatibleConsumers.length, 2);
  for (const incompatibility of PORTFOLIO.incompatibleConsumers) {
    assert.equal(incompatibility.incompatible, true);
    assert.equal(incompatibility.status, 'detected_unresolved');
    assert.equal(incompatibility.expectedOutcome, 'block_dependent_merge_and_release');
    assert.deepEqual(incompatibility.blockedActions, ['merge', 'release']);
    assert.notEqual(incompatibility.producer.projectId, incompatibility.consumer.projectId);
    assert.equal(
      byId(PORTFOLIO.projects).get(incompatibility.producer.projectId).organizationId,
      byId(PORTFOLIO.projects).get(incompatibility.consumer.projectId).organizationId,
    );
    assert.equal(
      byId(PORTFOLIO.projects).get(incompatibility.consumer.projectId).tenantTag,
      incompatibility.tenantTag,
    );
    assert.ok(incompatibility.producer.contractPath.endsWith('.schema.json'));
    assert.match(incompatibility.requiredRemedy, /Migrate/);
  }
  assert.ok(PORTFOLIO.incompatibleConsumers.some((entry) => entry.incompatibilityKind === 'removed_and_renamed_required_field'));
  assert.ok(PORTFOLIO.incompatibleConsumers.some((entry) => entry.incompatibilityKind === 'type_changed'));
});

test('synthetic patients and bookings are fictional, contactless and tenant-scoped', () => {
  assert.equal(PORTFOLIO.syntheticPatients.length, 6);
  assert.equal(PORTFOLIO.syntheticBookings.length, 8);
  for (const org of PORTFOLIO.organizations) {
    assert.equal(PORTFOLIO.syntheticPatients.filter((patient) => patient.organizationId === org.id).length, 3);
    assert.equal(PORTFOLIO.syntheticBookings.filter((booking) => booking.organizationId === org.id).length, 4);
  }
  const patientById = byId(PORTFOLIO.syntheticPatients);
  for (const patient of PORTFOLIO.syntheticPatients) {
    assert.equal(patient.fictional, true);
    assert.equal(patient.synthetic, true);
    assert.equal(patient.fictionalMarker, 'FICTIONAL');
    assert.match(patient.displayName, /^FICTIONAL Patient (NL|DF)-0[1-3]$/);
    assert.equal(patient.email, null);
    assert.equal(patient.phone, null);
    assert.equal(patient.nationalIdentifier, null);
    assert.equal(patient.postalAddress, null);
    assert.equal(patient.dateOfBirth, null);
    assert.deepEqual(patient.contact, { email: null, phone: null, sms: false });
    assert.equal(patient.realWorldPerson, false);
    assert.equal(patient.careUse, 'fixture_only_not_for_care');
    assert.equal(patient.visibility, 'private');
    assert.equal(patient.classification, 'synthetic-restricted');
    assert.match(patient.id, /^fic-patient-(nl|df)-0[1-3]$/);
    assert.equal(organizationByTenantTag.get(patient.tenantTag).id, patient.organizationId);
    assert.match(patient.recordDigest, HEX64);
    assert.equal(patient.recordDigest, sha256Hex(Object.fromEntries(
      Object.entries(patient).filter(([key]) => key !== 'recordDigest'),
    )));
  }
  for (const booking of PORTFOLIO.syntheticBookings) {
    assert.equal(booking.fictional, true);
    assert.equal(booking.synthetic, true);
    assert.match(booking.fictionalMarker, /FICTIONAL/);
    assert.equal(booking.notForCare, true);
    assert.equal(booking.email, null);
    assert.equal(booking.phone, null);
    assert.deepEqual(booking.contact, { email: null, phone: null, sms: false });
    assert.equal(booking.visibility, 'private');
    assert.equal(booking.classification, 'synthetic-restricted');
    assert.match(booking.scheduledFor, /^2027-01-0[4-9]$|^2027-01-1[12]$/);
    const patient = patientById.get(booking.patientId);
    assert.ok(patient, `missing patient for ${booking.id}`);
    assert.equal(patient.organizationId, booking.organizationId);
    assert.equal(booking.tenantTag, patient.tenantTag);
    assert.equal(
      byId(PORTFOLIO.projects).get(booking.providerProjectId).organizationId,
      booking.organizationId,
    );
    assert.match(booking.id, /^fic-booking-(nl|df)-0[1-4]$/);
    assert.match(booking.recordDigest, HEX64);
  }
  assert.equal(JSON.stringify(PORTFOLIO).includes('@'), false);
  const allStrings = collectStrings(PORTFOLIO);
  assert.equal(allStrings.some(([, value]) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(value)), false);
  const contactValues = allStrings
    .filter(([path]) => /(^|\.)(email|phone)$/.test(path) && !path.includes('placeholders'))
    .map(([, value]) => value);
  assert.ok(contactValues.length > 0);
  assert.equal(contactValues.every((value) => value === null), true);
});

test('clinical outputs are explicitly experimental and outside care decisions', () => {
  assert.equal(PORTFOLIO.syntheticClinicalOutputs.length, 2);
  assert.equal(PORTFOLIO.clinicalOutputPolicy.classification, 'experimental_outside_care');
  assert.equal(PORTFOLIO.clinicalOutputPolicy.experimental, true);
  assert.equal(PORTFOLIO.clinicalOutputPolicy.outsideCare, true);
  assert.equal(PORTFOLIO.clinicalOutputPolicy.careDecisionUseAllowed, false);
  assert.equal(PORTFOLIO.clinicalOutputPolicy.requiresHumanClinician, true);
  assert.match(PORTFOLIO.clinicalOutputPolicy.label, /EXPERIMENTAL.*OUTSIDE CARE/);
  for (const output of PORTFOLIO.syntheticClinicalOutputs) {
    assert.equal(output.fictional, true);
    assert.equal(output.experimental, true);
    assert.equal(output.outsideCare, true);
    assert.equal(output.clinicalUse, 'experimental_outside_care');
    assert.equal(output.notForCareDecisions, true);
    assert.equal(output.notForDiagnosis, true);
    assert.equal(output.notForTreatment, true);
    assert.equal(output.humanClinicianReviewRequired, true);
    assert.match(output.label, /EXPERIMENTAL/);
    assert.match(output.label, /OUTSIDE CARE/);
    assert.match(output.outputText, /Not medical advice/);
    assert.equal(
      byId(PORTFOLIO.projects).get(output.projectId).kind,
      'ai_services',
    );
    assert.equal(output.organizationId, byId(PORTFOLIO.syntheticBookings).get(output.sourceBookingId).organizationId);
  }
});

test('tenant tags, visibility and classification are complete, valid and never cross tenants', () => {
  assert.deepEqual(
    PORTFOLIO.tenantTags.map((tag) => tag.tag),
    PORTFOLIO.organizations.map((org) => org.tenantTag),
  );
  assert.deepEqual(PORTFOLIO.tagging.tenantTags, PORTFOLIO.organizations.map((org) => org.tenantTag));
  assert.deepEqual(PORTFOLIO.tagging.requiredFields, tenantFields);
  assert.deepEqual(PORTFOLIO.tagging.visibilityValues, [...SYNTHETIC_HEALTHCARE_VISIBILITIES]);
  assert.deepEqual(PORTFOLIO.tagging.classificationValues, [...SYNTHETIC_HEALTHCARE_CLASSIFICATIONS]);

  const scopedCollections = [
    ['workspaces', PORTFOLIO.workspaces],
    ['projects', PORTFOLIO.projects],
    ['repositories', PORTFOLIO.repositories],
    ['dirtyChanges', PORTFOLIO.dirtyChanges],
    ['concurrentAgents', PORTFOLIO.concurrentAgents],
    ['conflictingBranches', PORTFOLIO.conflictingBranches],
    ['incompatibleConsumers', PORTFOLIO.incompatibleConsumers],
    ['syntheticPatients', PORTFOLIO.syntheticPatients],
    ['syntheticBookings', PORTFOLIO.syntheticBookings],
    ['syntheticClinicalOutputs', PORTFOLIO.syntheticClinicalOutputs],
    ['changePlans', PORTFOLIO.changePlans],
    ['releaseCandidates', PORTFOLIO.releaseCandidates],
  ];
  for (const [name, collection] of scopedCollections) {
    for (const record of collection) {
      for (const field of tenantFields) {
        assert.ok(record[field] !== undefined && record[field] !== null, `${name}.${field} missing on ${record.id}`);
      }
      const org = organizationByTenantTag.get(record.tenantTag);
      assert.ok(org, `${name} has unknown tenantTag ${record.tenantTag}`);
      assert.equal(record.organizationId, org.id, `${name}.${record.id} organization mismatch`);
      assert.ok(SYNTHETIC_HEALTHCARE_VISIBILITIES.includes(record.visibility), `${name}.${record.id} visibility`);
      assert.ok(SYNTHETIC_HEALTHCARE_CLASSIFICATIONS.includes(record.classification), `${name}.${record.id} classification`);
      assert.equal(record.tenantTag.includes(JSON.stringify(record.visibility)), false);
    }
  }

  const idSets = PORTFOLIO.organizations.map((org) => {
    const ids = [
      ...PORTFOLIO.workspaces.filter((item) => item.organizationId === org.id).map((item) => item.id),
      ...PORTFOLIO.projects.filter((item) => item.organizationId === org.id).map((item) => item.id),
      ...PORTFOLIO.repositories.filter((item) => item.organizationId === org.id).map((item) => item.id),
      ...PORTFOLIO.syntheticPatients.filter((item) => item.organizationId === org.id).map((item) => item.id),
      ...PORTFOLIO.syntheticBookings.filter((item) => item.organizationId === org.id).map((item) => item.id),
    ];
    return new Set(ids);
  });
  for (const id of idSets[0]) assert.equal(idSets[1].has(id), false, `cross-tenant id collision ${id}`);
  const nlProject = PORTFOLIO.projects.find((project) => project.id === 'proj-nl-patient-app');
  const dfProject = PORTFOLIO.projects.find((project) => project.id === 'proj-df-patient-app');
  assert.notEqual(nlProject.tenantTag, dfProject.tenantTag);
  assert.notEqual(nlProject.repositoryId, dfProject.repositoryId);
  assert.notEqual(
    PORTFOLIO.syntheticPatients.find((patient) => patient.id === 'fic-patient-nl-01').recordDigest,
    PORTFOLIO.syntheticPatients.find((patient) => patient.id === 'fic-patient-df-01').recordDigest,
  );
});

test('isolation acceptance scenarios cover search, caches, embeddings, memory, exports, logs, plugins and workers', () => {
  assert.equal(PORTFOLIO.isolation.surfaces.length, 8);
  assert.deepEqual(
    PORTFOLIO.isolation.surfaces.map((surface) => surface.surface),
    [...SYNTHETIC_HEALTHCARE_ISOLATION_SURFACES],
  );
  assert.deepEqual(
    [...SYNTHETIC_HEALTHCARE_ISOLATION_SURFACES],
    ['search', 'caches', 'embeddings', 'memory', 'exports', 'logs', 'plugins', 'workers'],
  );
  assert.equal(PORTFOLIO.isolation.expectedCrossTenantLeaks, 0);
  assert.equal(PORTFOLIO.isolation.executed, false);
  assert.equal(PORTFOLIO.isolation.mode, 'descriptor_only_no_runtime');
  for (const surface of PORTFOLIO.isolation.surfaces) {
    assert.equal(surface.expectedCrossTenantMatches, 0);
    assert.equal(surface.expected, 'zero_cross_tenant_records');
    assert.equal(surface.negativeProbe.expected, 'denied_or_empty');
    assert.ok(surface.probe.length > 20);
    for (const tag of PORTFOLIO.organizations.map((org) => org.tenantTag)) {
      assert.equal(surface.probe.includes(tag), false);
    }
  }
  const inScenarioList = PORTFOLIO.acceptanceScenarios.filter((scenario) => scenario.surface);
  assert.equal(inScenarioList.length, 8);
  assert.deepEqual(
    inScenarioList.map((scenario) => scenario.surface),
    [...SYNTHETIC_HEALTHCARE_ISOLATION_SURFACES],
  );
  assert.deepEqual(
    listSyntheticIsolationAcceptanceScenarios(PORTFOLIO).map((scenario) => scenario.id),
    inScenarioList.map((scenario) => scenario.id),
  );
  for (const scenario of inScenarioList) {
    assert.equal(scenario.id, `R03-ISO-${scenario.surface.toUpperCase()}`);
    assert.equal(scenario.category, 'tenant_isolation');
    assert.equal(scenario.executed, false);
    assert.equal(scenario.status, 'planned_not_executed');
    assert.equal(scenario.evidence, 'fixture_descriptor_only');
    assert.equal(scenario.check.type, 'zero_cross_tenant');
    assert.equal(scenario.check.surface, scenario.surface);
    assert.equal(scenario.check.expectedCrossTenantMatches, 0);
    assert.match(scenario.expected, /Zero cross-tenant records/);
  }
  assert.equal(PORTFOLIO.acceptanceScenarios.length, 26);
  assert.equal(new Set(PORTFOLIO.acceptanceScenarios.map((scenario) => scenario.id)).size, 26);
  assert.equal(PORTFOLIO.acceptanceScenarios.every((scenario) => scenario.executed === false), true);
  assert.equal(PORTFOLIO.acceptanceScenarios.every((scenario) => scenario.status === 'planned_not_executed'), true);
});

test('V9 lineage, 3D quality and AI evaluation are placeholder references only', () => {
  const placeholders = PORTFOLIO.v9Placeholders;
  assert.equal(placeholders.mode, 'placeholder_reference_only');
  assert.equal(placeholders.implemented, false);
  assert.equal(placeholders.items.length, 3);
  assert.deepEqual(
    placeholders.items.map((item) => item.id),
    ['placeholder-v9-lineage', 'placeholder-v9-3d-quality', 'placeholder-v9-ai-evaluation'],
  );
  for (const item of placeholders.items) {
    assert.equal(item.status, 'placeholder_ref_only');
    assert.equal(item.implemented, false);
    assert.equal(item.executed, false);
    assert.ok(item.gateRefs.length >= 2);
    assert.ok(item.gateRefs.every((ref) => /^[A-Z]{2}-\d{2}$/.test(ref)));
    assert.match(item.note, /placeholder|reference|not /i);
  }
  const [lineage, quality, evaluation] = placeholders.items;
  assert.deepEqual(lineage.gateRefs, ['PF-05', 'DE-01', 'DE-02', 'DE-03', 'ML-01']);
  assert.deepEqual(lineage.fixtureHook.lineageEdges, [
    { from: 'fic-booking-nl-01', to: 'synthetic-dataset-manifest-nl-v1' },
    { from: 'synthetic-dataset-manifest-nl-v1', to: 'synthetic-model-card-nl-booking-assistant-v0' },
  ]);
  assert.deepEqual(quality.gateRefs, ['CV-01', 'CV-02', 'CV-03']);
  assert.equal(quality.fixtureHook.toleranceStatus, 'not_measured');
  assert.equal(quality.fixtureHook.benchmarkStatus, 'not_run');
  assert.deepEqual(evaluation.gateRefs, ['ML-02', 'QA-01']);
  assert.equal(evaluation.fixtureHook.result, 'not_run');
  assert.equal(evaluation.fixtureHook.thresholds, 'not_declared');
  assert.equal(
    byId(PORTFOLIO.projects).get(quality.fixtureHook.projectId).kind,
    'synthetic_aesthetics_project',
  );
  assert.ok(byId(PORTFOLIO.dirtyChanges).has(evaluation.fixtureHook.casesRef));
  for (const scenario of PORTFOLIO.acceptanceScenarios.filter((entry) => entry.category === 'v9_placeholder')) {
    assert.equal(scenario.executed, false);
    assert.equal(scenario.check.type, 'placeholder_only');
    assert.equal(scenario.check.expectedStatus, 'placeholder_ref_only');
    assert.ok(placeholders.items.some((item) => item.id === scenario.check.placeholderId));
  }
});

test('the scoped change plan previews without writes, tests, reviews independently and reverses to before', () => {
  assert.equal(PORTFOLIO.changePlans.length, 1);
  const plan = PORTFOLIO.changePlans[0];
  assert.equal(plan.id, 'change-plan-r03-nl-booking-contract');
  assert.equal(plan.executed, false);
  assert.equal(plan.kind, 'scoped_change_plan_fixture');
  const agent = byId(PORTFOLIO.concurrentAgents).get(plan.authorAgentId);
  assert.ok(agent);
  assert.equal(plan.branch, agent.branch);
  assert.deepEqual(plan.scope.allowedWritePaths, agent.writeScope);
  assert.equal(plan.scope.allowedWriteCount, 1);
  assert.equal(plan.scope.maxChangedFiles, 1);
  assert.equal(plan.preview.mode, 'dry_run_no_writes');
  assert.equal(plan.preview.executed, false);
  assert.equal(plan.preview.writesPerformed, 0);
  assert.equal(plan.preview.requiresApproval, true);
  assert.equal(plan.preview.approvalState, 'pending');
  assert.equal(plan.preview.files.length, 1);
  assert.ok(plan.scope.allowedWritePaths.includes(plan.preview.files[0].path));
  assert.equal(
    plan.preview.diffDigest,
    sha256Hex({
      schema: 'shall.syntheticHealthcarePortfolio.previewDiff.v1',
      planId: plan.id,
      files: plan.preview.files,
      summary: plan.preview.summary,
    }),
  );
  assert.match(plan.preview.diffDigest, HEX64);

  assert.equal(plan.tests.status, 'planned_not_executed');
  assert.equal(plan.tests.requiredChecks.length, 4);
  assert.deepEqual(
    plan.tests.requiredChecks.map((check) => check.id),
    [
      'unit-shared-contracts',
      'consumer-contract-compat-patient-app',
      'tenant-isolation-matrix',
      'snapshot-preservation-check',
    ],
  );
  const compat = plan.tests.requiredChecks.find((check) => check.kind === 'consumer_compatibility');
  assert.equal(compat.expectedOutcome, 'fail_until_incompatible_consumer_is_remediated');
  assert.ok(
    PORTFOLIO.incompatibleConsumers.some((consumer) => consumer.id === compat.linkedIncompatibleConsumerId),
  );
  assert.ok(plan.linkedIncompatibleConsumerIds.includes(compat.linkedIncompatibleConsumerId));

  assert.equal(plan.review.required, true);
  assert.equal(plan.review.independent, true);
  assert.equal(plan.review.state, 'pending');
  assert.equal(plan.review.reviewerDistinctFromAuthor, true);
  assert.equal(plan.review.selfApprovalAllowed, false);
  assert.notEqual(plan.review.reviewerAgentId, plan.review.authorAgentId);
  assert.equal(plan.review.authorAgentId, agent.id);
  assert.ok(plan.review.requiredArtifacts.length >= 4);
  assert.equal(
    plan.review.requiredArtifacts.find((artifact) => artifact.name === 'preview diff digest').digest,
    plan.preview.diffDigest,
  );

  assert.equal(plan.reverse.required, true);
  assert.equal(plan.reverse.expectedPostReverseSnapshotDigest, PORTFOLIO.snapshot.before.digest);
  assert.equal(plan.reverse.preservesDirtyChanges, true);
  assert.equal(plan.reverse.restoresBeforeSnapshot, true);
  assert.equal(plan.reverse.reversesScopedCommitOnly, true);
  assert.deepEqual(plan.reverse.reversesFiles, [...agent.writeScope]);
  assert.ok(plan.reverse.steps.length >= 4);
});

test('the deliberately broken release candidate is rejected and the pure gate never releases it', () => {
  assert.equal(PORTFOLIO.releaseCandidates.length, 1);
  const candidate = PORTFOLIO.releaseCandidates[0];
  assert.equal(candidate.released, false);
  assert.equal(candidate.overrideAllowed, false);
  assert.equal(candidate.expectedDecision, 'rejected');
  assert.equal(candidate.blockedByIncompatibleConsumers.length, 1);
  assert.ok(PORTFOLIO.incompatibleConsumers.some((entry) => entry.id === candidate.blockedByIncompatibleConsumers[0]));
  assert.equal(candidate.mandatoryChecks.length, 4);
  const failed = candidate.mandatoryChecks.filter((check) => check.simulatedOutcome !== 'passed');
  assert.deepEqual(failed.map((check) => check.id), ['consumer-contract-compat-patient-app']);
  assert.equal(candidate.changePlanId, PORTFOLIO.changePlans[0].id);
  assert.match(candidate.commit, HEX40);

  const evaluation = evaluateSyntheticReleaseCandidate(candidate);
  assert.equal(evaluation.decision, 'rejected');
  assert.equal(evaluation.released, false);
  assert.equal(evaluation.fixtureOnly, true);
  assert.equal(evaluation.executed, false);
  assert.deepEqual(evaluation.mandatoryFailureIds, ['consumer-contract-compat-patient-app']);
  assert.ok(evaluation.rejectionReasons.includes('consumer-contract-compat-patient-app'));
  assert.ok(evaluation.rejectionReasons.includes(
    'incompatible_consumer:incompatible-consumer-nl-patient-app-booking-status',
  ));
  assert.deepEqual(evaluation.rejectionReasons, candidate.expectedRejectionReasons);
  assert.ok(PORTFOLIO.acceptanceScenarios.some((scenario) => scenario.id === 'R03-BROKEN-RELEASE-REJECTED'));

  const repaired = structuredClone(candidate);
  repaired.mandatoryChecks = repaired.mandatoryChecks.map((check) => ({ ...check, simulatedOutcome: 'passed' }));
  repaired.blockedByIncompatibleConsumers = [];
  const accepted = evaluateSyntheticReleaseCandidate(repaired);
  assert.equal(accepted.decision, 'accepted');
  assert.equal(accepted.released, false);
  assert.deepEqual(accepted.rejectionReasons, []);

  assert.throws(
    () => evaluateSyntheticReleaseCandidate({}),
    (error) => error instanceof SyntheticHealthcarePortfolioError
      && error.code === 'syntheticHealthcarePortfolio/release-candidate',
  );
});

test('the descriptor is a deeply frozen fixture plan with no runtime or real-world access', () => {
  assert.equal(isDeepFrozen(PORTFOLIO), true);
  assert.throws(() => { PORTFOLIO.accessBoundary.externalNetwork = true; }, TypeError);
  assert.throws(() => { PORTFOLIO.repositories.push({}); }, TypeError);
  assert.equal(PORTFOLIO.capabilities.generatesDeterministicDescriptor, true);
  for (const flag of [
    'readsFilesystem',
    'writesFilesystem',
    'usesNetwork',
    'usesClock',
    'usesRandomness',
    'executesRehearsal',
    'runsTests',
    'persists',
    'runtimeWired',
    'usesRealData',
    'grantsRealAccess',
  ]) {
    assert.equal(SYNTHETIC_HEALTHCARE_CAPABILITIES[flag], false, `capability ${flag}`);
    assert.equal(PORTFOLIO.capabilities[flag], false, `portfolio capability ${flag}`);
  }
  const boundary = PORTFOLIO.accessBoundary;
  assert.equal(boundary.mode, 'inline_fictional_fixture_plan_only');
  for (const flag of [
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
  ]) {
    assert.equal(boundary[flag], false, `access boundary ${flag}`);
  }
  assert.equal(boundary.requiresExplicitAuthorizationForRealData, true);
  assert.ok(PORTFOLIO.limitations.some((line) => /Fixture plan only/.test(line)));
  assert.ok(PORTFOLIO.limitations.some((line) => /placeholder references only/.test(line)));
  assert.equal(JSON.stringify(PORTFOLIO).includes('http'), false);
});

test('the module is pure: only node:crypto is imported and no clock, randomness, fs, network or process API is used', () => {
  const source = readFileSync(fileURLToPath(MODULE_URL), 'utf8');
  const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(specifiers)], ['node:crypto']);
  for (const forbidden of [
    'node:fs',
    'node:net',
    'node:http',
    'node:https',
    'node:child_process',
    'child_process',
    'Date.now',
    'Math.random',
    'process.env',
    'process.exit',
    'setTimeout',
    'setInterval',
    'fetch(',
    'execSync',
    'spawn(',
    'require(',
  ]) {
    assert.equal(source.includes(forbidden), false, `module must not reference ${forbidden}`);
  }
});

test('canonical JSON and SHA-256 helpers are deterministic and reject non-JSON data', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson('x'), '"x"');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('abc'), sha256Hex('abc'));
  assert.equal(sha256Hex({ a: 1 }), sha256Hex({ a: 1 }));
  assert.throws(() => canonicalJson(Number.NaN), SyntheticHealthcarePortfolioError);
  assert.throws(() => canonicalJson(Number.POSITIVE_INFINITY), SyntheticHealthcarePortfolioError);
  assert.throws(() => canonicalJson(undefined), SyntheticHealthcarePortfolioError);
  assert.throws(() => canonicalJson(() => {}), SyntheticHealthcarePortfolioError);
  assert.throws(() => digestSyntheticHealthcarePortfolio(null), SyntheticHealthcarePortfolioError);
  assert.throws(
    () => listSyntheticIsolationAcceptanceScenarios({ ...PORTFOLIO, digest: '0'.repeat(64) }),
    (error) => error instanceof SyntheticHealthcarePortfolioError
      && error.code === 'syntheticHealthcarePortfolio/bad-digest',
  );
});

test('every scoped record uses a known tenantTag and there is no non-fictional identity marker', () => {
  const knownTenantTags = new Set(PORTFOLIO.organizations.map((org) => org.tenantTag));
  const allObjects = collectStrings(PORTFOLIO);
  for (const item of [
    ...PORTFOLIO.workspaces,
    ...PORTFOLIO.projects,
    ...PORTFOLIO.repositories,
    ...PORTFOLIO.dirtyChanges,
    ...PORTFOLIO.concurrentAgents,
    ...PORTFOLIO.conflictingBranches,
    ...PORTFOLIO.incompatibleConsumers,
    ...PORTFOLIO.syntheticPatients,
    ...PORTFOLIO.syntheticBookings,
    ...PORTFOLIO.syntheticClinicalOutputs,
  ]) {
    assert.ok(knownTenantTags.has(item.tenantTag), `${item.id} has unknown tenantTag ${item.tenantTag}`);
  }
  for (const text of allObjects.map(([, value]) => value)) {
    assert.equal(/\b[A-Z]{2}\d{2}\b/.test(text), false);
    assert.equal(/\b05\d{8}\b|\b\+20\d{9}\b/.test(text), false);
  }
  assert.ok(PORTFOLIO.syntheticPatients.every((patient) => patient.fictionalMarker === 'FICTIONAL'));
  assert.ok(PORTFOLIO.syntheticBookings.every((booking) => booking.fictionalMarker.includes('FICTIONAL')));
  assert.ok(allObjects.some(([, value]) => value === 'FICTIONAL'));
  assert.ok(allObjects.some(([, value]) => value === 'FICTIONAL ORGANIZATION'));
});
