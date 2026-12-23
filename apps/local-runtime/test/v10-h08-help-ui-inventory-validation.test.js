// V7.1 H08 — SW-500 independent validation of the rendered help-hook inventory,
// re-pinned by SW-527 after v3-client added dedicated new-UI help triggers and
// the Project Health select hook.
//
// History kept honestly:
//   * SW-500 (w500) validated the SW-494 snapshot (931/893/38, 95.92%, 98 ?).
//   * SW-507 re-pinned after w499+w504; SW-522 re-pinned after w515+w516.
//   * SW-527 changed v3-client.js (5 dedicated ui.v7.* helpIds + trigger:true for
//     Release Provenance open/refresh, Context Quality refresh, Project Health
//     refresh + project select; 5 new HELP_EXTRA_ENTRIES) and re-ran the live
//     Chromium H08 inventory. This test recomputes the CURRENT snapshot from the
//     raw 935 rows and re-pins the 7 recorded input hashes. The w487 audit
//     evidence/docs, the w507 pinRefresh block and the w522 pinRefreshFinal
//     block and the w527 pinRefreshW527 block remain frozen history.
//   * SW-534 re-pinned the v3-client hash after w532 changed only the Project
//     Health freshness payload checker/validator (no DOM control, hook spec,
//     help id or help source change). pinRefreshW534 records the refresh.
//   * SW-551 re-pinned the v3-client hash after w548 changed only the Project
//     Health CI current/latest + delivery freshness validator in v7PhCheckedPayload
//     (no DOM control, hook spec, help id or help source change). pinRefreshW551
//     records the refresh; all earlier pin blocks stay frozen history.
//
// Truth that must NOT change: reviewed:false, 18 critical / 0 independent,
// coverage RED (18 missing-critical-verification), benchmark unreviewed,
// releaseReady false, 0 verifiedAt. Never a release claim.
//
// Run:
//   node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js
// Opt-in live wrapper (temp evidence only):
//   SHALL_H08_INVENTORY_VALIDATION_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//     node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  buildHelpIndex, checkHelpCoverage, getHelpArticle, searchHelp,
} from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TEST_DIR = join(REPO_ROOT, 'apps/local-runtime/test');

const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const INVENTORY_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const AUDIT_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json');
const VALIDATION_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json');
const REFRESH_DOC_PATH = join(REPO_ROOT, 'docs/implementation/workstreams/v7-help-h08-inventory-refresh.md');
const INVENTORY_DOC_PATH = join(REPO_ROOT, 'docs/implementation/workstreams/v10-h08-help-ui-inventory.md');
const AUDIT_DOC_PATH = join(REPO_ROOT, 'docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md');
const NEW_TEST_PATH = join(TEST_DIR, 'v10-help-new-ui-triggers.test.js');
const NEW_DOC_PATH = join(REPO_ROOT, 'docs/implementation/workstreams/v7-help-new-ui-triggers-and-select-hook.md');

const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);
const INVENTORY = JSON.parse(readFileSync(INVENTORY_PATH, 'utf8'));
const AUDIT = JSON.parse(readFileSync(AUDIT_PATH, 'utf8'));
const VALIDATION = JSON.parse(readFileSync(VALIDATION_PATH, 'utf8'));
const ITEMS = INVENTORY.inventory.items;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const normalize = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
const INVENTORY_HASH = sha256(readFileSync(INVENTORY_PATH));

const QUESTION_MARK_TRIGGER_RE = /^(?:\?|？)$|^(?:help|help me|مساعدة|المساعدة)(?:\s*[:—-].*)?$/i;

function parseClientArray(name) {
  const start = CLIENT.indexOf(`const ${name} = [`);
  assert.ok(start > 0, `${name} exists in v3-client.js`);
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, `${name} array terminates`);
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('[', start), end + 2)})`, {});
}
function parseHelpContextual() {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = ');
  assert.ok(start > 0, 'HELP_CONTEXTUAL exists');
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};', brace);
  assert.ok(end > brace, 'HELP_CONTEXTUAL terminates');
  return JSON.parse(CLIENT.slice(brace, end + 2));
}
function parseHelpExtraEntries() {
  const start = CLIENT.indexOf('const HELP_EXTRA_ENTRIES = ');
  assert.ok(start > 0, 'HELP_EXTRA_ENTRIES exists');
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};\n', brace);
  assert.ok(end > brace, 'HELP_EXTRA_ENTRIES terminates');
  return vm.runInNewContext(`(${CLIENT.slice(brace, end + 2)})`, {});
}
const HOOK_SPECS = parseClientArray('HELP_HOOK_SPECS');
const HOOK_SPECS_EXPANDED = parseClientArray('HELP_HOOK_SPECS_EXPANDED');
const HELP_EXTRA_ENTRIES = parseHelpExtraEntries();
const HELP_CONTEXTUAL = parseHelpContextual();
const ORIGINAL_HELP_IDS = [...new Set(HOOK_SPECS.flatMap((spec) => spec.helpIds || (spec.helpId ? [spec.helpId] : [])))];
const KNOWN_HELP_IDS = new Set([...Object.keys(HELP_CONTEXTUAL), ...Object.keys(HELP_EXTRA_ENTRIES), 'help.center']);

const MISSING_BY_SURFACE_EXPECTED = {
  sidebar: 2,
  'shell:header': 3,
  'settings:nav': 4,
  'settings:account': 1,
  'settings:experience-mode': 3,
  'settings:appearance': 10,
  'settings:themes': 9,
  'settings:canonical-index': 3,
  'settings:canonical-registry': 1,
  'dialog:account-menu': 1,
};

const EXPECTED_MISSING_ACTIONS = [
  'data-account-action=settings',
  'data-auth-action=migration-rollback',
  'data-custom-theme-color=primary',
  'data-custom-theme-color=secondary',
  'data-font-scale-reset',
  'data-logo-motion-set=off',
  'data-logo-motion-set=on',
  'data-logo-motion-set=system',
  'data-mode-set=command',
  'data-mode-set=professional',
  'data-mode-set=simple',
  'data-quick-theme',
  'data-settings-nav=appearance',
  'data-settings-nav=experience-mode',
  'data-settings-nav=themes',
  'data-settings-registry-index-section=appearance-accessibility',
  'data-settings-registry-index-section=general-desktop',
  'data-settings-registry-index-section=keyboard-shortcuts',
  'data-theme-preset=ember',
  'data-theme-preset=graphite',
  'data-theme-preset=harbor',
  'data-theme-preset=meadow',
  'data-theme-preset=plum',
  'data-theme-preset=teal',
  'data-theme-reset=1',
  'data-theme-set=dark',
  'data-theme-set=high-contrast',
  'data-theme-set=light',
  'data-theme-set=midnight',
  'data-theme-set=system',
  'id=v3-collapse',
  'id=v3-font-scale',
  'id=v3-mode-select',
  'id=v3-palette-open',
  'id=v3-panel-toggle',
  'id=v3-settings-search',
  'role=disclosure-summary|label=Canonical settings registry — 15 sections · 59 definitions',
];

const NEW_UI_HELP_IDS = [
  ['data-v7release-open=1', 'ui.v7.releaseProvenance.open', 'release-provenance', 'what'],
  ['data-v7release-refresh', 'ui.v7.releaseProvenance.refresh', 'release-provenance', 'read'],
  ['data-v7cq-refresh', 'ui.v7.contextQuality.refresh', 'context-quality', 'read'],
  ['data-v7ph-refresh', 'ui.v7.projectHealth.refresh', 'project-health', 'read'],
  ['data-v7ph-project', 'ui.v7.projectHealth.project', 'project-health', 'read'],
];

// ---------------------------------------------------------------------------
// 1. Counts independently re-derived from the 935 raw rows
// ---------------------------------------------------------------------------

test('SW-527 counts — independent recomputation of the 935 raw items reproduces 935/898/37, 96.04% RED, 74 surfaces and 102 ? triggers', () => {
  assert.equal(INVENTORY.schema, 'shall.evidence.v1');
  assert.equal(INVENTORY.id, 'v10-h08-help-ui-inventory-2026-12-23');
  assert.equal(INVENTORY.kind, 'v10-h08-help-ui-inventory');
  assert.equal(INVENTORY.worker, 'w527-help-triggers');
  assert.equal(INVENTORY.task, 'SW-527 / H08 (refresh after v3-client new-UI help triggers + Project Health select hook)');
  assert.equal(INVENTORY.branch, 'swarm/v7-help-new-ui-triggers-and-select-hook');
  assert.equal(INVENTORY.baseCommit, '1f0153e8');
  assert.equal(INVENTORY.worktree, '.worktrees/worker-527-help-triggers');
  assert.deepEqual(INVENTORY.timeline, { treeId: 'tree-5b69afa374319480', tasks: ['SW-527', 'H04', 'H08'] });
  assert.equal(INVENTORY.ok, true);
  assert.match(INVENTORY.startedAt, /^2026-12-23T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.match(INVENTORY.finishedAt, /^2026-12-23T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(Date.parse(INVENTORY.finishedAt) > Date.parse(INVENTORY.startedAt), 'finishedAt is after startedAt');
  assert.ok(Number.isInteger(INVENTORY.runtime.port) && INVENTORY.runtime.port > 1024, 'dynamic loopback port recorded');
  assert.equal(INVENTORY.runtime.dbIsTemp, true);
  assert.equal(INVENTORY.runtime.dataDirIsTemp, true);
  assert.equal(INVENTORY.runtime.schedulerStarted, false);
  assert.equal(INVENTORY.fixture.syntheticOnly, true);
  assert.equal(INVENTORY.browser.engine, 'chromium');
  assert.equal(INVENTORY.browser.headless, true);
  assert.equal(INVENTORY.browser.version, '161.0.8219.4');
  assert.deepEqual(INVENTORY.browser.viewport, { width: 1440, height: 900 });
  assert.equal(INVENTORY.browser.colorScheme, 'light');
  assert.equal(INVENTORY.screenshots.length, 0, 'SW-527 regenerated no screenshots');

  assert.equal(INVENTORY.inventory.schema, 'shall.v10.help-ui-inventory.v1');
  assert.equal(INVENTORY.inventory.controlCount, ITEMS.length);
  assert.equal(ITEMS.length, 935);
  assert.equal(INVENTORY.inventory.surfaceCount, 74);
  assert.equal(INVENTORY.inventory.surfaces.length, 74);

  // Independently re-derive the hook kind of every row from the raw fields.
  const hookKinds = ITEMS.map((item) => {
    const describedByHelpIds = item.ariaDescribedByHelpIds || [];
    const kind = item.helpId ? 'data-help-id' : (describedByHelpIds.length ? 'aria-describedby' : null);
    assert.equal(item.helpHookKind, kind, `hook kind matches helpId/ariaDescribedByHelpIds for ${item.surfaceId} ${item.action}`);
    if (kind === 'data-help-id') assert.ok(['self', 'ancestor'].includes(item.helpHookVia), `${item.surfaceId} ${item.action}: data-help-id via self/ancestor`);
    else if (kind === 'aria-describedby') assert.equal(item.helpHookVia, 'aria-describedby');
    else assert.equal(item.helpHookVia, null);
    return kind;
  });
  const withHelpHook = hookKinds.filter(Boolean).length;
  const missing = ITEMS.filter((item) => !item.helpHookKind);
  assert.equal(withHelpHook, 898);
  assert.equal(missing.length, 37);
  assert.equal(Number(((withHelpHook / ITEMS.length) * 100).toFixed(2)), 96.04);

  const bySurface = new Map();
  for (const item of ITEMS) {
    if (!bySurface.has(item.surfaceId)) {
      bySurface.set(item.surfaceId, { controls: 0, withHelpHook: 0, missingHelpHooks: 0, consequential: 0, disabled: 0 });
    }
    const row = bySurface.get(item.surfaceId);
    row.controls += 1;
    if (item.helpHookKind) row.withHelpHook += 1; else row.missingHelpHooks += 1;
    if (item.consequential) row.consequential += 1;
    if (item.disabled) row.disabled += 1;
  }
  assert.deepEqual(
    [...bySurface.keys()],
    INVENTORY.inventory.surfaces.filter((surface) => surface.controlCount > 0).map((surface) => surface.surfaceId)
  );
  for (const surface of INVENTORY.inventory.surfaces) {
    const row = bySurface.get(surface.surfaceId);
    if (surface.controlCount === 0) {
      assert.equal(row, undefined, `surface ${surface.surfaceId} is enumerated with zero rendered controls`);
      continue;
    }
    assert.ok(row, `surface ${surface.surfaceId} has items`);
    assert.deepEqual(
      [surface.controlCount, surface.withHelpHook, surface.missingHelpHooks, surface.consequential, surface.disabled],
      [row.controls, row.withHelpHook, row.missingHelpHooks, row.consequential, row.disabled],
      `per-surface counts for ${surface.surfaceId}`
    );
  }
  const surfaceIds = [...bySurface.keys()];
  const allMissing = surfaceIds.filter((id) => {
    const row = bySurface.get(id);
    return row.controls > 0 && row.withHelpHook === 0;
  });
  const missingSurfaceIds = surfaceIds.filter((id) => bySurface.get(id).missingHelpHooks > 0);
  const surfacesWithAnyHelpHook = surfaceIds.filter((id) => bySurface.get(id).withHelpHook > 0).length;
  const consequential = ITEMS.filter((item) => item.consequential).length;
  const disabled = ITEMS.filter((item) => item.disabled).length;

  assert.deepEqual(INVENTORY.counts, {
    totalControls: 935,
    withHelpHook: 898,
    missingHelpHooks: 37,
    helpHookCoveragePercent: 96.04,
    helpHookKinds: { dataHelpId: 898, ariaDescribedByToHelp: 0 },
    surfacesWithControls: 73,
    surfacesWithAnyHelpHook: 69,
    surfacesAllMissing: allMissing,
    missingHelpHookSurfaceIds: missingSurfaceIds,
    consequential,
    disabled,
    ok: false,
    status: 'RED',
  });
  assert.equal(surfaceIds.length, 73, '73 surfaces have >=1 rendered control');
  assert.equal(surfacesWithAnyHelpHook, 69);
  assert.equal(surfaceIds.length + 1, INVENTORY.inventory.surfaces.length, '74 enumerated = 73 with controls + one empty surface');
  assert.deepEqual(allMissing, ['settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:canonical-registry']);
  assert.deepEqual(INVENTORY.counts, INVENTORY.inventory.coverage);
  assert.equal(consequential, 154);
  assert.equal(disabled, 18);

  const labelTriggers = ITEMS.filter((item) =>
    QUESTION_MARK_TRIGGER_RE.test(normalize(item.label))
    || QUESTION_MARK_TRIGGER_RE.test(normalize(item.ariaLabel))
    || QUESTION_MARK_TRIGGER_RE.test(normalize(item.title)));
  const actionTriggers = ITEMS.filter((item) => String(item.action || '').startsWith('data-help-trigger='));
  assert.equal(labelTriggers.length, 102);
  assert.equal(actionTriggers.length, 102);
  assert.deepEqual(new Set(labelTriggers), new Set(actionTriggers), 'label-based and action-based ? trigger sets are the same records');
  assert.equal(new Set(actionTriggers.map((item) => item.action)).size, 32);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 102);
  assert.equal(INVENTORY.helpUi.questionMarkHelpTriggers.length, 102);
  assert.equal(actionTriggers.filter((item) => String(item.action).startsWith('data-help-trigger=ui.v7.')).length, 5, 'exactly the 5 new-UI ? triggers were added');

  assert.equal(ITEMS.filter((item) => (item.ariaDescribedBy || []).length > 0).length, 9);
  assert.equal(ITEMS.filter((item) => item.helpHookKind === 'aria-describedby').length, 0);
  assert.deepEqual(
    [INVENTORY.helpUi.dataHelpIdControls, INVENTORY.helpUi.ariaDescribedByControls, INVENTORY.helpUi.ariaDescribedByHelpControls, INVENTORY.helpUi.dataHelpIdElementsInFinalDom],
    [898, 9, 0, 390]
  );
  assert.equal(INVENTORY.checks.visibleControlCount, 935);
  assert.equal(INVENTORY.checks.renderedDisabledControlCount, 18);
  assert.equal(INVENTORY.checks.renderedConsequentialControlCount, 154);
  assert.equal(INVENTORY.checks.questionMarkHelpTriggerCount, 102);
  assert.equal(INVENTORY.checks.dataHelpIdElementsInFinalDom, 390);
  assert.equal(INVENTORY.checks.helpCenterNavigationCandidateCount, 3);
  assert.equal(INVENTORY.helpUi.helpCenterNavigation, true);
  assert.equal(INVENTORY.helpUi.noHelpCenterNavigationCurrently, false);
  assert.equal(INVENTORY.helpUi.noQuestionMarkHelpTriggerCurrently, false);
  assert.equal(INVENTORY.checks.pageErrorCount, 0);
  assert.deepEqual(INVENTORY.diagnostics.pageErrors, []);
  assert.equal(INVENTORY.diagnostics.unexpectedHttpErrors.length, 0);
  assert.equal(INVENTORY.checks.expectedOfflineUpdate503Count, 2);
  assert.deepEqual(INVENTORY.checks.settingsHiddenTargets, ['install']);
  assert.deepEqual(INVENTORY.checks.settingsLeftoverRenderedControls, []);
  assert.equal(INVENTORY.checks.settingsSurfaceCount, 26);
  assert.equal(INVENTORY.checks.seededGoalStateAfterDialogInventory, 'active');
  assert.equal(INVENTORY.checks.seededPromptStatusAfterDialogInventory, 'queued');
  assert.deepEqual(INVENTORY.sourceScan, {
    files: [
      'apps/local-runtime/src/v3-client.js',
      'apps/local-runtime/src/v3-shell.js',
      'apps/local-runtime/src/pluginDiscover.js',
      'apps/local-runtime/src/updateCenter.js',
      'apps/local-runtime/src/sidebarModel.js',
    ],
    dataHelpIdOccurrences: 12,
    helpCenterNameOccurrences: 42,
  });
  assert.deepEqual(INVENTORY.negativeControl.baseline, { total: 935, withHelpHook: 898, missingHelpHooks: 37, status: 'RED' });
  assert.deepEqual(INVENTORY.negativeControl.oneSyntheticHook, { total: 935, withHelpHook: 899, missingHelpHooks: 36, status: 'RED' });
  assert.deepEqual(INVENTORY.negativeControl.allSyntheticHooks, { total: 935, withHelpHook: 935, missingHelpHooks: 0, status: 'GREEN' });
  assert.equal(INVENTORY.negativeControl.baselineRedToGreenOnAuthorityChange, true);
  assert.ok(INVENTORY.limits.some((line) => /SW-527 refresh/.test(line)), 'the SW-527 refresh limit is recorded');
});

// ---------------------------------------------------------------------------
// 2. Missing 37 by surface = the prior w487 set (the select is no longer missing)
// ---------------------------------------------------------------------------

test('SW-527 missing — the 37-by-surface table reproduces the prior w487 set; the Project Health select is now hooked', () => {
  const missing = ITEMS.filter((item) => !item.helpHookKind);
  const missingBySurface = {};
  for (const item of missing) missingBySurface[item.surfaceId] = (missingBySurface[item.surfaceId] || 0) + 1;
  assert.deepEqual(missingBySurface, MISSING_BY_SURFACE_EXPECTED);
  assert.equal(Object.values(missingBySurface).reduce((sum, n) => sum + n, 0), 37);
  assert.equal(missingBySurface['settings:v7-controls'], undefined, 'settings:v7-controls now has 0 missing hooks');

  const familyTotals = {};
  for (const surface of INVENTORY.inventory.surfaces) {
    const row = familyTotals[surface.kind] || (familyTotals[surface.kind] = {
      surfaces: 0, controls: 0, withHelpHook: 0, missingHelpHooks: 0, consequential: 0, disabled: 0,
    });
    row.surfaces += 1;
    row.controls += surface.controlCount;
    row.withHelpHook += surface.withHelpHook;
    row.missingHelpHooks += surface.missingHelpHooks;
    row.consequential += surface.consequential;
    row.disabled += surface.disabled;
  }
  assert.deepEqual(familyTotals, {
    shell: { surfaces: 4, controls: 59, withHelpHook: 54, missingHelpHooks: 5, consequential: 7, disabled: 0 },
    view: { surfaces: 25, controls: 412, withHelpHook: 412, missingHelpHooks: 0, consequential: 49, disabled: 2 },
    settings: { surfaces: 28, controls: 352, withHelpHook: 321, missingHelpHooks: 31, consequential: 60, disabled: 14 },
    dialog: { surfaces: 16, controls: 99, withHelpHook: 98, missingHelpHooks: 1, consequential: 38, disabled: 2 },
    inline: { surfaces: 1, controls: 13, withHelpHook: 13, missingHelpHooks: 0, consequential: 0, disabled: 0 },
  });
  assert.deepEqual(
    [familyTotals.shell.controls + familyTotals.view.controls + familyTotals.settings.controls + familyTotals.dialog.controls + familyTotals.inline.controls,
      familyTotals.shell.withHelpHook + familyTotals.view.withHelpHook + familyTotals.settings.withHelpHook + familyTotals.dialog.withHelpHook + familyTotals.inline.withHelpHook,
      familyTotals.shell.missingHelpHooks + familyTotals.view.missingHelpHooks + familyTotals.settings.missingHelpHooks + familyTotals.dialog.missingHelpHooks + familyTotals.inline.missingHelpHooks],
    [935, 898, 37]
  );

  // The archived w487 prior snapshot (928/891/37, 97 ?) already had exactly
  // these 37 missing action classes. SW-527 removed nothing from that set.
  const prior = AUDIT.inventory.priorLiveRerunAt487Base;
  assert.deepEqual([prior.totalControls, prior.withHelpHook, prior.missingHelpHooks, prior.helpHookCoveragePercent, prior.questionMarkTriggerCount], [928, 891, 37, 96.01, 97]);
  assert.deepEqual(prior.missingBySurface, MISSING_BY_SURFACE_EXPECTED, 'the prior w487 missing-by-surface map is the same 37 as today');
  assert.deepEqual(missing.map((item) => item.action).sort(), EXPECTED_MISSING_ACTIONS);
  assert.equal(missing.some((item) => item.action === 'data-v7ph-project'), false, 'the former 38th missing hook (Project Health select) is now hooked');
  assert.equal(missing.filter((item) => item.disabled).length, 0, 'no disabled control remains unhooked');
  const consequentialMissing = missing.filter((item) => item.consequential);
  assert.equal(consequentialMissing.length, 9);
  assert.equal(INVENTORY.counts.missingHelpHookSurfaceIds.includes('settings:v7-controls'), false);
  assert.equal(ITEMS.filter((item) => item.surfaceId === 'settings:build' && !item.helpHookKind).length, 0, 'settings:build has no missing hook');
  // New-UI surface counts after the +5 triggers: v7-controls 21 -> 25, build 2 -> 3.
  const v7 = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:v7-controls');
  const build = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:build');
  assert.deepEqual([v7.controlCount, v7.withHelpHook, v7.missingHelpHooks], [25, 25, 0]);
  assert.deepEqual([build.controlCount, build.withHelpHook, build.missingHelpHooks], [3, 3, 0]);
  // Delta from the w487 prior: +7 controls/hooked (5 triggers + select + the
  // documented ±1 fixture row), missing unchanged (37), ? 97 -> 102.
  assert.equal(INVENTORY.counts.totalControls - prior.totalControls, 7);
  assert.equal(INVENTORY.counts.withHelpHook - prior.withHelpHook, 7);
  assert.equal(INVENTORY.counts.missingHelpHooks - prior.missingHelpHooks, 0);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount - prior.questionMarkTriggerCount, 5);
});

// ---------------------------------------------------------------------------
// 3. New-UI controls: dedicated helpIds + ? triggers + real anchors
// ---------------------------------------------------------------------------

test('SW-527 new UI — all five controls are self-hooked to dedicated ui.v7.* helpIds with sibling ? triggers anchored to the v1.4.1 articles; no duplicate element ids', () => {
  for (const [action, helpId, slug, anchor] of NEW_UI_HELP_IDS) {
    const row = ITEMS.find((item) => item.action === action);
    assert.ok(row, `inventory has the ${action} control`);
    assert.equal(row.helpId, helpId);
    assert.equal(row.helpHookKind, 'data-help-id');
    assert.equal(row.helpHookVia, 'self');
    assert.equal(row.dataAttributes['data-help-id'], helpId);
    const trigger = ITEMS.find((item) => item.action === `data-help-trigger=${helpId}`);
    assert.ok(trigger, `inventory has the ${helpId} ? trigger`);
    assert.equal(trigger.helpId, helpId);
    assert.equal(trigger.role, 'button');
    assert.equal(trigger.tag, 'button');
    assert.equal(trigger.label, `Help: ${HELP_EXTRA_ENTRIES[helpId].en.title}`);
    const entry = HELP_EXTRA_ENTRIES[helpId];
    assert.ok(entry, `${helpId} contextual entry exists`);
    assert.equal(entry.slug, slug);
    assert.equal(entry.anchor, anchor);
    for (const loc of ['en', 'ar']) {
      assert.ok(entry[loc] && entry[loc].title && entry[loc].answer, `${helpId} ${loc} title+answer`);
    }
    assert.notEqual(entry.en.title, entry.ar.title, `${helpId} is localized`);
    for (const loc of ['en', 'ar']) {
      const article = getHelpArticle(HELP_INDEX, slug, loc);
      assert.ok(article, `${slug} exists in ${loc}`);
      const sectionIds = (article.body || []).map((part) => part && part.id);
      assert.ok(sectionIds.includes(anchor), `${slug}#${anchor} is a real ${loc} section`);
    }
  }
  // Trigger buttons keep their accessible labels; aria-describedby still points
  // at the read-only notes (data-help-id + ? button is the hook, not aria).
  for (const [action] of NEW_UI_HELP_IDS) {
    const row = ITEMS.find((item) => item.action === action);
    assert.ok(row.label.length > 0, `${action} keeps its label`);
  }
  const described = ITEMS.filter((item) => item.surfaceId === 'settings:v7-controls' && (item.ariaDescribedBy || []).includes('v3-v7-project-health-note'));
  assert.ok(described.length >= 2, 'Project Health button + select still reference the read-only note');
  assert.equal(INVENTORY.helpUi.ariaDescribedByHelpControls, 0, 'no aria-describedby-to-help relationship was added');
  // No duplicate non-empty element ids among every rendered control row.
  const ids = ITEMS.map((item) => item.elementId).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate element ids in the rendered inventory');
  // Static trigger shape: every new-UI spec has trigger:true and its own helpId.
  const newSpecs = HOOK_SPECS_EXPANDED.filter((spec) => spec.helpId && spec.helpId.startsWith('ui.v7.'));
  assert.equal(newSpecs.length, 5);
  for (const spec of newSpecs) {
    assert.equal(spec.trigger, true);
    assert.equal(Object.keys(spec).length, 3, 'selector + helpId + trigger only');
  }
});

// ---------------------------------------------------------------------------
// 4. Static hook table at the SW-527 snapshot
// ---------------------------------------------------------------------------

test('SW-527 static hook table — 18 original / 264 expanded specs, 264 unique selectors, 63 triggers, 122 helpIds; all anchored', () => {
  assert.equal(HOOK_SPECS.length, 18, 'original hook specs unchanged');
  assert.equal(ORIGINAL_HELP_IDS.length, 15, 'original distinct helpIds unchanged');
  assert.equal(HOOK_SPECS_EXPANDED.length, 264, '261 + 5 dedicated new-UI specs - 2 removed combined selector targets = 264');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 264, 'every expanded selector is unique');
  assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 63, 'expanded trigger specs (58 + 5)');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId)).size, 122, 'distinct expanded helpIds (117 + 5)');
  const ids = [...new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId))];
  for (const id of ids) {
    assert.ok(KNOWN_HELP_IDS.has(id), `expanded hook helpId ${id} has an embedded contextual entry`);
    const entry = HELP_EXTRA_ENTRIES[id] || HELP_CONTEXTUAL[id];
    assert.ok(entry && entry.slug && entry.anchor, `${id} resolves to a slug + anchor`);
    if (id.startsWith('ui.v7.')) assert.ok(HELP_EXTRA_ENTRIES[id], `${id} is an entry in HELP_EXTRA_ENTRIES`);
    for (const loc of ['en', 'ar']) {
      const article = getHelpArticle(HELP_INDEX, entry.slug, loc);
      assert.ok(article, `${id}: ${entry.slug} exists in ${loc}`);
      assert.ok((article.body || []).some((part) => part && part.id === entry.anchor), `${id}: ${entry.slug}#${entry.anchor} is a real ${loc} section`);
    }
  }
  // The generic readiness/refresh/q-refresh spec still maps to diagnostics.check.
  const generic = HOOK_SPECS_EXPANDED.find((spec) => spec.helpId === 'diagnostics.check' && /data-v7-readiness-refresh/.test(spec.selector));
  assert.ok(generic && !generic.trigger && /data-v7-refresh/.test(generic.selector) && /data-v7q-refresh/.test(generic.selector), 'the three pre-existing v7 refresh controls keep the generic spec');
  assert.equal(/data-v7release|data-v7cq|data-v7ph/.test(generic.selector), false, 'the generic spec no longer covers a new-UI control');
  // The metadata in the refreshed evidence matches the live selector table.
  const staticPins = VALIDATION.staticHookTable;
  assert.equal(staticPins.originalHookSpecs, 18);
  assert.equal(staticPins.originalDistinctHelpIds, 15);
  assert.equal(staticPins.expandedHookSpecs, 264);
  assert.equal(staticPins.uniqueExpandedSelectors, 264);
  assert.equal(staticPins.expandedTriggerSpecs, 63);
  assert.equal(staticPins.expandedDistinctHelpIds, 122);
  assert.equal(VALIDATION.pinRefreshW527.hookTable.after.expandedHookSpecs, 264);
  assert.equal(VALIDATION.pinRefreshW527.hookTable.after.expandedTriggerSpecs, 63);
  assert.equal(VALIDATION.pinRefreshW527.hookTable.after.expandedDistinctHelpIds, 122);
});

// ---------------------------------------------------------------------------
// 5. Help review / coverage / benchmark honesty (unchanged, RED)
// ---------------------------------------------------------------------------

test('SW-527 help review — reviewed:false, 18 critical articles pending / 0 independent, coverage RED and benchmark unreviewed', () => {
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP_SOURCE.version, '1.4.2');
  assert.equal(HELP_SOURCE.updatedAt, '2026-12-23');
  assert.equal(HELP_SOURCE.reviewQueue.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.articles, 28);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.criticalArticles, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingArticles.length, 28);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.every((id) => HELP_SOURCE.reviewQueue.pendingArticles.includes(id)), true);
  const critical = HELP_SOURCE.articles.filter((article) => article.criticalSafety === true);
  assert.equal(HELP_SOURCE.articles.length, 28);
  assert.equal(critical.length, 18, '18 criticalSafety articles');
  assert.equal(critical.filter((article) => article.verifiedAt).length, 0, '0 critical articles have verifiedAt');
  assert.equal(HELP_SOURCE.articles.filter((article) => article.verifiedAt).length, 0, 'no article has verifiedAt at this base');
  assert.equal(critical.filter((article) => article.review && article.review.status === 'reviewed' && article.review.independent === true).length, 0, '0 independent critical reviews');
  assert.equal(HELP_SOURCE.benchmark.reviewed, false, 'benchmark stays unreviewed');
  assert.equal(HELP_SOURCE.benchmark.reviewedBy, null);
  assert.equal(HELP_SOURCE.benchmark.reviewedAt, null);

  const coverage = checkHelpCoverage(HELP_SOURCE);
  assert.equal(coverage.ok, false, 'help coverage gate is RED');
  assert.equal(coverage.summary.failures, 18);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.deepEqual(coverage.summary.articles, { total: 28, critical: 18, fullyLocalized: 28 });
  assert.equal(coverage.summary.screens.total, 27);
  assert.equal(coverage.summary.screens.mapped, 27);
  assert.equal(coverage.summary.actions.total, 80);
  assert.equal(coverage.summary.actions.mapped, 80);
  assert.match(HELP_SOURCE.inventory.scope, /not the exhaustive shipped surface list/i);
  assert.equal(/provenance|context quality|project health/i.test(JSON.stringify(HELP_SOURCE.inventory)), false, 'help source inventory has no new-UI screen/action');

  const quality = auditHelpQuality(HELP_SOURCE, { now: '2026-12-23T00:00:00Z' });
  assert.equal(quality.ok, false);
  assert.equal(quality.summary.articles.total, 28);
  assert.equal(quality.summary.articles.critical, 18);
  assert.equal(quality.summary.articles.criticalWithIndependentReview, 0, '0/18 independent review');
  assert.equal(quality.summary.findings, 37);
  assert.equal(quality.summary.criticalFindings, 36);
  assert.equal(quality.summary.byCode['missing-critical-verification'], 18);
  assert.equal(quality.summary.byCode['critical-review-missing'], 18);
  assert.equal(quality.summary.byCode['benchmark-unreviewed'], 1);
  assert.equal(quality.benchmark.reviewed, false);
  assert.equal(quality.benchmark.total, 262);
  assert.equal(quality.summary.benchmark.criticalTop1Hit, 30);
  assert.equal(quality.summary.benchmark.criticalTotal, 30);

  const r = VALIDATION.helpReview;
  assert.equal(r.reviewed, false);
  assert.equal(r.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(r.version, '1.4.2');
  assert.equal(r.articles, 28);
  assert.equal(r.criticalSafetyArticles, 18);
  assert.equal(r.criticalVerified, 0);
  assert.equal(r.criticalWithIndependentReview, 0);
  assert.equal(r.coverageOk, false);
  assert.equal(r.coverageFailures, 18);
  assert.equal(r.benchmarkReviewed, false);
  assert.equal(r.releaseReady, false);
  assert.equal(r.selfReviewedByThisValidation, false);
  assert.equal(r.verifiedAtSetByThisValidation, 0);
  assert.equal(VALIDATION.verdict.releaseGoClaimed, false);
  assert.equal(VALIDATION.verdict.selfReviewed, false);
  assert.equal(VALIDATION.verdict.helpReviewed, false);
});

// ---------------------------------------------------------------------------
// 6. Reachability + archived w487 snapshot kept historical
// ---------------------------------------------------------------------------

test('SW-527 reachability — dedicated EN+AR content is reachable from five dedicated contextual entries; the w487 audit snapshot stays historical (F1/F2 OPEN at its base)', () => {
  const helpText = JSON.stringify(HELP_SOURCE).toLowerCase();
  for (const term of ['release provenance', 'context quality', 'project health']) {
    assert.equal(helpText.includes(term), true, `help source mentions "${term}"`);
  }
  const provenanceHits = searchHelp(HELP_INDEX, 'provenance', { locale: 'en' });
  assert.ok(provenanceHits.total > 0);
  assert.equal(provenanceHits.results[0].articleId, 'release-provenance');
  assert.equal(searchHelp(HELP_INDEX, 'context quality', { locale: 'en' }).results[0].articleId, 'context-quality');
  assert.equal(searchHelp(HELP_INDEX, 'project health', { locale: 'en' }).results[0].articleId, 'project-health');
  for (const term of ['review interval', 'v7cq', 'v7release', 'v7ph']) {
    assert.equal(helpText.includes(term), false, `help source still does not mention "${term}"`);
  }
  const n = VALIDATION.newUiHelpContent;
  assert.equal(n.helpSourceMentionsNewUi, true);
  assert.deepEqual(n.dedicatedArticleIds, ['release-provenance', 'context-quality', 'project-health']);
  assert.equal(n.dedicatedEntriesForReleaseProvenanceOrContextQualityOrProjectHealth, 3);
  assert.equal(n.articleSectionsDocumentingNewUi, 36);
  assert.deepEqual(n.articleSectionsDocumentingNewUiPerLocale, { en: 18, ar: 18 });
  assert.equal(n.newUiControlsWithQuestionMarkTrigger, 5);
  assert.equal(n.newUiControlsWithDedicatedHelpId, 5);
  assert.equal(n.newUiHooksOnlyGenericDiagnosticsCheck, false);
  assert.equal(n.newUiControlsWithAriaDescribedByHelp, 0);
  assert.deepEqual(n.newUiHelpIds, NEW_UI_HELP_IDS.map(([, helpId]) => helpId));
  assert.equal(n.sw487F2, 'ADDRESSED_BY_SW-527 — dedicated ? triggers + dedicated helpIds for the five new-UI controls; independent re-audit still welcome');

  // Archived audit evidence is the w487/SW-494 snapshot and was NOT edited.
  assert.equal(AUDIT.pinnedInputs.v3ClientSha256, '394c596939a1ae00c516dddc2cf356363eed21fb5d7d6dc6a325119c45787244');
  assert.equal(AUDIT.pinnedInputs.helpSourceSha256, '18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753');
  assert.equal(AUDIT.pinnedInputs.committedInventorySha256, '28d8e033443a0dc255cd0c6eb78bbd954b78127dfd37800d303b9138feaa1452');
  assert.equal(AUDIT.inventory.currentLiveRerun.totalControls, 931);
  assert.equal(AUDIT.inventory.currentLiveRerun.missingHelpHooks, 38);
  assert.equal(AUDIT.newUiAnchorMap.staticRegistryCounts.expandedHookSpecs, 261);
  assert.equal(AUDIT.findings.find((entry) => entry.id === 'SW-487-F1').status, 'OPEN');
  assert.equal(AUDIT.findings.find((entry) => entry.id === 'SW-487-F2').status, 'OPEN');
  assert.equal(AUDIT.articleCoverageGap.contextualQuestionMarkTriggersForNewUi, 0);
  assert.equal(AUDIT.a11y.contextualTriggerInjectedForNewControls, false);
  assert.equal(AUDIT.helpContentReviewStatus.reviewed, false);
  assert.equal(AUDIT.helpContentReviewStatus.criticalSafetyArticles, 18);
  assert.equal(AUDIT.helpContentReviewStatus.verifiedAtSetByThisAudit, 0);
  // The validation evidence's own w500/w507/w522 blocks stay historical.
  assert.equal(VALIDATION.pinRefresh.v3Client.afterSha256, '6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf');
  assert.equal(VALIDATION.pinRefreshFinal.v3Client.afterSha256, 'fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74');
  assert.equal(VALIDATION.pinRefreshFinal.inputs.find((input) => input.path === 'apps/local-runtime/src/v3-client.js').sha256, 'fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74');
  // SW-527's own block describes the change; source/help content edits are scoped.
  const w527 = VALIDATION.pinRefreshW527;
  assert.equal(w527.by, 'w527-help-triggers');
  assert.equal(w527.task, 'SW-527 / H08');
  assert.equal(w527.branch, 'swarm/v7-help-new-ui-triggers-and-select-hook');
  assert.equal(w527.worktree, '.worktrees/worker-527-help-triggers');
  assert.equal(w527.baseCommit, '1f0153e860a9c1ea938fa669a5ec96cd25606da7');
  assert.equal(w527.noHelpContentEdit, true);
  assert.equal(w527.countsChanged, true);
  assert.equal(w527.hookTableChanged, true);
  assert.equal(w527.helpReviewStateUnchanged, true);
  assert.equal(w527.archivedW487Unchanged, true);
  assert.equal(w527.v3Client.afterSha256, 'fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70');
  assert.equal(w527.h08Inventory.afterSha256, INVENTORY_HASH);
  // SW-534 refresh: w532 changed v3-client.js only; the w527 block stays
  // historical and the new block matches the current actual bytes.
  const w534 = VALIDATION.pinRefreshW534;
  assert.equal(w534.by, 'w534-help-pins');
  assert.equal(w534.task, 'SW-534 / H08 / R05');
  assert.equal(w534.branch, 'swarm/v7-help-h08-pins-after-w532');
  assert.equal(w534.worktree, '.worktrees/worker-534-help-pins');
  assert.equal(w534.baseCommit, 'd06b9077ef08bbeef9267a760be5b67c178388f5');
  assert.deepEqual(w534.changedPins, ['v3ClientSha256']);
  assert.equal(w534.v3Client.beforeSha256, 'fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70');
  assert.equal(w534.v3Client.afterSha256, '6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536');
  assert.equal(w534.v3Client.bytes, 2522725);
  assert.equal(w534.noHelpContentEdit, true);
  assert.equal(w534.noSourceOrHelpContentEdit, true);
  assert.equal(w534.countsUnchanged, true);
  assert.equal(w534.hookTableUnchanged, true);
  assert.equal(w534.helpReviewStateUnchanged, true);
  assert.equal(w534.archivedW487Unchanged, true);
  // SW-551 refresh: w548 changed v3-client.js only; the w534 block stays
  // historical and the new block matches the current actual bytes.
  const w551 = VALIDATION.pinRefreshW551;
  assert.equal(w551.by, 'w551-help-pins');
  assert.equal(w551.task, 'SW-551 / H08 / R05');
  assert.equal(w551.branch, 'swarm/v7-help-pins-after-w548');
  assert.equal(w551.worktree, '.worktrees/worker-551-help-pins');
  assert.equal(w551.baseCommit, 'b38e336c6051cb3461f75649ebd5b32d55abbbcb');
  assert.deepEqual(w551.changedPins, ['v3ClientSha256']);
  assert.equal(w551.v3Client.beforeSha256, '6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536');
  assert.equal(w551.v3Client.afterSha256, sha256(readFileSync(CLIENT_PATH)));
  assert.equal(w551.v3Client.bytes, 2526888);
  assert.equal(w551.noHelpContentEdit, true);
  assert.equal(w551.noSourceOrHelpContentEdit, true);
  assert.equal(w551.countsUnchanged, true);
  assert.equal(w551.hookTableUnchanged, true);
  assert.equal(w551.helpReviewStateUnchanged, true);
  assert.equal(w551.archivedW487Unchanged, true);
});

// ---------------------------------------------------------------------------
// 7. Pins across the help tests are current (no stale literals)
// ---------------------------------------------------------------------------

test('SW-527 stale pins — help tests pin 935/898/37 or accept 934–935 / 897–898; only labelled w487 history keeps 928/891/37', () => {
  const readTest = (name) => readFileSync(join(TEST_DIR, name), 'utf8');
  const remaining = readTest('v10-help-hooks-remaining.test.js');
  for (const needle of [
    "assert.equal(after.worker, 'w527-help-triggers')",
    "assert.equal(after.task, 'SW-527 / H08 (refresh after v3-client new-UI help triggers + Project Health select hook)')",
    "assert.equal(after.baseCommit, '1f0153e8')",
    'assert.ok(c.totalControls >= 934 && c.totalControls <= 935',
    'assert.ok(c.withHelpHook >= 897 && c.withHelpHook <= 898',
    "assert.equal(c.missingHelpHooks, 37",
    'after.helpUi.questionMarkTriggerCount === 101 || after.helpUi.questionMarkTriggerCount === 102',
    'ui.v7.releaseProvenance.open',
  ]) assert.ok(remaining.includes(needle), `remaining-hooks test pins: ${needle}`);

  const expansion = readTest('v10-help-hooks-expansion.test.js');
  assert.ok(expansion.includes("assert.equal(after.worker, 'w527-help-triggers')"));
  assert.ok(expansion.includes("assert.equal(after.task, 'SW-527 / H08 (refresh after v3-client new-UI help triggers + Project Health select hook)')"));

  const h05 = readTest('v10-h05-accessibility-audit.test.js');
  assert.ok(h05.includes('w303 !== null && w303.totalControls === 935 && w303.withHelpHook === 898 && w303.missingHelpHooks === 37 && w303.helpHookCoveragePercent === 96.04'));
  assert.ok(h05.includes('(SW-527: 898 / 935 controls, 96.04%'));

  const anchor = readTest('v10-help-new-ui-anchors-audit.test.js');
  for (const needle of [
    "assert.equal(HOOK_SPECS_EXPANDED.length, 264",
    "assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 264",
    "assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 63",
    "assert.deepEqual([c.totalControls, c.withHelpHook, c.missingHelpHooks], [935, 898, 37])",
    "assert.equal(c.helpHookCoveragePercent, 96.04)",
    "assert.equal(COMMITTED_INVENTORY.helpUi.questionMarkTriggerCount, 102)",
  ]) assert.ok(anchor.includes(needle), `new-ui-anchors test pins: ${needle}`);

  const inventoryTest = readTest('v10-h08-help-ui-inventory.test.js');
  for (const needle of [
    "worker: 'w527-help-triggers'",
    "task: 'SW-527 / H08 (refresh after v3-client new-UI help triggers + Project Health select hook)'",
    "baseCommit: '1f0153e8'",
    "worktree: '.worktrees/worker-527-help-triggers'",
  ]) assert.ok(inventoryTest.includes(needle), `inventory harness metadata pin: ${needle}`);

  // New dedicated test + handoff exist and carry the new pins.
  assert.ok(existsSync(NEW_TEST_PATH), 'v10-help-new-ui-triggers.test.js exists');
  assert.ok(existsSync(NEW_DOC_PATH), 'SW-527 handoff exists');
  const newTest = readTest('v10-help-new-ui-triggers.test.js');
  for (const needle of ["935", "898", "37", "102", "264", "63", "122", 'ui.v7.releaseProvenance.open', 'ui.v7.projectHealth.project']) {
    assert.ok(newTest.includes(needle), `new test carries ${needle}`);
  }
  const doc = readFileSync(NEW_DOC_PATH, 'utf8');
  for (const needle of ['935', '898', '37', '96.04', '102', '264', '63', '122', 'reviewed:false', '18 critical', '0/18 independent', 'benchmark unreviewed', 'coverage RED']) {
    assert.ok(doc.includes(needle), `SW-527 handoff states ${needle}`);
  }
});

// ---------------------------------------------------------------------------
// 8. Validation evidence + hashes, history retained
// ---------------------------------------------------------------------------

test('SW-527 validation evidence — hashes recomputed, counts reproduced, static pins, history retained and limits consistent', () => {
  assert.equal(VALIDATION.schema, 'shall.evidence.v1');
  assert.equal(VALIDATION.id, 'v7-help-h08-inventory-validation-2026-12-23');
  assert.equal(VALIDATION.kind, 'v7-help-h08-inventory-validation');
  assert.equal(VALIDATION.ok, true);
  assert.equal(VALIDATION.worker, 'w500-h08-inventory-audit', 'origin worker is preserved');
  assert.deepEqual(VALIDATION.recomputedCounts, INVENTORY.counts);
  assert.deepEqual(VALIDATION.missing.bySurface, MISSING_BY_SURFACE_EXPECTED);
  assert.equal(VALIDATION.missing.total, 37);
  assert.equal(VALIDATION.missing.prior37UnchangedFromW487, true);
  assert.equal(VALIDATION.missing.projectHealthSelectNowHooked, true);
  assert.equal(VALIDATION.missing.missingConsequential, 9);
  assert.equal(VALIDATION.missing.missingDisabled, 0);
  assert.equal(VALIDATION.missing.settingsV7ControlsMissing, 0);
  assert.equal(VALIDATION.missing.settingsBuildMissing, 0);
  assert.deepEqual(VALIDATION.missing.actionList, EXPECTED_MISSING_ACTIONS);

  const pinnedInputsByPath = [
    ['apps/local-runtime/src/v3-client.js', 'v3ClientSha256'],
    ['docs/help/shall-help.v1.json', 'helpSourceSha256'],
    ['reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json', 'h08InventorySha256'],
    ['reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json', 'w487AuditEvidenceSha256'],
    ['docs/implementation/workstreams/v7-help-h08-inventory-refresh.md', 'h08RefreshDocSha256'],
    ['docs/implementation/workstreams/v10-h08-help-ui-inventory.md', 'h08InventoryDocSha256'],
    ['docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md', 'w487AuditDocSha256'],
  ];
  for (const [rel, key] of pinnedInputsByPath) {
    const actual = sha256(readFileSync(join(REPO_ROOT, rel)));
    assert.equal(VALIDATION.pinnedInputs[key], actual, `${key} equals the current actual sha256 of ${rel}`);
  }
  assert.equal(VALIDATION.pinnedInputs.v3ClientSha256, '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3');
  assert.equal(VALIDATION.pinnedInputs.h08InventorySha256, '47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78');
  assert.equal(VALIDATION.pinnedInputs.helpSourceSha256, 'b47bf338495327b2511d7ce53aea2fd1395b65d01373feff92e03ab75fa5e1f4');
  assert.equal(VALIDATION.pinnedInputs.helpSourceVersion, '1.4.2');
  assert.equal(VALIDATION.pinnedInputs.helpSourceReviewed, false);
  assert.equal(VALIDATION.pinnedInputs.helpSourceSourceStatus, 'baseline-authored-unreviewed');

  const w527 = VALIDATION.pinRefreshW527;
  assert.deepEqual(w527.changedPins, ['v3ClientSha256', 'h08InventorySha256']);
  assert.equal(w527.v3Client.beforeSha256, 'fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74');
  assert.equal(w527.v3Client.afterSha256, 'fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70');
  assert.equal(w527.v3Client.bytes, 2518540);
  assert.match(w527.v3Client.summary, /ui\.v7|helpId|trigger/i);
  assert.equal(w527.h08Inventory.beforeSha256, '28d8e033443a0dc255cd0c6eb78bbd954b78127dfd37800d303b9138feaa1452');
  assert.equal(w527.h08Inventory.afterSha256, VALIDATION.pinnedInputs.h08InventorySha256);
  assert.deepEqual(w527.h08Inventory.countsBefore, { totalControls: 931, withHelpHook: 893, missingHelpHooks: 38, questionMarkTriggerCount: 98 });
  assert.deepEqual(w527.h08Inventory.countsAfter, { totalControls: 935, withHelpHook: 898, missingHelpHooks: 37, questionMarkTriggerCount: 102 });
  assert.deepEqual(w527.v3Client.newHelpIds, NEW_UI_HELP_IDS.map(([, helpId]) => helpId));
  assert.equal(w527.v3Client.newTriggerSpecs, 5);
  assert.equal(w527.v3Client.helpExtraEntriesAdded, 5);

  // SW-534 refreshed only the v3-client pin after w532; w527 stays historical.
  const w534 = VALIDATION.pinRefreshW534;
  assert.equal(w534.baseCommit, 'd06b9077ef08bbeef9267a760be5b67c178388f5');
  assert.deepEqual(w534.changedPins, ['v3ClientSha256']);
  assert.equal(w534.v3Client.beforeSha256, 'fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70');
  assert.equal(w534.v3Client.afterSha256, '6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536');
  assert.equal(w534.v3Client.bytes, 2522725);
  assert.equal(w534.v3Client.beforeBytes, 2518540);
  assert.equal(w534.v3Client.commit, '45bd57b015865ea3a9db9f2a1efca4a802f34f82');
  assert.match(w534.v3Client.summary, /freshness|v7Ph|Project Health/i);
  assert.deepEqual(w534.unchangedInputs, [
    'helpSourceSha256',
    'h08InventorySha256',
    'w487AuditEvidenceSha256',
    'h08RefreshDocSha256',
    'h08InventoryDocSha256',
    'w487AuditDocSha256',
  ]);
  assert.equal(w534.hookTable.expandedHookSpecs, 264);
  assert.equal(w534.hookTable.expandedUniqueSelectors, 264);
  assert.equal(w534.hookTable.expandedTriggerSpecs, 63);
  assert.equal(w534.hookTable.expandedDistinctHelpIds, 122);
  assert.equal(w534.hookTable.originalHookSpecs, 18);
  assert.equal(w534.hookTable.originalDistinctHelpIds, 15);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW534, 'w534-help-pins');
  assert.equal(VALIDATION.tests.validationReRunAfterW534.pass, 9);
  assert.equal(VALIDATION.tests.validationReRunAfterW534.fail, 0);
  assert.equal(VALIDATION.tests.validationReRunAfterW534.skipped, 1);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW534.tests, 113);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW534.pass, 102);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW534.fail, 0);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW534.skipped, 11);

  // SW-538 refreshed only the help source pin after the SW-525-F1 wording fix (v1.4.1); w534 stays historical.
  const w538 = VALIDATION.pinRefreshW538;
  assert.equal(w538.baseCommit, '5ff0e8eef2f505a790afccfcfed7eb75502b310d');
  assert.deepEqual(w538.changedPins, ['helpSourceSha256', 'helpSourceVersion']);
  assert.equal(w538.helpSource.beforeSha256, 'b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a');
  assert.equal(w538.helpSource.afterSha256, 'fbe11368d12ed703bb32badf544cd072ea2d0e05bb38dd8a4d9825ee3a4802ad');
  assert.equal(w538.helpSource.beforeVersion, '1.4.0');
  assert.equal(w538.helpSource.version, '1.4.1');
  assert.equal(w538.helpSource.beforeBytes, 454661);
  assert.equal(w538.helpSource.bytes, 455747);
  assert.deepEqual(w538.unchangedInputs, ['v3ClientSha256', 'h08InventorySha256', 'w487AuditEvidenceSha256', 'h08RefreshDocSha256', 'h08InventoryDocSha256', 'w487AuditDocSha256']);
  assert.equal(w538.countsUnchanged, true);
  assert.equal(w538.hookTableUnchanged, true);
  assert.deepEqual(w538.unchangedCounts, { totalControls: 935, withHelpHook: 898, missingHelpHooks: 37, helpHookCoveragePercent: 96.04, questionMarkTriggerCount: 102 });
  assert.equal(w538.reviewUnchanged.reviewed, false);
  assert.equal(w538.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w538.finding.status, 'FIXED_BY_W538');
  assert.equal(VALIDATION.verdict.pinsRefreshedByW538, 'w538-help-wording');
  assert.equal(VALIDATION.verdict.sw525F1Status, 'FIXED_BY_W538');
  assert.equal(VALIDATION.tests.validationReRunAfterW538.pass, 9);
  assert.equal(VALIDATION.tests.validationReRunAfterW538.fail, 0);
  assert.equal(VALIDATION.tests.validationReRunAfterW538.skipped, 1);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW538.tests, 113);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW538.pass, 102);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW538.fail, 0);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW538.skipped, 11);

  // SW-551 refreshed only the v3-client pin after w548; w538 and all earlier
  // pin blocks stay historical.
  const w551 = VALIDATION.pinRefreshW551;
  assert.equal(w551.baseCommit, 'b38e336c6051cb3461f75649ebd5b32d55abbbcb');
  assert.deepEqual(w551.changedPins, ['v3ClientSha256']);
  assert.equal(w551.v3Client.beforeSha256, '6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536');
  assert.equal(w551.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256);
  assert.equal(w551.v3Client.bytes, 2526888);
  assert.equal(w551.v3Client.beforeBytes, 2522725);
  assert.equal(w551.v3Client.commit, '3181aa43d3f70b5185fe07a982a5e6f2b345442d');
  assert.equal(w551.v3Client.merge, 'b38e336c6051cb3461f75649ebd5b32d55abbbcb');
  assert.match(w551.v3Client.summary, /CI|delivery|freshness/i);
  assert.deepEqual(w551.unchangedInputs, [
    'helpSourceSha256',
    'h08InventorySha256',
    'w487AuditEvidenceSha256',
    'h08RefreshDocSha256',
    'h08InventoryDocSha256',
    'w487AuditDocSha256',
  ]);
  assert.equal(w551.hookTable.expandedHookSpecs, 264);
  assert.equal(w551.hookTable.expandedUniqueSelectors, 264);
  assert.equal(w551.hookTable.expandedTriggerSpecs, 63);
  assert.equal(w551.hookTable.expandedDistinctHelpIds, 122);
  assert.equal(w551.hookTable.originalHookSpecs, 18);
  assert.equal(w551.hookTable.originalDistinctHelpIds, 15);
  assert.equal(w551.countsUnchanged, true);
  assert.equal(w551.hookTableUnchanged, true);
  assert.equal(w551.helpReviewStateUnchanged, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW551, 'w551-help-pins');
  assert.equal(VALIDATION.tests.validationReRunAfterW551.pass, 9);
  assert.equal(VALIDATION.tests.validationReRunAfterW551.fail, 0);
  assert.equal(VALIDATION.tests.validationReRunAfterW551.skipped, 1);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW551.tests, 122);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW551.pass, 111);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW551.fail, 0);
  assert.equal(VALIDATION.tests.focusedHelpSuiteAfterW551.skipped, 11);

  // Historical w522 pins remain as recorded, not silently re-pinned.
  const final = VALIDATION.pinRefreshFinal;
  assert.equal(final.by, 'w522-h08-pins-final');
  assert.equal(final.v3Client.afterSha256, 'fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74');
  assert.equal(final.helpSource.afterSha256, 'b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a');
  assert.equal(final.helpSource.version, '1.4.0');
  assert.equal(final.helpSource.articles, 26);
  assert.equal(VALIDATION.pinRefresh.v3Client.afterSha256, '6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf');
  assert.equal(VALIDATION.pinRefreshFinal.helpSource.beforeVersion, '1.3.0');
  assert.equal(AUDIT.pinnedInputs.helpSourceVersion, '1.3.0');
  assert.equal(AUDIT.helpContentReviewStatus.version, '1.3.0');

  assert.equal(VALIDATION.findings.length, 1);
  assert.equal(VALIDATION.findings[0].id, 'SW-500-F1');
  assert.equal(VALIDATION.findings[0].status, 'FIXED_BY_SW-507');
  assert.ok(Array.isArray(VALIDATION.limits) && VALIDATION.limits.length >= 6);
  assert.ok(VALIDATION.limits.some((line) => /headless/i.test(line)));
  assert.ok(VALIDATION.limits.some((line) => /loaded-state|loaded state|explicit owner click/i.test(line)));
  assert.equal(VALIDATION.verdict.countsReproduced, true);
  assert.equal(VALIDATION.verdict.coverageGateRed, true);
  assert.equal(VALIDATION.verdict.benchmarkUnreviewed, true);
  assert.equal(VALIDATION.verdict.independentReviewComplete, false);
  assert.equal(VALIDATION.verdict.pinRefreshComplete, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW527, 'w527-help-triggers');
  assert.equal(VALIDATION.tests.validationReRunAfterW527.pass, 9);
  assert.equal(VALIDATION.tests.validationReRunAfterW527.fail, 0);
  assert.equal(VALIDATION.tests.validationReRunAfterW527.skipped, 1);
});

test('SW-500-F1 — fixed by SW-507: the archived inventory doc points at inventory.surfaces[].missingHelpHooks, not the absent counts.missingBySurface', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(INVENTORY.counts, 'missingBySurface'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(INVENTORY.inventory.coverage, 'missingBySurface'), false);
  assert.ok(Array.isArray(INVENTORY.counts.missingHelpHookSurfaceIds));
  const inventoryDoc = readFileSync(INVENTORY_DOC_PATH, 'utf8');
  assert.equal(inventoryDoc.includes('counts.missingBySurface'), false, 'the absent counts.missingBySurface reference is gone');
  const perSurface = Object.fromEntries(
    INVENTORY.inventory.surfaces.filter((surface) => surface.missingHelpHooks > 0)
      .map((surface) => [surface.surfaceId, surface.missingHelpHooks])
  );
  assert.deepEqual(perSurface, MISSING_BY_SURFACE_EXPECTED);
  assert.equal(Object.values(perSurface).reduce((sum, n) => sum + n, 0), 37);
  assert.equal(INVENTORY.counts.missingHelpHooks, 37);
  assert.equal(INVENTORY.counts.status, 'RED');
  const finding = VALIDATION.findings.find((entry) => entry.id === 'SW-500-F1');
  assert.ok(finding, 'SW-500-F1 is recorded in the validation evidence');
  assert.equal(finding.severity, 'Low');
  assert.equal(finding.status, 'FIXED_BY_SW-507');
  assert.match(finding.resolution, /inventory\.surfaces\[\]\.missingHelpHooks/);
  assert.equal(VALIDATION.scope.sourceEdits.length, 0, 'the w500 validation scope recorded no source edits');
});

// ---------------------------------------------------------------------------
// 9. Opt-in live rerun at HEAD (writes only a TEMP evidence file)
// ---------------------------------------------------------------------------

const LIVE_RERUN = process.env.SHALL_H08_INVENTORY_VALIDATION_LIVE === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '/tmp/w47-pw/node_modules/playwright-core';
const SKIP_LIVE = !LIVE_RERUN
  ? 'opt-in SW-500 live rerun: set SHALL_H08_INVENTORY_VALIDATION_LIVE=1 (uses the existing v10-h08 inventory harness; temp evidence only)'
  : false;

test('SW-527 live (opt-in) — real Chromium rerun of the unmodified harness at HEAD to a TEMP evidence path reproduces 935/898/37 within the documented ±1 Git-plugin fixture variance and never overwrites the tracked evidence', { skip: SKIP_LIVE }, () => {
  const before = sha256(readFileSync(INVENTORY_PATH));
  const tempDir = mkdtempSync(join(tmpdir(), 'shall-w527-h08-validation-'));
  const tempEvidence = join(tempDir, 'h08-live-evidence.json');
  try {
    assert.notEqual(resolve(tempEvidence), resolve(INVENTORY_PATH), 'the temp evidence path is not the tracked evidence path');
    const childEnv = {
      ...process.env,
      SHALL_V10_HELP_UI_INVENTORY: '1',
      SHALL_V10_HELP_UI_INVENTORY_EVIDENCE: tempEvidence,
      SHALL_PLAYWRIGHT_CORE_PATH: PLAYWRIGHT_CORE_PATH,
    };
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_TEST_WORKER_ID;
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=spec', 'apps/local-runtime/test/v10-h08-help-ui-inventory.test.js'], {
      cwd: REPO_ROOT,
      env: childEnv,
      encoding: 'utf8',
      timeout: 240000,
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(run.status, 0, `live inventory harness exited ${run.status}\n${String(run.stdout || '').slice(-2500)}\n${String(run.stderr || '').slice(-1000)}`);
    assert.ok(existsSync(tempEvidence), 'the live harness wrote the temp evidence file');
    const live = JSON.parse(readFileSync(tempEvidence, 'utf8'));
    assert.equal(live.ok, true);
    const d = live.counts.totalControls - INVENTORY.counts.totalControls;
    assert.ok([-1, 0, 1].includes(d), `live total ${live.counts.totalControls} is within the documented ±1 fixture variance of 935`);
    assert.equal(live.counts.missingHelpHooks, 37, 'live missing hooks stay 37 in every fixture variant');
    assert.equal(live.counts.withHelpHook, live.counts.totalControls - 37, 'live withHelpHook = totalControls - 37');
    assert.equal(live.counts.helpHookCoveragePercent, Number(((live.counts.withHelpHook / live.counts.totalControls) * 100).toFixed(2)));
    assert.equal(live.counts.surfacesWithControls, INVENTORY.counts.surfacesWithControls);
    assert.equal(live.counts.surfacesWithAnyHelpHook, INVENTORY.counts.surfacesWithAnyHelpHook);
    assert.deepEqual(live.counts.surfacesAllMissing, INVENTORY.counts.surfacesAllMissing);
    assert.deepEqual(live.counts.missingHelpHookSurfaceIds, INVENTORY.counts.missingHelpHookSurfaceIds);
    assert.equal(live.counts.consequential, INVENTORY.counts.consequential + d, 'consequential follows the same ±1 fixture row');
    assert.equal(live.counts.disabled, INVENTORY.counts.disabled + d, 'disabled follows the same ±1 fixture row');
    assert.equal(live.counts.ok, false);
    assert.equal(live.counts.status, 'RED');

    const isGitPluginVarianceRow = (item) => item.surfaceId === 'view:plugins:discover' && (
      item.action === 'data-help-trigger=settings.plugins.grant'
      || (item.action === 'data-pd-action=primary' && /(^|[^A-Za-z])Git([^A-Za-z]|$)/.test(String(item.label || '')))
    );
    const stableSurfaces = (surfaces) => surfaces.filter((surface) => surface.surfaceId !== 'view:plugins:discover');
    assert.deepEqual(stableSurfaces(live.inventory.surfaces), stableSurfaces(INVENTORY.inventory.surfaces), 'every surface except the Git-plugin discovery surface equals the snapshot');
    const liveDiscover = live.inventory.surfaces.find((surface) => surface.surfaceId === 'view:plugins:discover');
    const committedDiscover = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'view:plugins:discover');
    for (const key of ['controlCount', 'withHelpHook', 'consequential', 'disabled']) {
      assert.equal(liveDiscover[key], committedDiscover[key] + d, `view:plugins:discover ${key} moves by the same ±1 fixture delta`);
    }
    assert.equal(liveDiscover.missingHelpHooks, 0);

    const liveTotal = live.counts.totalControls;
    assert.equal(live.negativeControl.baseline.total, liveTotal);
    assert.equal(live.negativeControl.baseline.withHelpHook, live.counts.withHelpHook);
    assert.equal(live.negativeControl.baseline.missingHelpHooks, 37);
    assert.equal(live.negativeControl.baseline.status, 'RED');
    assert.equal(live.negativeControl.oneSyntheticHook.withHelpHook, live.counts.withHelpHook + 1);
    assert.equal(live.negativeControl.oneSyntheticHook.missingHelpHooks, 36);
    assert.equal(live.negativeControl.oneSyntheticHook.status, 'RED');
    assert.equal(live.negativeControl.allSyntheticHooks.status, 'GREEN');

    assert.equal(live.inventory.items.length, liveTotal);
    assert.equal(live.helpUi.questionMarkTriggerCount, INVENTORY.helpUi.questionMarkTriggerCount + d, '? triggers follow the same ±1 fixture row');
    assert.equal(live.helpUi.dataHelpIdElementsInFinalDom, 390);
    assert.equal(live.helpUi.ariaDescribedByControls, 9);
    assert.equal(live.helpUi.ariaDescribedByHelpControls, 0);
    assert.equal(live.status ?? live.counts.status, 'RED');
    assert.equal(live.screenshots.length, 0);
    assert.equal(live.diagnostics.pageErrors.length, 0);
    assert.equal(live.diagnostics.unexpectedHttpErrors.length, 0);
    const vector = (rows) => rows.map((item) => [item.surfaceId, item.role, item.tag, item.helpId, item.helpHookKind, item.helpHookVia, item.consequential, item.disabled].join('|')).sort();
    const stableItems = (rows) => rows.filter((item) => !isGitPluginVarianceRow(item));
    assert.deepEqual(vector(stableItems(live.inventory.items)), vector(stableItems(ITEMS)), 'per-row hook/class vector equal as a multiset outside the documented Git-plugin fixture rows');
    assert.equal(sha256(readFileSync(INVENTORY_PATH)), before, 'the tracked H08 evidence was not overwritten');
    assert.equal(before, INVENTORY_HASH);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
