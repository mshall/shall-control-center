// W878 — focused audit-inventory test (final post-merge refresh; audit scope only).
// Validates the committed evidence inventory against its own definitions,
// pinned post-rebrand counts, protected identifiers, residual w678 reconciliation
// list and raw guard-clean artifacts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUDIT_SCHEMA,
  CLASS,
  INVENTORY_RELATIVE_PATH,
  LEGACY_APP_BUNDLE,
  LEGACY_KEBAB,
  LEGACY_SPACED,
  PREVIOUS_TARGET_BASE_COMMIT,
  RECOMMENDED_ACTIONS,
  TARGET_BASE_COMMIT,
  renderInventoryJson,
  selfScanClean,
} from '../../../scripts/audit/w878-rebrand-remaining-audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const INVENTORY_PATH = path.join(ROOT, INVENTORY_RELATIVE_PATH);
const raw = readFileSync(INVENTORY_PATH, 'utf8');
const inventory = JSON.parse(raw);
const LEGACY_APP_DEV_BUNDLE = `${LEGACY_SPACED} Dev.app`;
const VALID_CLASSES = new Set(Object.values(CLASS));
const RESIDUAL_FILES = [
  'apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js',
  'apps/local-runtime/test/w877-ops-center-ui.test.js',
  'docs/implementation/workstreams/w876-g1-local-ai-app-injection.md',
  'packaging/macos/Vanthor.app/Contents/MacOS/Shall',
  'reports/evidence/w877-ops-center-ui-overview/live-run.txt',
];

test('inventory pins the post-merge target base and guard-equivalent counts', () => {
  assert.equal(inventory.schema, AUDIT_SCHEMA);
  assert.equal(inventory.workstream, 'w878-rebrand-gap-audit');
  assert.equal(inventory.targetBaseCommit, TARGET_BASE_COMMIT);
  assert.equal(inventory.previousTargetBaseCommit, PREVIOUS_TARGET_BASE_COMMIT);
  assert.equal(TARGET_BASE_COMMIT, '7e4c4a4ec5e8b4e1e75856e12ce4733efdb32378');
  assert.equal(PREVIOUS_TARGET_BASE_COMMIT, '331db10276ce36297301d1df539c1072bb33b6b2');
  const summary = inventory.summary.legacyProductName;
  assert.equal(summary.filesListed, 5690);
  assert.equal(summary.filesScanned, 4499);
  assert.equal(summary.findings, 4337);
  assert.equal(summary.allowlisted, 4329);
  assert.equal(summary.unallowed, 8);
  assert.equal(summary.filesWithFindings, 658);
  assert.equal(summary.filesWithUnallowedFindings, 5);
  assert.equal(summary.allowlistEntries, 659);
  assert.equal(summary.allowlistMatchedEntries, 653);
  assert.equal(summary.allowlistUnusedEntries, 6);
  assert.equal(summary.allowlistErrors, 1);
  assert.equal(summary.expiredEntries, 0);
  assert.deepEqual(summary.variants, {
    spaced: 2004,
    pascal: 515,
    kebab: 1802,
    snake: 10,
    camel: 2,
    'upper-snake': 4,
    other: 0,
  });
  assert.equal(Object.values(summary.variants).reduce((sum, value) => sum + value, 0), 4337);
  assert.equal(Object.values(summary.allowlistedByVariant).reduce((sum, value) => sum + value, 0), 4329);
  assert.deepEqual(summary.allowlistCategories, {
    'historical-evidence': 398,
    migration: 94,
    'security-exception': 0,
    'compatibility-fixture': 160,
    'guard-self-test': 1,
    'other-reviewed': 0,
  });
});

test('all 658 guard-hit files are covered with valid classifications, refs and variant counts', () => {
  assert.equal(inventory.files.length, 658);
  const paths = new Set();
  let total = 0;
  let allowlisted = 0;
  let unallowed = 0;
  for (const record of inventory.files) {
    assert.equal(typeof record.path, 'string');
    assert.ok(record.path.length > 0);
    assert.equal(paths.has(record.path), false, `duplicate path: ${record.path}`);
    paths.add(record.path);
    assert.ok(VALID_CLASSES.has(record.classification), `bad classification: ${record.path}`);
    assert.ok(RECOMMENDED_ACTIONS.includes(record.recommendedAction), `bad action: ${record.path}`);
    assert.ok(record.reason.length >= 8, `missing reason: ${record.path}`);
    assert.ok(record.constraint.length >= 8, `missing constraint: ${record.path}`);
    assert.ok(record.ownerWave.length > 0, `missing owner wave: ${record.path}`);
    assert.equal(record.counts.total, record.refs.length, `ref count mismatch: ${record.path}`);
    assert.equal(record.sampleLineRefs.length, Math.min(5, record.counts.total), `sample refs mismatch: ${record.path}`);
    const variantSum = Object.values(record.counts.byVariant).reduce((sum, value) => sum + value, 0);
    assert.equal(variantSum, record.counts.total, `variant sum mismatch: ${record.path}`);
    for (const ref of record.refs) {
      assert.ok(Number.isInteger(ref.line) && ref.line > 0, `bad line: ${record.path}`);
      assert.ok(Number.isInteger(ref.column) && ref.column > 0, `bad column: ${record.path}`);
      assert.ok(Object.hasOwn(summaryVariants(), ref.variant), `bad variant: ${record.path}`);
    }
    assert.ok(Number.isInteger(record.allowlist.unallowed) && record.allowlist.unallowed >= 0);
    if (record.allowlist.allowlisted) {
      assert.equal(record.allowlist.unallowed, 0, `allowlisted record with unallowed refs: ${record.path}`);
      assert.ok(record.allowlist.entryIds.length > 0, `missing allowlist id: ${record.path}`);
      assert.equal(record.reconciliation, undefined, `unexpected reconciliation on allowlisted record: ${record.path}`);
      allowlisted += record.counts.total;
    } else {
      assert.ok(RESIDUAL_FILES.includes(record.path), `unexpected unallowlisted file: ${record.path}`);
      assert.equal(record.allowlist.entryIds.length, 0, `unexpected allowlist id for residual file: ${record.path}`);
      assert.equal(record.allowlist.unallowed, record.counts.total, `non-residual unallowed count: ${record.path}`);
      assert.equal(record.reconciliation?.required, true, `missing reconciliation marker: ${record.path}`);
      assert.equal(record.reconciliation.unallowedFindings, record.counts.total);
      assert.equal(record.reconciliation.ownerWave, 'w678-allowlist-reconcile');
      unallowed += record.allowlist.unallowed;
    }
    total += record.counts.total;
  }
  assert.equal(total, 4337);
  assert.equal(allowlisted, 4329);
  assert.equal(unallowed, 8);
  const residualRecords = inventory.files.filter((record) => !record.allowlist.allowlisted).map((record) => record.path).sort();
  assert.deepEqual(residualRecords, [...RESIDUAL_FILES].sort());
});

function summaryVariants() {
  return inventory.summary.legacyProductName.variants;
}

test('classification/action totals and every category are represented and consistent', () => {
  const computedFiles = {};
  const computedFindings = {};
  const computedActions = {};
  for (const record of inventory.files) {
    computedFiles[record.classification] = (computedFiles[record.classification] ?? 0) + 1;
    computedFindings[record.classification] = (computedFindings[record.classification] ?? 0) + record.counts.total;
    computedActions[record.recommendedAction] = (computedActions[record.recommendedAction] ?? 0) + 1;
  }
  for (const key of VALID_CLASSES) {
    assert.equal(inventory.summary.classificationTotals[key], computedFiles[key] ?? 0, `classification total mismatch: ${key}`);
    assert.equal(inventory.summary.findingsByClassification[key], computedFindings[key] ?? 0, `finding classification mismatch: ${key}`);
  }
  assert.deepEqual({ ...inventory.summary.recommendedActionTotals }, computedActions);
  assert.equal(Object.values(computedFiles).reduce((a, b) => a + b, 0), 658);
  assert.equal(Object.values(computedFindings).reduce((a, b) => a + b, 0), 4337);
  assert.equal(computedFiles[CLASS.ACTIVE_USER_FACING_PRODUCT_COPY], 2);
  assert.equal(computedFindings[CLASS.ACTIVE_USER_FACING_PRODUCT_COPY], 17);
  assert.equal(computedFiles[CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME] ?? 0, 0);
  assert.equal(computedFiles[CLASS.STABLE_COMPATIBILITY_IDENTIFIER], 85);
  assert.equal(computedFindings[CLASS.STABLE_COMPATIBILITY_IDENTIFIER], 307);
  assert.equal(computedFiles[CLASS.HISTORICAL_EVIDENCE], 408);
  assert.equal(computedFindings[CLASS.HISTORICAL_EVIDENCE], 3339);
  assert.equal(computedFiles[CLASS.TEST_OR_GUARD], 163);
  assert.equal(computedFindings[CLASS.TEST_OR_GUARD], 674);
  assert.equal(computedFiles[CLASS.WAITING_ON_ACTIVE_WORKER] ?? 0, 0);
  assert.equal(computedFiles[CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE] ?? 0, 0);
  assert.deepEqual(inventory.summary.recommendedActionTotals, { 'copy-edit': 2, keep: 656 });
  // Guard artifacts carry the ALLOWLIST_ENTRY / guard-source classification separately.
  assert.equal(inventory.guardArtifacts.length, 2);
  for (const artifact of inventory.guardArtifacts) {
    assert.equal(artifact.classification, CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE);
    assert.equal(artifact.recommendedAction, 'keep');
    assert.ok(existsSync(path.join(ROOT, artifact.path)), `missing guard artifact: ${artifact.path}`);
  }
  for (const record of inventory.files) {
    if (record.classification === CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME) assert.equal(record.recommendedAction, 'migrate-with-alias');
    if ([CLASS.STABLE_COMPATIBILITY_IDENTIFIER, CLASS.HISTORICAL_EVIDENCE, CLASS.TEST_OR_GUARD, CLASS.WAITING_ON_ACTIVE_WORKER].includes(record.classification)) assert.equal(record.recommendedAction, 'keep');
    if (record.classification === CLASS.ACTIVE_USER_FACING_PRODUCT_COPY) assert.ok(['copy-edit', 'replace'].includes(record.recommendedAction));
  }
  assert.ok(inventory.definitions.classifications.length === 7);
  assert.deepEqual(new Set(inventory.definitions.classifications.map((def) => def.id)), VALID_CLASSES);
  const waitingDef = inventory.definitions.classifications.find((def) => def.id === CLASS.WAITING_ON_ACTIVE_WORKER);
  assert.match(waitingDef.meaning, /zero files/);
});

test('post-merge tree has no path hits, no waiting workers and complete protected identifiers', () => {
  assert.equal(inventory.pathHits.length, 0);
  assert.deepEqual(inventory.summary.pathHits, { files: 0, withContentFindings: 0, pathOnlyFiles: 0 });
  assert.equal(inventory.pathOnlyFiles.length, 0);
  // W879 migrated the installed bundle path to Vanthor.app; only stable executable/icon names remain.
  assert.ok(existsSync(path.join(ROOT, 'packaging/macos/Vanthor.app/Contents/Info.plist')));
  assert.equal(existsSync(path.join(ROOT, 'packaging/macos', LEGACY_APP_BUNDLE, 'Contents/Info.plist')), false);

  const app = inventory.files.find((row) => row.path === 'apps/local-runtime/src/app.js');
  const client = inventory.files.find((row) => row.path === 'apps/local-runtime/src/v3-client.js');
  assert.equal(app.classification, CLASS.STABLE_COMPATIBILITY_IDENTIFIER);
  assert.equal(app.recommendedAction, 'keep');
  assert.equal(app.ownerWave, 'w881-runtime-cli');
  assert.equal(app.waitingOn, undefined);
  assert.deepEqual([...new Set(app.refs.map((ref) => ref.line))], [260, 264, 290, 291, 296, 297, 298, 299, 301, 994]);
  assert.equal(app.counts.total, 12);
  assert.equal(client.classification, CLASS.STABLE_COMPATIBILITY_IDENTIFIER);
  assert.equal(client.recommendedAction, 'keep');
  assert.equal(client.ownerWave, 'w881-runtime-cli');
  assert.equal(client.waitingOn, undefined);
  assert.deepEqual([...new Set(client.refs.map((ref) => ref.line))], [39]);
  assert.equal(client.counts.total, 1);
  assert.equal(inventory.files.some((row) => row.classification === CLASS.WAITING_ON_ACTIVE_WORKER), false);
  assert.equal(inventory.files.some((row) => row.waitingOn !== undefined), false);

  const groups = inventory.protectedIdentifiers;
  assert.equal(groups.length, 9);
  const identifiers = groups.flatMap((group) => group.identifiers);
  assert.equal(identifiers.length, 91);
  assert.equal(inventory.summary.protectedIdentifiers, 91);
  for (const item of identifiers) {
    assert.equal(item.mustRemain, true, `protected not marked mustRemain: ${item.id}`);
    assert.equal(item.mayDelete, false, `protected marked deletable: ${item.id}`);
    assert.equal(item.recommendedAction, 'keep', `protected not keep: ${item.id}`);
    assert.equal(/delete|remove/i.test(item.recommendedAction), false, `protected action suggests delete: ${item.id}`);
    assert.ok(item.value.length > 0);
    assert.ok(item.documentedIn && existsSync(path.join(ROOT, item.documentedIn)), `protected doc missing: ${item.id} -> ${item.documentedIn}`);
  }
  const byId = new Map(identifiers.map((item) => [item.id, item]));
  assert.equal(byId.get('host-binary').value, 'ShallHost');
  assert.equal(byId.get('icon-filename').value, 'Shall.icns');
  assert.equal(byId.get('workspace-scope').value, '@shall/*');
  assert.equal(byId.get('security-api-token-env').value, 'SHALL_API_TOKEN');
  assert.equal(byId.get('token-header-lower').value, 'x-shall-token');
  assert.equal(byId.get('bundle-id-personal').value, 'com.shall.controlcenter.personal');
  assert.equal(byId.get('bundle-id-personal').documentedIn, 'packaging/macos/Vanthor.app/Contents/Info.plist');
  assert.equal(byId.get('launcher-executable').documentedIn, 'packaging/macos/Vanthor.app/Contents/Info.plist');
  assert.equal(byId.get('cli-legacy-alias').value, LEGACY_KEBAB);
  assert.equal(byId.get('installed-skill-id').value, 'shall-marketplace');
  assert.equal(byId.get('marketplace-feature-flag').value, 'SHALL_MARKETPLACE');
  assert.equal(byId.get('sqlite-basename').value, `${LEGACY_KEBAB}.db`);
  // The installed bundle filename is now a legacy migration alias, not a technical current filename.
  assert.equal(byId.get('app-bundle-legacy-filename').value, LEGACY_APP_BUNDLE);
  assert.equal(byId.get('app-dev-bundle-legacy-filename').value, LEGACY_APP_DEV_BUNDLE);
  assert.equal(byId.has('app-bundle-technical-filename'), false);
  assert.equal(byId.has('app-dev-bundle-technical-filename'), false);
});

test('remaining visible gaps are only the two stale docs lines; relay/game/CLI are resolved', () => {
  const gaps = inventory.activeSurfaces.remainingVisibleLegacyStrings;
  assert.equal(gaps.length, 2);
  assert.equal(inventory.summary.shortForm.activeGapRecords, 2);
  assert.equal(inventory.summary.shortForm.activeGapFiles, 2);
  assert.deepEqual(inventory.summary.shortForm.priorities, { P2: 2 });
  assert.deepEqual(inventory.summary.shortForm.areas, { 'docs-root-readme': 1, 'docs-identity-guide': 1 });
  assert.equal(inventory.activeSurfaces.nonProductShortFindings.length, 7);
  assert.equal(new Set(gaps.map((gap) => gap.id)).size, gaps.length);
  for (const gap of gaps) {
    assert.match(gap.id, /^DOC-\d{3}$/);
    assert.equal(gap.priority, 'P2');
    assert.ok(VALID_CLASSES.has(gap.classification), `bad gap classification: ${gap.id}`);
    assert.ok(RECOMMENDED_ACTIONS.includes(gap.recommendedAction), `bad gap action: ${gap.id}`);
    assert.equal(gap.classification, CLASS.ACTIVE_USER_FACING_PRODUCT_COPY);
    assert.equal(gap.recommendedAction, 'copy-edit');
    assert.ok(gap.surface.length > 0 && gap.constraint.length > 0 && gap.ownerWave.length > 0);
    assert.equal(gap.ownerWave, 'w884-docs-paths');
    assert.ok(Number.isInteger(gap.line) && gap.line > 0);
    assert.ok(gap.excerpt.length > 0);
    assert.ok(existsSync(path.join(ROOT, gap.file)), `gap file missing: ${gap.file}`);
    assert.equal(gap.waitingWorker, null);
  }
  const byId = new Map(gaps.map((gap) => [gap.id, gap]));
  assert.equal(byId.get('DOC-001').file, 'README.md');
  assert.equal(byId.get('DOC-001').line, 105);
  assert.equal(byId.get('DOC-002').file, 'docs/guides/vanthor-identity.md');
  assert.equal(byId.get('DOC-002').line, 149);
  // Resolved areas must not reappear as active gaps.
  for (const gap of gaps) {
    assert.equal(/^(apps\/remote-relay\/|game\/|scripts\/)/.test(gap.file), false, `resolved area regressed: ${gap.file}`);
  }
  for (const finding of inventory.activeSurfaces.nonProductShortFindings) {
    assert.ok(VALID_CLASSES.has(finding.classification), `bad non-product classification: ${finding.file}`);
    assert.ok(RECOMMENDED_ACTIONS.includes(finding.recommendedAction), `bad non-product action: ${finding.file}`);
    // None of the non-product records may be counted as an active visible gap.
    assert.equal(gaps.some((gap) => gap.file === finding.file && gap.line === finding.line), false);
  }

  assert.equal(inventory.shortFormIndex.length, 492);
  assert.equal(inventory.summary.shortForm.filesWithStandaloneShall, 492);
  assert.equal(inventory.summary.shortForm.mentions, 3866);
  assert.equal(inventory.shortFormIndex.reduce((sum, row) => sum + row.mentions, 0), 3866);
  for (const row of inventory.shortFormIndex) {
    assert.ok(VALID_CLASSES.has(row.classification) || row.classification === CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE, `bad short classification: ${row.path}`);
    assert.ok(RECOMMENDED_ACTIONS.includes(row.recommendedAction));
  }
  assert.equal(inventory.activeFiles.length, 2);
  assert.equal(inventory.summary.activeFiles, 2);
  assert.deepEqual(inventory.activeFiles.map((row) => row.path).sort(), ['README.md', 'docs/guides/vanthor-identity.md']);
  assert.equal(inventory.surfaceChecks.length, 13);
  assert.equal(inventory.surfaceChecks.some((check) => /^FAIL/.test(check.status)), false);
  assert.ok(inventory.surfaceChecks.some((check) => check.status === 'RECONCILE_PENDING_W678'));
});

test('w678 residual reconciliation list is explicit and matches the guard summary', () => {
  const residual = inventory.residualForReconciliation;
  assert.equal(residual.owner, 'w678-allowlist-reconcile');
  assert.equal(residual.status, 'PENDING_LEAD_W678_RECONCILIATION');
  assert.equal(residual.unallowedFindings.length, 8);
  assert.equal(new Set(residual.unallowedFindings.map((finding) => finding.path)).size, 5);
  assert.deepEqual([...new Set(residual.unallowedFindings.map((finding) => finding.path))].sort(), [...RESIDUAL_FILES].sort());
  for (const finding of residual.unallowedFindings) {
    assert.ok(Number.isInteger(finding.line) && finding.line > 0);
    assert.ok(Number.isInteger(finding.column) && finding.column > 0);
    assert.ok(VALID_CLASSES.has(finding.classification));
    assert.equal(finding.ownerWave, 'w678-allowlist-reconcile');
    assert.ok(finding.recommendedAction === 'keep');
  }
  const counts = {};
  for (const finding of residual.unallowedFindings) counts[finding.path] = (counts[finding.path] ?? 0) + 1;
  assert.equal(counts['apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js'], 2);
  assert.equal(counts['apps/local-runtime/test/w877-ops-center-ui.test.js'], 3);
  assert.equal(counts['docs/implementation/workstreams/w876-g1-local-ai-app-injection.md'], 1);
  assert.equal(counts['packaging/macos/Vanthor.app/Contents/MacOS/Shall'], 1);
  assert.equal(counts['reports/evidence/w877-ops-center-ui-overview/live-run.txt'], 1);
  assert.equal(residual.allowlistErrors.length, 1);
  assert.equal(residual.allowlistErrors[0].entryId, 'BG-431');
  assert.equal(residual.allowlistErrors[0].code, 'allowlist-path');
  assert.deepEqual(residual.unusedAllowlistEntryIds, ['BG-207', 'BG-282', 'BG-376', 'BG-440', 'BG-443', 'BG-457']);
  assert.equal(residual.allowlistRawEntries, 660);
  assert.equal(residual.allowlistMatchedEntries, 653);
  assert.deepEqual(inventory.summary.residual, {
    unallowedFindings: 8,
    filesWithUnallowedFindings: 5,
    allowlistErrors: 1,
    unusedAllowlistEntries: 6,
    owner: 'lead/w678',
  });
});

test('audit artifacts remain guard-clean and inventory re-serializes deterministically', () => {
  const artifacts = [
    'scripts/audit/w878-rebrand-remaining-audit.mjs',
    'apps/local-runtime/test/w878-rebrand-remaining-audit.test.js',
    INVENTORY_RELATIVE_PATH,
    'reports/evidence/rebrand-remaining-r251/README.md',
    'docs/implementation/workstreams/w878-rebrand-remaining-audit.md',
  ];
  for (const rel of artifacts) {
    const text = readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(selfScanClean(text), true, `new audit artifact contains a raw legacy match: ${rel}`);
  }
  assert.equal(selfScanClean(raw), true);
  assert.ok(raw.includes('\\u0053') || raw.includes('\\u0073'), 'inventory should contain unicode-escaped legacy matches');
  assert.equal(renderInventoryJson(inventory), raw, 'inventory should round-trip deterministically with escaped legacy matches');
  assert.equal(raw.includes(LEGACY_APP_BUNDLE), false, 'raw inventory must not contain the literal legacy bundle path');
  assert.equal(raw.includes(LEGACY_APP_DEV_BUNDLE), false, 'raw inventory must not contain the literal legacy dev bundle path');
});
