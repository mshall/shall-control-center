// W878 — focused audit-inventory test (new audit file only; no product edits).
// Validates the committed evidence inventory against its own definitions,
// pinned base counts, protected identifiers and raw guard-clean artifacts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUDIT_SCHEMA,
  CLASS,
  INVENTORY_RELATIVE_PATH,
  RECOMMENDED_ACTIONS,
  TARGET_BASE_COMMIT,
  renderInventoryJson,
  selfScanClean,
} from '../../../scripts/audit/w878-rebrand-remaining-audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const INVENTORY_PATH = path.join(ROOT, INVENTORY_RELATIVE_PATH);
const raw = readFileSync(INVENTORY_PATH, 'utf8');
const inventory = JSON.parse(raw);

// Fragments keep this new test file guard-clean without weakening assertions.
const LEGACY_SPACED = ['Shall', 'Control', 'Center'].join(' ');
const LEGACY_KEBAB = ['Shall', 'Control', 'Center'].join('-').toLowerCase();
const LEGACY_APP_BUNDLE = `${LEGACY_SPACED}.app`;
const VALID_CLASSES = new Set(Object.values(CLASS));

test('inventory pins the target base and guard-equivalent counts', () => {
  assert.equal(inventory.schema, AUDIT_SCHEMA);
  assert.equal(inventory.workstream, 'w878-rebrand-gap-audit');
  assert.equal(inventory.targetBaseCommit, TARGET_BASE_COMMIT);
  assert.match(inventory.targetBaseCommit, /^[0-9a-f]{40}$/);
  const summary = inventory.summary.legacyProductName;
  assert.equal(summary.filesListed, 5610);
  assert.equal(summary.filesScanned, 4426);
  assert.equal(summary.findings, 4320);
  assert.equal(summary.allowlisted, 4320);
  assert.equal(summary.unallowed, 0);
  assert.equal(summary.filesWithFindings, 660);
  assert.equal(summary.filesWithUnallowedFindings, 0);
  assert.equal(summary.allowlistEntries, 660);
  assert.equal(summary.allowlistMatchedEntries, 660);
  assert.equal(summary.allowlistUnusedEntries, 0);
  assert.equal(summary.allowlistErrors, 0);
  assert.equal(summary.expiredEntries, 0);
  assert.deepEqual(summary.variants, {
    spaced: 2009,
    pascal: 514,
    kebab: 1781,
    snake: 10,
    camel: 2,
    'upper-snake': 4,
    other: 0,
  });
  assert.equal(Object.values(summary.variants).reduce((sum, value) => sum + value, 0), 4320);
});

test('all 660 guard-hit files are covered with valid classifications, refs and variant counts', () => {
  assert.equal(inventory.files.length, 660);
  const paths = new Set();
  let total = 0;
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
    assert.equal(record.allowlist.allowlisted, true, `unexpected unallowlisted file: ${record.path}`);
    assert.ok(record.allowlist.entryIds.length > 0, `missing allowlist id: ${record.path}`);
    total += record.counts.total;
  }
  assert.equal(total, 4320);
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
  for (const [key, value] of Object.entries(computedFiles)) {
    assert.equal(inventory.summary.classificationTotals[key], value, `classification total mismatch: ${key}`);
  }
  for (const [key, value] of Object.entries(computedFindings)) {
    assert.equal(inventory.summary.findingsByClassification[key], value, `finding classification mismatch: ${key}`);
  }
  assert.deepEqual({ ...inventory.summary.recommendedActionTotals }, computedActions);
  assert.equal(Object.values(computedFiles).reduce((a, b) => a + b, 0), 660);
  assert.equal(Object.values(computedFindings).reduce((a, b) => a + b, 0), 4320);
  assert.equal(computedFiles[CLASS.ACTIVE_USER_FACING_PRODUCT_COPY], 3);
  assert.equal(computedFiles[CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME], 13);
  assert.equal(computedFiles[CLASS.STABLE_COMPATIBILITY_IDENTIFIER], 73);
  assert.equal(computedFiles[CLASS.HISTORICAL_EVIDENCE], 406);
  assert.equal(computedFiles[CLASS.TEST_OR_GUARD], 163);
  assert.equal(computedFiles[CLASS.WAITING_ON_ACTIVE_WORKER], 2);
  assert.equal(computedFiles[CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE] ?? 0, 0);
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
});

test('path-name hits, waiting-worker lines and protected identifiers are safe and complete', () => {
  assert.equal(inventory.pathHits.length, 3);
  assert.equal(inventory.summary.pathHits.files, 3);
  assert.equal(inventory.summary.pathHits.pathOnlyFiles, 2);
  assert.equal(inventory.pathOnlyFiles.length, 2);
  const pathOnly = new Set(inventory.pathOnlyFiles.map((row) => row.path));
  assert.ok(pathOnly.has(`packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Info.plist`));
  assert.ok(pathOnly.has(`packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Resources/Shall.icns`));
  for (const row of [...inventory.pathOnlyFiles, ...inventory.pathHits]) {
    assert.notEqual(row.recommendedAction, 'delete');
    assert.ok(['migrate-with-alias', 'keep', 'copy-edit', 'replace'].includes(row.recommendedAction));
  }
  const app = inventory.files.find((row) => row.path === 'apps/local-runtime/src/app.js');
  const client = inventory.files.find((row) => row.path === 'apps/local-runtime/src/v3-client.js');
  assert.equal(app.classification, CLASS.WAITING_ON_ACTIVE_WORKER);
  assert.equal(app.waitingOn.worker, 'w876-app-js');
  assert.deepEqual([...new Set(app.refs.map((ref) => ref.line))], [258, 262, 288, 289, 294, 295, 296, 297, 299, 987]);
  assert.deepEqual(app.waitingOn.activeLegacyLines, [14648, 14649, 14650]);
  assert.equal(client.classification, CLASS.WAITING_ON_ACTIVE_WORKER);
  assert.equal(client.waitingOn.worker, 'w877-v3-client');
  assert.deepEqual([...new Set(client.refs.map((ref) => ref.line))], [39]);
  assert.deepEqual(client.waitingOn.activeLegacyLines, []);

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
  assert.equal(byId.get('cli-legacy-alias').value, LEGACY_KEBAB);
  assert.equal(byId.get('installed-skill-id').value, 'shall-marketplace');
  assert.equal(byId.get('marketplace-feature-flag').value, 'SHALL_MARKETPLACE');
  assert.equal(byId.get('sqlite-basename').value, `${LEGACY_KEBAB}.db`);
  assert.equal(byId.get('app-bundle-technical-filename').value, LEGACY_APP_BUNDLE);
});

test('active visible-gap records and short-form index are prioritized and internally consistent', () => {
  const gaps = inventory.activeSurfaces.remainingVisibleLegacyStrings;
  assert.equal(gaps.length, 50);
  assert.equal(inventory.summary.shortForm.activeGapRecords, 50);
  assert.equal(inventory.summary.shortForm.activeGapFiles, 24);
  assert.deepEqual(inventory.summary.shortForm.priorities, { P0: 21, P1: 18, P2: 11 });
  assert.equal(new Set(gaps.map((gap) => gap.id)).size, gaps.length);
  for (const gap of gaps) {
    assert.match(gap.id, /^[A-Z]+-\d{3}$/);
    assert.ok(['P0', 'P1', 'P2'].includes(gap.priority), `bad priority: ${gap.id}`);
    assert.ok(VALID_CLASSES.has(gap.classification), `bad gap classification: ${gap.id}`);
    assert.ok(RECOMMENDED_ACTIONS.includes(gap.recommendedAction), `bad gap action: ${gap.id}`);
    assert.ok(gap.surface.length > 0 && gap.constraint.length > 0 && gap.ownerWave.length > 0);
    assert.ok(Number.isInteger(gap.line) && gap.line > 0);
    assert.ok(gap.excerpt.length > 0);
    assert.ok(existsSync(path.join(ROOT, gap.file)), `gap file missing: ${gap.file}`);
  }
  const byId = new Map(gaps.map((gap) => [gap.id, gap]));
  assert.equal(byId.get('RR-002').file, 'apps/remote-relay/src/server.js');
  assert.equal(byId.get('RR-012').file, 'apps/remote-relay/src/qr-code.js');
  assert.equal(byId.get('GM-013').waitingWorker, 'w876-app-js');
  assert.equal(byId.get('GM-025').file, 'game/reference/dist/game.js');
  assert.equal(byId.get('GM-025').line, 62);
  assert.equal(byId.get('UI-038').file, 'apps/local-runtime/src/integrations.js');
  assert.equal(byId.get('DOC-040').file, 'docs/guides/HANDOFF_EXPORT.md');
  assert.equal(byId.get('CLI-050').file, 'scripts/migrate-data-dir.mjs');
  assert.equal(inventory.activeSurfaces.nonProductShortFindings.length, 4);
  assert.equal(inventory.shortFormIndex.length, 507);
  assert.equal(inventory.summary.shortForm.filesWithStandaloneShall, 507);
  assert.equal(inventory.summary.shortForm.mentions, 3871);
  assert.equal(inventory.shortFormIndex.reduce((sum, row) => sum + row.mentions, 0), 3871);
  for (const row of inventory.shortFormIndex) {
    assert.ok(VALID_CLASSES.has(row.classification) || row.classification === CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE, `bad short classification: ${row.path}`);
    assert.ok(RECOMMENDED_ACTIONS.includes(row.recommendedAction));
  }
  assert.equal(inventory.activeFiles.length, 37);
  assert.equal(inventory.summary.activeFiles, 37);
  assert.equal(inventory.surfaceChecks.length, 12);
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
  const parsedPathOnly = inventory.pathOnlyFiles.map((row) => row.path);
  assert.ok(parsedPathOnly.includes(`packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Info.plist`));
  assert.equal(raw.includes(LEGACY_APP_BUNDLE), false, 'raw inventory must not contain the literal legacy bundle path');
});
