// V7.1 H08 — SW-500 independent, read-only validation of the SW-494 refreshed
// rendered help-hook inventory (H08) after the w478 Project Health UI, using
// the w487 Help-anchor audit as the audit baseline.
//
// VALIDATION ONLY — this file is NEW; it edits no product source, help content,
// committed evidence or existing test. The static checks always run. An
// optional opt-in live Chromium rerun (SHALL_H08_INVENTORY_VALIDATION_LIVE=1)
// invokes the existing unmodified opt-in inventory harness against a TEMP
// evidence path and compares it with the committed snapshot, never overwriting
// the tracked evidence.
//
// Recorded finding (read-only, does not change any count):
//   SW-500-F1 (Low, fixed by SW-507)
//                   docs/implementation/workstreams/v10-h08-help-ui-inventory.md
//                   referenced counts.missingBySurface, which the committed
//                   H08 evidence does not contain; per-surface missing counts
//                   exist only as inventory.surfaces[].missingHelpHooks.
//
// SW-507 pin refresh: w499 (low UI cleanup only) and then w504 (Project Health
// UI status/severity honesty, W491-O1) changed v3-client.js after the
// w487/w494 snapshot, so VALIDATION.pinnedInputs.v3ClientSha256 was re-pinned
// to the final actual (6ca115a9...) while the w487 audit pin stays historical
// (394c5969...). SW-500-F1's doc wording was fixed and its evidence status set
// to FIXED_BY_SW-507. See docs/implementation/workstreams/v7-help-h08-validation-pins.md.
//
// SW-522 final pin refresh: after w507, w515 (Project Health UI counter
// reconciliation, W509-O1/O2) changed v3-client.js to fd841b17... and w516
// added 3 dedicated EN+AR help articles, moving the help source to v1.4.0
// b86a0bc1... (454,661 bytes, 26 articles). VALIDATION.pinnedInputs now equals
// the current actual bytes for all seven recorded inputs; the w507 pinRefresh
// block stays the historical w507 snapshot, and a w522 pinRefreshFinal block
// records the final refresh plus the positive new-UI content state. Counts,
// hook tables, reviewed:false / 18 critical / 0 independent / benchmark
// unreviewed, the live variance rule and the negative controls are unchanged.
// See docs/implementation/workstreams/v7-help-h08-validation-pins-final.md.
//
// Run:
//   node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js
//
// Companion files (new):
//   docs/implementation/workstreams/v7-help-h08-inventory-validation.md
//   reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json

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
  buildHelpIndex, checkHelpCoverage, searchHelp,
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

// Same selector/label rule the w303 inventory uses to count contextual "?" help.
const QUESTION_MARK_TRIGGER_RE = /^(?:\?|？)$|^(?:help|help me|مساعدة|المساعدة)(?:\s*[:—-].*)?$/i;

function parseClientArray(name) {
  const start = CLIENT.indexOf(`const ${name} = [`);
  assert.ok(start > 0, `${name} exists in v3-client.js`);
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, `${name} array terminates`);
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('[', start), end + 2)})`, {});
}
const HOOK_SPECS = parseClientArray('HELP_HOOK_SPECS');
const HOOK_SPECS_EXPANDED = parseClientArray('HELP_HOOK_SPECS_EXPANDED');
const ORIGINAL_HELP_IDS = [...new Set(HOOK_SPECS.flatMap((spec) => spec.helpIds || (spec.helpId ? [spec.helpId] : [])))];

const MISSING_BY_SURFACE_EXPECTED = {
  sidebar: 2,
  'shell:header': 3,
  'settings:nav': 4,
  'settings:account': 1,
  'settings:experience-mode': 3,
  'settings:appearance': 10,
  'settings:themes': 9,
  'settings:v7-controls': 1,
  'settings:canonical-index': 3,
  'settings:canonical-registry': 1,
  'dialog:account-menu': 1,
};

// The documented low-risk "remaining 38" classes, re-derived from the rendered
// actions (all 37 pre-existing missing classes + the new Project Health select).
const REMEMBERED_MISSING_ACTION_PATTERNS = [
  /^data-quick-theme$/,
  /^id=v3-collapse$/,
  /^id=v3-mode-select$/,
  /^id=v3-panel-toggle$/,
  /^id=v3-palette-open$/,
  /^id=v3-settings-search$/,
  /^data-settings-nav=(experience-mode|appearance|themes)$/,
  /^data-auth-action=migration-rollback$/,
  /^data-mode-set=(simple|professional|command)$/,
  /^data-theme-set=(system|light|dark|midnight|high-contrast)$/,
  /^data-logo-motion-set=(system|on|off)$/,
  /^id=v3-font-scale$/,
  /^data-font-scale-reset$/,
  /^data-custom-theme-color=(primary|secondary)$/,
  /^data-theme-preset=(ember|harbor|meadow|plum|graphite|teal)$/,
  /^data-theme-reset=1$/,
  /^data-settings-registry-index-section=(general-desktop|appearance-accessibility|keyboard-shortcuts)$/,
  /^role=disclosure-summary\|label=Canonical settings registry/,
  /^data-account-action=settings$/,
  /^data-v7ph-project$/,
];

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
  'data-v7ph-project',
  'id=v3-collapse',
  'id=v3-font-scale',
  'id=v3-mode-select',
  'id=v3-palette-open',
  'id=v3-panel-toggle',
  'id=v3-settings-search',
  'role=disclosure-summary|label=Canonical settings registry — 15 sections · 59 definitions',
];

// ---------------------------------------------------------------------------
// 1. Counts: independently re-derived from the 931 raw rows
// ---------------------------------------------------------------------------

test('SW-500 counts — independent recomputation of the 931 raw items reproduces 931/893/38, 95.92% RED, 74 surfaces and 98 ? triggers', () => {
  assert.equal(INVENTORY.schema, 'shall.evidence.v1');
  assert.equal(INVENTORY.id, 'v10-h08-help-ui-inventory-2026-12-23');
  assert.equal(INVENTORY.kind, 'v10-h08-help-ui-inventory');
  assert.equal(INVENTORY.worker, 'w494-help-inventory-refresh');
  assert.equal(INVENTORY.task, 'SW-494 / H08 (refresh of SW-388 H04/H08 inventory)');
  assert.equal(INVENTORY.branch, 'swarm/v7-help-h08-inventory-refresh');
  assert.equal(INVENTORY.baseCommit, '45713ed2');
  assert.equal(INVENTORY.worktree, '.worktrees/worker-494-help-inventory-refresh');
  assert.deepEqual(INVENTORY.timeline, { treeId: 'tree-5b69afa374319480', tasks: ['SW-494', 'H04', 'H08'] });
  assert.equal(INVENTORY.ok, true);
  assert.equal(INVENTORY.startedAt, '2026-12-23T06:39:04.687Z');
  assert.equal(INVENTORY.finishedAt, '2026-12-23T06:39:53.347Z');
  assert.equal(INVENTORY.runtime.port, 61687);
  assert.equal(INVENTORY.runtime.dbIsTemp, true);
  assert.equal(INVENTORY.runtime.dataDirIsTemp, true);
  assert.equal(INVENTORY.runtime.schedulerStarted, false);
  assert.equal(INVENTORY.fixture.syntheticOnly, true);
  assert.equal(INVENTORY.browser.engine, 'chromium');
  assert.equal(INVENTORY.browser.headless, true);
  assert.equal(INVENTORY.browser.version, '161.0.8219.4');
  assert.deepEqual(INVENTORY.browser.viewport, { width: 1440, height: 900 });
  assert.equal(INVENTORY.browser.colorScheme, 'light');
  assert.equal(INVENTORY.screenshots.length, 0, 'SW-494 regenerated no screenshots');

  assert.equal(INVENTORY.inventory.schema, 'shall.v10.help-ui-inventory.v1');
  assert.equal(INVENTORY.inventory.controlCount, ITEMS.length);
  assert.equal(ITEMS.length, 931);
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
  assert.equal(withHelpHook, 893);
  assert.equal(missing.length, 38);
  assert.equal(Number(((withHelpHook / ITEMS.length) * 100).toFixed(2)), 95.92);

  // Recompute every per-surface row and aggregate from the item list.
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
    totalControls: 931,
    withHelpHook: 893,
    missingHelpHooks: 38,
    helpHookCoveragePercent: 95.92,
    helpHookKinds: { dataHelpId: 893, ariaDescribedByToHelp: 0 },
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
  assert.equal(consequential, 155);
  assert.equal(disabled, 19);

  // "?" triggers: recompute from the rendered labels AND from the trigger action.
  const labelTriggers = ITEMS.filter((item) =>
    QUESTION_MARK_TRIGGER_RE.test(normalize(item.label))
    || QUESTION_MARK_TRIGGER_RE.test(normalize(item.ariaLabel))
    || QUESTION_MARK_TRIGGER_RE.test(normalize(item.title)));
  const actionTriggers = ITEMS.filter((item) => String(item.action || '').startsWith('data-help-trigger='));
  assert.equal(labelTriggers.length, 98);
  assert.equal(actionTriggers.length, 98);
  assert.deepEqual(new Set(labelTriggers), new Set(actionTriggers), 'label-based and action-based ? trigger sets are the same records');
  assert.equal(new Set(actionTriggers.map((item) => item.action)).size, 27);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 98);
  assert.equal(INVENTORY.helpUi.questionMarkHelpTriggers.length, 98);

  // aria-describedby and final-DOM counters.
  assert.equal(ITEMS.filter((item) => (item.ariaDescribedBy || []).length > 0).length, 9);
  assert.equal(ITEMS.filter((item) => item.helpHookKind === 'aria-describedby').length, 0);
  assert.deepEqual(
    [INVENTORY.helpUi.dataHelpIdControls, INVENTORY.helpUi.ariaDescribedByControls, INVENTORY.helpUi.ariaDescribedByHelpControls, INVENTORY.helpUi.dataHelpIdElementsInFinalDom],
    [893, 9, 0, 384]
  );
  assert.equal(INVENTORY.checks.visibleControlCount, 931);
  assert.equal(INVENTORY.checks.renderedDisabledControlCount, 19);
  assert.equal(INVENTORY.checks.renderedConsequentialControlCount, 155);
  assert.equal(INVENTORY.checks.questionMarkHelpTriggerCount, 98);
  assert.equal(INVENTORY.checks.dataHelpIdElementsInFinalDom, 384);
  assert.equal(INVENTORY.checks.helpCenterNavigationCandidateCount, 3);
  assert.equal(INVENTORY.helpUi.helpCenterNavigation, true);
  assert.equal(INVENTORY.helpUi.noHelpCenterNavigationCurrently, false);
  assert.equal(INVENTORY.helpUi.noQuestionMarkHelpTriggerCurrently, false);
  assert.equal(INVENTORY.helpUi.helpCenterNavigationCandidates.length, 3);

  // Expected diagnostics and the human-declared negative controls are present.
  assert.equal(INVENTORY.checks.pageErrorCount, 0);
  assert.deepEqual(INVENTORY.diagnostics.pageErrors, []);
  assert.equal(INVENTORY.diagnostics.unexpectedHttpErrors.length, 0);
  assert.equal(INVENTORY.checks.expectedOfflineUpdate503Count, 2);
  assert.equal(INVENTORY.diagnostics.expected.length, 1);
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
  assert.deepEqual(INVENTORY.negativeControl.baseline, { total: 931, withHelpHook: 893, missingHelpHooks: 38, status: 'RED' });
  assert.deepEqual(INVENTORY.negativeControl.oneSyntheticHook, { total: 931, withHelpHook: 894, missingHelpHooks: 37, status: 'RED' });
  assert.deepEqual(INVENTORY.negativeControl.allSyntheticHooks, { total: 931, withHelpHook: 931, missingHelpHooks: 0, status: 'GREEN' });
  assert.equal(INVENTORY.negativeControl.baselineRedToGreenOnAuthorityChange, true);
  assert.ok(INVENTORY.limits.some((line) => /SW-494 refresh/.test(line)), 'the SW-494 refresh limit is recorded');
});

// ---------------------------------------------------------------------------
// 2. Missing 38 by surface, the other 37 unchanged, Project Health is the one
//    new missing hook
// ---------------------------------------------------------------------------

test('SW-500 missing — the 38-by-surface table reproduces, the other 37 are the unchanged w487 set, and only the Project Health select is new', () => {
  const missing = ITEMS.filter((item) => !item.helpHookKind);
  const missingBySurface = {};
  for (const item of missing) missingBySurface[item.surfaceId] = (missingBySurface[item.surfaceId] || 0) + 1;
  assert.deepEqual(missingBySurface, MISSING_BY_SURFACE_EXPECTED);
  assert.equal(Object.values(missingBySurface).reduce((sum, n) => sum + n, 0), 38);

  // Documented surface-family table in the refreshed inventory handoff.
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
    view: { surfaces: 25, controls: 413, withHelpHook: 413, missingHelpHooks: 0, consequential: 50, disabled: 3 },
    settings: { surfaces: 28, controls: 347, withHelpHook: 315, missingHelpHooks: 32, consequential: 60, disabled: 14 },
    dialog: { surfaces: 16, controls: 99, withHelpHook: 98, missingHelpHooks: 1, consequential: 38, disabled: 2 },
    inline: { surfaces: 1, controls: 13, withHelpHook: 13, missingHelpHooks: 0, consequential: 0, disabled: 0 },
  });
  assert.deepEqual(
    [familyTotals.shell.controls + familyTotals.view.controls + familyTotals.settings.controls + familyTotals.dialog.controls + familyTotals.inline.controls,
      familyTotals.shell.withHelpHook + familyTotals.view.withHelpHook + familyTotals.settings.withHelpHook + familyTotals.dialog.withHelpHook + familyTotals.inline.withHelpHook,
      familyTotals.shell.missingHelpHooks + familyTotals.view.missingHelpHooks + familyTotals.settings.missingHelpHooks + familyTotals.dialog.missingHelpHooks + familyTotals.inline.missingHelpHooks],
    [931, 893, 38]
  );

  // Compare with the prior w487 rerun: only Project Health's select is new.
  const prior = AUDIT.inventory.priorLiveRerunAt487Base;
  assert.deepEqual([prior.totalControls, prior.withHelpHook, prior.missingHelpHooks, prior.helpHookCoveragePercent, prior.questionMarkTriggerCount], [928, 891, 37, 96.01, 97]);
  assert.equal(Object.values(prior.missingBySurface).reduce((sum, n) => sum + n, 0), 37);
  const expectedPrior = { ...MISSING_BY_SURFACE_EXPECTED };
  delete expectedPrior['settings:v7-controls'];
  assert.deepEqual(prior.missingBySurface, expectedPrior);
  const currentMinusNew = { ...missingBySurface };
  delete currentMinusNew['settings:v7-controls'];
  assert.deepEqual(currentMinusNew, prior.missingBySurface, 'the other 37 missing hooks are unchanged from the w487 snapshot');
  assert.equal(prior.missingHelpHookSurfaceIds.includes('settings:v7-controls'), false);
  assert.equal(INVENTORY.counts.missingHelpHookSurfaceIds.includes('settings:v7-controls'), true);

  // Delta arithmetic: w478 adds 2 controls (+1 hooked, +1 missing); the
  // remaining +1 total / +1 hooked is the documented fixture plugin-health
  // variance; the `?` count moves 97 -> 98 by that same variance.
  const phRows = ITEMS.filter((item) => /^data-v7ph-/.test(String(item.action || '')));
  assert.equal(phRows.length, 2);
  const phHooked = phRows.filter((item) => item.helpHookKind).length;
  const phMissing = phRows.filter((item) => !item.helpHookKind).length;
  assert.equal(phHooked, 1);
  assert.equal(phMissing, 1);
  assert.equal(INVENTORY.counts.totalControls - prior.totalControls, 3);
  assert.equal(INVENTORY.counts.withHelpHook - prior.withHelpHook, 2);
  assert.equal(INVENTORY.counts.missingHelpHooks - prior.missingHelpHooks, 1);
  assert.equal(INVENTORY.counts.totalControls - prior.totalControls - phRows.length, 1, 'documented +1 total fixture variance');
  assert.equal(INVENTORY.counts.withHelpHook - prior.withHelpHook - phHooked, 1, 'documented +1 hooked fixture variance');
  assert.equal(INVENTORY.counts.missingHelpHooks - prior.missingHelpHooks - phMissing, 0, 'no missing-hook variance');
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount - prior.questionMarkTriggerCount, 1, 'documented +1 ? fixture variance');

  // Every missing row is a documented low-risk action class, and the exact
  // list is the prior 37 classes plus data-v7ph-project.
  assert.deepEqual(missing.map((item) => item.action).sort(), EXPECTED_MISSING_ACTIONS);
  for (const item of missing) {
    assert.ok(REMEMBERED_MISSING_ACTION_PATTERNS.some((re) => re.test(item.action)), `documented missing action class: ${item.surfaceId} ${item.action}`);
  }
  assert.equal(missing.filter((item) => item.action !== 'data-v7ph-project').length, 37);
  assert.equal(missing.filter((item) => item.action === 'data-v7ph-project').length, 1);
  assert.equal(missing.filter((item) => item.disabled).length, 0, 'no disabled control remains unhooked');
  const consequentialMissing = missing.filter((item) => item.consequential);
  assert.equal(consequentialMissing.length, 9);
  assert.deepEqual(consequentialMissing.map((item) => item.action).sort(), [
    'data-auth-action=migration-rollback',
    'data-font-scale-reset',
    'data-theme-preset=ember',
    'data-theme-preset=graphite',
    'data-theme-preset=harbor',
    'data-theme-preset=meadow',
    'data-theme-preset=plum',
    'data-theme-preset=teal',
    'data-theme-reset=1',
  ]);
  assert.equal(ITEMS.filter((item) => item.surfaceId === 'settings:build' && !item.helpHookKind).length, 0, 'settings:build has no missing hook');

  // The refreshed w487 audit evidence independently records the same state.
  assert.equal(AUDIT.inventory.currentLiveRerun.missingHelpHooks + AUDIT.inventory.currentLiveRerun.withHelpHook, AUDIT.inventory.currentLiveRerun.totalControls);
  assert.deepEqual(AUDIT.inventory.currentLiveRerun.missingBySurface, missingBySurface);
  assert.equal(AUDIT.inventory.deltaCommittedToCurrent.totalControls, 3);
  assert.equal(AUDIT.inventory.deltaCommittedToCurrent.withHelpHook, 2);
  assert.equal(AUDIT.inventory.deltaCommittedToCurrent.missingHelpHooks, 1);
  assert.equal(AUDIT.inventory.freshness.committedIsStale, false);
});

// ---------------------------------------------------------------------------
// 3. The w478 Project Health controls are in the refreshed inventory
// ---------------------------------------------------------------------------

test('SW-500 Project Health — Check Project Health is self-hooked to diagnostics.check and the Project select is the one new missing hook', () => {
  const rows = ITEMS.filter((item) => /^data-v7ph-/.test(String(item.action || '')));
  assert.deepEqual(rows.map((item) => item.action).sort(), ['data-v7ph-project', 'data-v7ph-refresh']);

  const refresh = rows.find((item) => item.action === 'data-v7ph-refresh');
  assert.equal(refresh.surfaceId, 'settings:v7-controls');
  assert.equal(refresh.label, 'Check Project Health');
  assert.equal(refresh.role, 'button');
  assert.equal(refresh.tag, 'button');
  assert.equal(refresh.elementId, 'v3-v7-project-health-refresh');
  assert.equal(refresh.helpId, 'diagnostics.check');
  assert.equal(refresh.helpHookKind, 'data-help-id');
  assert.equal(refresh.helpHookVia, 'self');
  assert.equal(refresh.dataAttributes['data-help-id'], 'diagnostics.check');
  assert.equal(refresh.consequential, false);
  assert.equal(refresh.disabled, false);
  assert.deepEqual(refresh.ariaDescribedBy, ['v3-v7-project-health-note']);
  assert.deepEqual(refresh.ariaDescribedByHelpIds, []);

  const project = rows.find((item) => item.action === 'data-v7ph-project');
  assert.equal(project.surfaceId, 'settings:v7-controls');
  assert.equal(project.label, 'Project');
  assert.equal(project.role, 'combobox');
  assert.equal(project.tag, 'select');
  assert.equal(project.elementId, 'v3-v7-project-health-project');
  assert.equal(project.helpId, null);
  assert.equal(project.helpHookKind, null);
  assert.equal(project.helpHookVia, null);
  assert.equal(project.consequential, false);
  assert.equal(project.disabled, false);
  assert.deepEqual(project.ariaDescribedBy, ['v3-v7-project-health-note']);
  assert.deepEqual(project.ariaDescribedByHelpIds, []);
  assert.equal(Object.prototype.hasOwnProperty.call(project.dataAttributes, 'data-help-id'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(project.dataAttributes, 'data-help-trigger'), false);

  // It is the only missing control on settings:v7-controls; settings:build is clean.
  assert.deepEqual(
    ITEMS.filter((item) => item.surfaceId === 'settings:v7-controls' && !item.helpHookKind).map((item) => item.action),
    ['data-v7ph-project']
  );
  assert.equal(ITEMS.filter((item) => item.surfaceId === 'settings:v7-controls').length, 21);
  assert.equal(ITEMS.filter((item) => item.surfaceId === 'settings:v7-controls' && item.helpHookKind).length, 20);
  assert.equal(ITEMS.filter((item) => item.surfaceId === 'settings:build' && !item.helpHookKind).length, 0);

  // The w487 audit evidence (refreshed by SW-494) records the same two rows.
  const auditRows = AUDIT.newUiAnchorMap.projectHealthUi.controls;
  assert.deepEqual(auditRows.map((item) => item.action).sort(), ['data-v7ph-project', 'data-v7ph-refresh']);
  const auditRefresh = auditRows.find((item) => item.action === 'data-v7ph-refresh');
  assert.equal(auditRefresh.helpId, 'diagnostics.check');
  assert.equal(auditRefresh.helpHookKind, 'data-help-id');
  assert.equal(auditRefresh.helpHookVia, 'self');
  const auditProject = auditRows.find((item) => item.action === 'data-v7ph-project');
  assert.equal(auditProject.helpId, null);
  assert.equal(auditProject.helpHookKind, null);
  assert.deepEqual(auditProject.ariaDescribedBy, ['v3-v7-project-health-note']);
  assert.equal(AUDIT.newUiAnchorMap.projectHealthUi.hookSpec.trigger, false);
  assert.equal(AUDIT.newUiAnchorMap.projectHealthUi.hookSpec.helpId, 'diagnostics.check');
  assert.equal(AUDIT.inventory.currentLiveRerun.projectHealthControlsCounted.length, 2);
});

// ---------------------------------------------------------------------------
// 4. Static hook table at the refreshed snapshot
// ---------------------------------------------------------------------------

test('SW-500 static hook table — 18 original / 261 expanded specs, 261 unique selectors, 58 triggers, 117 helpIds; w478 adds one data-only spec', () => {
  assert.equal(HOOK_SPECS.length, 18, 'original hook specs unchanged');
  assert.equal(ORIGINAL_HELP_IDS.length, 15, 'original distinct helpIds');
  assert.equal(HOOK_SPECS_EXPANDED.length, 261, 'w487 260 + the one w478 Project Health spec');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 261, 'every expanded selector is unique');
  assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 58, 'expanded trigger specs');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId)).size, 117, 'distinct expanded helpIds');

  const phSpecs = HOOK_SPECS_EXPANDED.filter((spec) => /data-v7ph-/.test(spec.selector));
  assert.equal(phSpecs.length, 1, 'one hook spec covers the w478 Project Health control');
  assert.equal(phSpecs[0].selector, '[data-v7ph-refresh]');
  assert.equal(phSpecs[0].helpId, 'diagnostics.check');
  assert.equal(Object.keys(phSpecs[0]).length, 2, 'the Project Health spec has no trigger field');
  assert.equal(phSpecs[0].trigger, undefined, 'Project Health hook spec is data-only (no ? trigger)');
  assert.equal(HOOK_SPECS_EXPANDED.some((spec) => String(spec.selector).includes('data-v7ph-project')), false, 'the Project Health select is not in the selector map');

  const newUiSpecs = HOOK_SPECS_EXPANDED.filter((spec) => /data-v7(?:release-(?:open|refresh)|cq-refresh)/.test(spec.selector));
  assert.equal(newUiSpecs.length, 2, 'the 2 w487 new-UI specs still cover the 3 w487 controls');
  for (const spec of newUiSpecs) {
    assert.equal(spec.helpId, 'diagnostics.check');
    assert.equal(spec.trigger, undefined, 'new-UI hook specs are data-only (no ? trigger)');
  }
  const releaseSpec = newUiSpecs.find((spec) => spec.selector.includes('data-v7release-refresh'));
  assert.ok(releaseSpec.selector.includes('[data-v7release-open]'));
  assert.equal(releaseSpec.helpId, 'diagnostics.check');

  // The refreshed w487 audit evidence pins the same static counts.
  assert.deepEqual(AUDIT.newUiAnchorMap.staticRegistryCounts, {
    originalHookSpecs: 18,
    expandedHookSpecs: 261,
    uniqueExpandedSelectors: 261,
    expandedTriggerSpecs: 58,
    expandedDistinctHelpIds: 117,
    originalDistinctHelpIds: 15,
  });
  assert.equal(AUDIT.newUiAnchorMap.staticRegistryCounts.expandedHookSpecs, HOOK_SPECS_EXPANDED.length);
  assert.equal(AUDIT.newUiAnchorMap.staticRegistryCounts.expandedTriggerSpecs, HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length);
  assert.equal(AUDIT.newUiAnchorMap.staticRegistryCounts.uniqueExpandedSelectors, new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size);

  // Docs state the refreshed hook-table pins (no stale 260/old pins).
  const refreshDoc = readFileSync(REFRESH_DOC_PATH, 'utf8');
  const inventoryDoc = readFileSync(INVENTORY_DOC_PATH, 'utf8');
  for (const [label, text] of [['refresh handoff', refreshDoc], ['inventory handoff', inventoryDoc]]) {
    for (const needle of ['261', '58', '117', '931', '893', '38', '95.92']) {
      assert.ok(text.includes(needle), `${label} states ${needle}`);
    }
    assert.ok(!/expanded specs[^\n]*\b260\b(?! \+)/i.test(text) || /260 \+/.test(text), `${label} does not quote 260 as the current expanded count`);
  }
});

// ---------------------------------------------------------------------------
// 5. Help review / coverage / benchmark honesty
// ---------------------------------------------------------------------------

test('SW-500 help review — reviewed:false, 18 critical articles pending / 0 independent, coverage RED and benchmark unreviewed', () => {
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP_SOURCE.version, '1.4.0');
  assert.equal(HELP_SOURCE.updatedAt, '2026-12-23');
  assert.equal(HELP_SOURCE.reviewQueue.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.articles, 26);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.criticalArticles, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingArticles.length, 26);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.every((id) => HELP_SOURCE.reviewQueue.pendingArticles.includes(id)), true);

  const critical = HELP_SOURCE.articles.filter((article) => article.criticalSafety === true);
  assert.equal(HELP_SOURCE.articles.length, 26);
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
  assert.deepEqual(coverage.summary.articles, { total: 26, critical: 18, fullyLocalized: 26 });
  assert.equal(coverage.summary.screens.total, 27);
  assert.equal(coverage.summary.screens.mapped, 27);
  assert.equal(coverage.summary.actions.total, 80);
  assert.equal(coverage.summary.actions.mapped, 80);
  assert.match(HELP_SOURCE.inventory.scope, /not the exhaustive shipped surface list/i);
  assert.equal(/provenance|context quality|project health/i.test(JSON.stringify(HELP_SOURCE.inventory)), false, 'help source inventory has no new-UI screen/action');

  const quality = auditHelpQuality(HELP_SOURCE, { now: '2026-12-23T00:00:00Z' });
  assert.equal(quality.ok, false);
  assert.equal(quality.summary.articles.total, 26);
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

  // The refreshed w487 audit evidence records the unchanged review state and
  // no self-review was performed by SW-494 or by this validation.
  const status = AUDIT.helpContentReviewStatus;
  assert.equal(status.reviewed, false);
  assert.equal(status.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(status.criticalSafetyArticles, 18);
  assert.equal(status.criticalVerified, 0);
  assert.equal(status.pendingCriticalArticles, 18);
  assert.equal(status.coverageFailures, 18);
  assert.equal(status.coverageOk, false);
  assert.equal(status.benchmarkReviewed, false);
  assert.equal(status.releaseReady, false);
  assert.equal(status.selfReviewedByThisAudit, false);
  assert.equal(status.verifiedAtSetByThisAudit, 0);
  assert.equal(AUDIT.helpCoverageGate.exit, 1);
  assert.match(AUDIT.helpCoverageGate.result, /independentReview 0\/18; benchmark reviewed=false/);
});

// ---------------------------------------------------------------------------
// 6. New UI help content (added by SW-516) and reachability (still data-help-id-only)
// ---------------------------------------------------------------------------

test('SW-500 new UI help — the w500 snapshot recorded no dedicated content; SW-516 now adds dedicated EN+AR content while the 5 controls stay data-help-id-only (no ? triggers)', () => {
  // The w500 evidence snapshot recorded the pre-content gap (newUiHelpContent).
  // SW-516 later added dedicated articles to docs/help; the inventory/hook rows
  // below are unchanged because this slice edited help content only.
  const helpText = JSON.stringify(HELP_SOURCE).toLowerCase();
  for (const term of ['release provenance', 'context quality', 'project health']) {
    assert.equal(helpText.includes(term), true, `SW-516 help source now mentions "${term}"`);
  }
  const provenanceHits = searchHelp(HELP_INDEX, 'provenance', { locale: 'en' });
  assert.ok(provenanceHits.total > 0, 'Help Center search for "provenance" now finds the dedicated article');
  assert.equal(provenanceHits.results[0].articleId, 'release-provenance');
  const contextSearch = searchHelp(HELP_INDEX, 'context quality', { locale: 'en' });
  assert.equal(contextSearch.results[0].articleId, 'context-quality');
  assert.equal(searchHelp(HELP_INDEX, 'project health', { locale: 'en' }).results[0].articleId, 'project-health');
  for (const term of ['review interval', 'v7cq', 'v7release', 'v7ph']) {
    assert.equal(helpText.includes(term), false, `help source still does not mention "${term}"`);
  }

  // All 5 new-UI rendered controls (3 w487 + 2 w478) are data-help-id-only or
  // unhooked; none has a ? trigger or aria-describedby->help relationship.
  const newRows = ITEMS.filter((item) => Object.keys(item.dataAttributes || {}).some((key) => /^data-v7(?:release|cq|ph)/.test(key)));
  assert.equal(newRows.length, 5);
  for (const row of newRows) {
    assert.equal(Object.prototype.hasOwnProperty.call(row.dataAttributes, 'data-help-trigger'), false, `${row.action} has no ? trigger attribute`);
    assert.equal(String(row.action).startsWith('data-help-trigger='), false);
    assert.equal((row.ariaDescribedByHelpIds || []).length, 0);
    assert.notEqual(row.helpHookKind, 'aria-describedby');
  }
  const hookedNewRows = newRows.filter((row) => row.helpHookKind);
  assert.equal(hookedNewRows.length, 4);
  assert.equal(hookedNewRows.every((row) => row.helpId === 'diagnostics.check' && row.helpHookKind === 'data-help-id' && row.helpHookVia === 'self'), true);
  assert.equal(newRows.filter((row) => !row.helpHookKind).length, 1);
  assert.equal(INVENTORY.helpUi.questionMarkHelpTriggers.some((trigger) => /v7release|v7cq|v7ph|release provenance|context quality|project health/i.test(`${trigger.action} ${trigger.label}`)), false);
  assert.equal(INVENTORY.helpUi.ariaDescribedByHelpControls, 0, 'no aria-describedby control maps to help');

  // The archived w487 findings remain as recorded in the historical audit evidence:
  // F1 (Medium docs gap) / F2 (Low reachability) open at that snapshot; F3
  // (stale inventory) resolved by SW-494; Project Health observation stays.
  // SW-516 adds dedicated content after that snapshot without rewriting AUDIT.
  const finding = (id) => AUDIT.findings.find((entry) => entry.id === id);
  assert.equal(finding('SW-487-F1').severity, 'Medium');
  assert.equal(finding('SW-487-F1').status, 'OPEN');
  assert.equal(finding('SW-487-F2').severity, 'Low');
  assert.equal(finding('SW-487-F2').status, 'OPEN');
  assert.equal(finding('SW-487-F3').status, 'RESOLVED_BY_SW-494_REFRESH');
  assert.equal(finding('SW-487-F3').severity, 'Low');
  assert.equal(AUDIT.articleCoverageGap.diagnosticsSectionMentionsNewUi, false);
  assert.equal(AUDIT.articleCoverageGap.dedicatedContextualEntriesForNewUi, 0);
  assert.equal(AUDIT.articleCoverageGap.contextualQuestionMarkTriggersForNewUi, 0);
  assert.equal(AUDIT.articleCoverageGap.articleSectionsDocumentingReleaseProvenanceOrContextQuality, 0);
  assert.equal(AUDIT.articleCoverageGap.projectHealthNotDocumented.helpSourceMentionsProjectHealth, false);
  assert.equal(AUDIT.articleCoverageGap.projectHealthNotDocumented.dedicatedContextualEntry, false);
  assert.equal(AUDIT.articleCoverageGap.projectHealthNotDocumented.hookedTo, 'diagnostics.check');

  // The generic diagnostics entry is not feature documentation.
  assert.equal(/provenance|context quality|project health/i.test(AUDIT.contextualAnchor.enAnswer || ''), false);
  assert.equal(AUDIT.contextualAnchor.slug, 'errors-troubleshooting');
  assert.equal(AUDIT.contextualAnchor.anchor, 'recovery');
});

// ---------------------------------------------------------------------------
// 7. Stale pins updated across the help tests; prior snapshot kept as history
// ---------------------------------------------------------------------------

test('SW-500 stale pins — help tests now pin 931/893/38 or accept 930–931 / 892–893, and only the labelled w487 prior-history assertion keeps 928/891/37', () => {
  const readTest = (name) => readFileSync(join(TEST_DIR, name), 'utf8');

  const remaining = readTest('v10-help-hooks-remaining.test.js');
  for (const needle of [
    "assert.equal(after.worker, 'w494-help-inventory-refresh')",
    "assert.equal(after.task, 'SW-494 / H08 (refresh of SW-388 H04/H08 inventory)')",
    "assert.equal(after.baseCommit, '45713ed2')",
    'assert.ok(c.totalControls >= 930 && c.totalControls <= 931',
    'assert.ok(c.withHelpHook >= 892 && c.withHelpHook <= 893',
    "assert.equal(c.missingHelpHooks, 38",
    'after.helpUi.questionMarkTriggerCount === 97 || after.helpUi.questionMarkTriggerCount === 98',
    '/^data-v7ph-project$/',
  ]) assert.ok(remaining.includes(needle), `remaining-hooks test pins: ${needle}`);

  const expansion = readTest('v10-help-hooks-expansion.test.js');
  assert.ok(expansion.includes("assert.equal(after.worker, 'w494-help-inventory-refresh')"));
  assert.ok(expansion.includes("assert.equal(after.task, 'SW-494 / H08 (refresh of SW-388 H04/H08 inventory)')"));

  const h05 = readTest('v10-h05-accessibility-audit.test.js');
  assert.ok(h05.includes('w303 !== null && w303.totalControls === 931 && w303.withHelpHook === 893 && w303.missingHelpHooks === 38 && w303.helpHookCoveragePercent === 95.92'));
  assert.ok(h05.includes('(SW-494: 893 / 931 controls, 95.92%'));

  const anchor = readTest('v10-help-new-ui-anchors-audit.test.js');
  for (const needle of [
    "assert.equal(HOOK_SPECS_EXPANDED.length, 261",
    "assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 261",
    "assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 58",
    "assert.deepEqual([c.totalControls, c.withHelpHook, c.missingHelpHooks], [931, 893, 38])",
    "assert.equal(c.helpHookCoveragePercent, 95.92)",
    "assert.equal(COMMITTED_INVENTORY.helpUi.questionMarkTriggerCount, 98)",
    "assert.equal(AUDIT_EVIDENCE.inventory.freshness.committedIsStale, false)",
  ]) assert.ok(anchor.includes(needle), `new-ui-anchors test pins: ${needle}`);

  const inventoryTest = readTest('v10-h08-help-ui-inventory.test.js');
  for (const needle of [
    "worker: 'w494-help-inventory-refresh'",
    "task: 'SW-494 / H08 (refresh of SW-388 H04/H08 inventory)'",
    "baseCommit: '45713ed2'",
    "worktree: '.worktrees/worker-494-help-inventory-refresh'",
  ]) assert.ok(inventoryTest.includes(needle), `inventory harness metadata pin: ${needle}`);

  // No active count assertion still expects the old 925/888/928/891/37/96.00
  // snapshot. Whitelist only the prior-history assertion in the w487 audit
  // (it asserts priorLiveRerunAt487Base, labelled as superseded history).
  const countPinFiles = [
    'v10-h05-accessibility-audit.test.js',
    'v10-h08-help-ui-inventory.test.js',
    'v10-help-hooks-expansion.test.js',
    'v10-help-hooks-remaining.test.js',
    'v10-help-new-ui-anchors-audit.test.js',
  ];
  const stale = [];
  for (const name of countPinFiles) {
    const lines = readTest(name).split('\n');
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
      if (!/\bassert(?:\.|ions?)|\bcheck\(/.test(line)) return;
      const historyAssertion = name === 'v10-help-new-ui-anchors-audit.test.js' && /\bprior\./.test(line);
      if (historyAssertion) return;
      if (/\b(?:925|888|928|891)\b/.test(line) || /\bassert[^;]*\b(?:37|96\.00|96\.01)\b/.test(line)) {
        stale.push(`${name}:${index + 1}: ${line.trim().slice(0, 180)}`);
      }
    });
  }
  assert.deepEqual(stale, [], 'no stale current-count assertions remain');

  // The only old-count assertions left are the explicitly labelled prior snapshot.
  const anchorLines = anchor.split('\n').filter((line) => /\bassert[^;]*\b(?:928|891|37|96\.01)\b/.test(line));
  assert.equal(anchorLines.length, 2);
  assert.ok(anchorLines.every((line) => /\bprior\./.test(line)));
  assert.equal(AUDIT.inventory.priorLiveRerunAt487Base.totalControls, 928);
  assert.equal(AUDIT.inventory.priorLiveRerunAt487Base.withHelpHook, 891);
  assert.equal(AUDIT.inventory.priorLiveRerunAt487Base.missingHelpHooks, 37);
  assert.equal(AUDIT.inventory.freshness.committedIsStale, false);
  assert.ok(readFileSync(AUDIT_DOC_PATH, 'utf8').includes('RESOLVED — SW-494 refresh'));
  assert.ok(readFileSync(AUDIT_DOC_PATH, 'utf8').includes('931 / 893 / 38 (95.92%, RED)'));
});

// ---------------------------------------------------------------------------
// 8. Validation evidence + SW-500-F1 finding
// ---------------------------------------------------------------------------

test('SW-500-F1 — fixed by SW-507: the inventory doc now points at inventory.surfaces[].missingHelpHooks, not the absent counts.missingBySurface', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(INVENTORY.counts, 'missingBySurface'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(INVENTORY.inventory.coverage, 'missingBySurface'), false);
  assert.ok(Array.isArray(INVENTORY.counts.missingHelpHookSurfaceIds));

  const inventoryDoc = readFileSync(INVENTORY_DOC_PATH, 'utf8');
  const line = inventoryDoc.split('\n').find((entry) => entry.includes('counts.missingHelpHookSurfaceIds'));
  assert.ok(line, 'the doc still lists the missing-surface ids');
  assert.match(line, /counts\.missingHelpHookSurfaceIds/);
  assert.match(line, /inventory\.surfaces\[\]\.missingHelpHooks/, 'the fixed sentence names the real per-surface field');
  assert.equal(inventoryDoc.includes('counts.missingBySurface'), false, 'the absent counts.missingBySurface reference is gone');

  // The values exist (derivable) on inventory.surfaces[].missingHelpHooks; the
  // w487 audit evidence separately carries a derived missingBySurface map.
  const perSurface = Object.fromEntries(
    INVENTORY.inventory.surfaces.filter((surface) => surface.missingHelpHooks > 0)
      .map((surface) => [surface.surfaceId, surface.missingHelpHooks])
  );
  assert.deepEqual(perSurface, MISSING_BY_SURFACE_EXPECTED);
  assert.equal(AUDIT.inventory.currentLiveRerun.missingBySurface['settings:appearance'], 10);
  assert.equal(AUDIT.inventory.currentLiveRerun.missingBySurface['settings:v7-controls'], 1);
  assert.equal(Object.values(AUDIT.inventory.currentLiveRerun.missingBySurface).reduce((sum, n) => sum + n, 0), 38);

  const finding = VALIDATION.findings.find((entry) => entry.id === 'SW-500-F1');
  assert.ok(finding, 'SW-500-F1 is recorded in the validation evidence');
  assert.equal(finding.severity, 'Low');
  assert.equal(finding.status, 'FIXED_BY_SW-507');
  assert.equal(finding.category, 'documentation-accuracy');
  assert.match(finding.title, /counts\.missingBySurface/);
  assert.match(finding.detail, /counts\.missingBySurface/);
  assert.equal(finding.impact, 'none — counts and gate status unchanged');
  assert.equal(finding.fixedBy, 'w507-h08-validation-pins');
  assert.equal(finding.fixTask, 'SW-507 / H08 / R05');
  assert.match(finding.resolution, /inventory\.surfaces\[\]\.missingHelpHooks/);
  assert.equal(finding.resolutionRef, 'docs/implementation/workstreams/v10-h08-help-ui-inventory.md:35');

  // Every doc/evidence claim that does exist is reproduced and the aggregate
  // numbers are unaffected: recompute the authoritative per-surface sums.
  assert.equal(Object.values(perSurface).reduce((sum, n) => sum + n, 0), 38);
  assert.equal(INVENTORY.counts.missingHelpHooks, 38);
  assert.equal(INVENTORY.counts.status, 'RED');

  // Scope guard: the finding fix is doc-only; no source/help edits by this task.
  assert.deepEqual(VALIDATION.scope.sourceEdits, []);
  assert.equal(VALIDATION.scope.newFilesOnly, true);
});

test('SW-500 validation evidence — hashes, reproduced counts, static pins, live rerun and limits are recorded consistently', () => {
  assert.equal(VALIDATION.schema, 'shall.evidence.v1');
  assert.equal(VALIDATION.id, 'v7-help-h08-inventory-validation-2026-12-23');
  assert.equal(VALIDATION.kind, 'v7-help-h08-inventory-validation');
  assert.equal(VALIDATION.worker, 'w500-h08-inventory-audit');
  assert.equal(VALIDATION.branch, 'swarm/v7-help-h08-inventory-validation');
  assert.equal(VALIDATION.worktree, '.worktrees/worker-500-h08-inventory-audit');
  assert.equal(VALIDATION.ok, true);
  assert.equal(VALIDATION.verdict.countsReproduced, true);
  assert.equal(VALIDATION.verdict.releaseGoClaimed, false);
  assert.equal(VALIDATION.verdict.selfReviewed, false);
  assert.deepEqual(VALIDATION.recomputedCounts, INVENTORY.counts);
  assert.deepEqual(VALIDATION.missing.bySurface, MISSING_BY_SURFACE_EXPECTED);
  assert.equal(VALIDATION.missing.total, 38);
  assert.equal(VALIDATION.missing.newOnly, 'data-v7ph-project');
  assert.equal(VALIDATION.missing.other37UnchangedFromW487, true);
  assert.deepEqual({
    originalHookSpecs: VALIDATION.staticHookTable.originalHookSpecs,
    originalDistinctHelpIds: VALIDATION.staticHookTable.originalDistinctHelpIds,
    expandedHookSpecs: VALIDATION.staticHookTable.expandedHookSpecs,
    uniqueExpandedSelectors: VALIDATION.staticHookTable.uniqueExpandedSelectors,
    expandedTriggerSpecs: VALIDATION.staticHookTable.expandedTriggerSpecs,
    expandedDistinctHelpIds: VALIDATION.staticHookTable.expandedDistinctHelpIds,
  }, {
    originalHookSpecs: 18,
    originalDistinctHelpIds: 15,
    expandedHookSpecs: 261,
    uniqueExpandedSelectors: 261,
    expandedTriggerSpecs: 58,
    expandedDistinctHelpIds: 117,
  });
  assert.equal(VALIDATION.triggers.questionMarkHelpTriggers, 98);
  assert.equal(VALIDATION.triggers.newUiQuestionMarkTriggers, 0);
  assert.equal(VALIDATION.helpReview.reviewed, false);
  assert.equal(VALIDATION.helpReview.criticalSafetyArticles, 18);
  assert.equal(VALIDATION.helpReview.criticalWithIndependentReview, 0);
  assert.equal(VALIDATION.helpReview.coverageOk, false);
  assert.equal(VALIDATION.helpReview.coverageFailures, 18);
  assert.equal(VALIDATION.helpReview.benchmarkReviewed, false);
  assert.equal(VALIDATION.helpReview.releaseReady, false);
  assert.equal(VALIDATION.helpReview.selfReviewedByThisValidation, false);
  assert.equal(VALIDATION.helpReview.version, '1.4.0');
  assert.equal(VALIDATION.helpReview.articles, 26);
  assert.equal(VALIDATION.helpReview.pendingArticles, 26);
  // SW-516 added 3 dedicated EN+AR articles after the w500 absence snapshot, so
  // the evidence now records the positive v1.4.0 content state (w522 re-pin).
  assert.equal(VALIDATION.newUiHelpContent.dedicatedEntriesForReleaseProvenanceOrContextQualityOrProjectHealth, 3);
  assert.equal(VALIDATION.newUiHelpContent.helpSourceMentionsNewUi, true);
  assert.deepEqual(VALIDATION.newUiHelpContent.dedicatedArticleIds, ['release-provenance', 'context-quality', 'project-health']);
  assert.equal(VALIDATION.newUiHelpContent.articleSectionsDocumentingNewUi, 36);
  assert.deepEqual(VALIDATION.newUiHelpContent.articleSectionsDocumentingNewUiPerLocale, { en: 18, ar: 18 });
  assert.equal(VALIDATION.newUiHelpContent.searchProvenanceTotal, 3);
  assert.equal(VALIDATION.newUiHelpContent.searchContextQualityTermMatchesOnly, 10);
  assert.equal(VALIDATION.newUiHelpContent.searchProjectHealthTermMatchesOnly, 14);
  assert.deepEqual(VALIDATION.newUiHelpContent.termsAbsentFromWholeHelpJson, ['review interval', 'v7cq', 'v7release', 'v7ph']);
  assert.equal(VALIDATION.verdict.newUiHelpContentAbsent, false, 'the w500 absence flag is flipped to the positive w516 state');
  assert.equal(VALIDATION.stalePins.currentCountAssertionsRemainingStale, 0);
  assert.equal(VALIDATION.stalePins.priorHistoryRetained, true);

  // Pinned input hashes are recomputed here (not trusted from the JSON).
  // SW-522 re-pinned all seven recorded byte pins to the current actual files:
  // v3-client.js after w515 (fd841b17...) and docs/help/shall-help.v1.json after
  // w516 (v1.4.0, b86a0bc1...). The w507 pinRefresh block stays the historical
  // w507 snapshot; pinRefreshFinal.inputs holds the current actual values.
  const pinnedInputsByPath = [
    ['apps/local-runtime/src/v3-client.js', 'v3ClientSha256'],
    ['docs/help/shall-help.v1.json', 'helpSourceSha256'],
    ['reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json', 'h08InventorySha256'],
    ['reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json', 'w487AuditEvidenceSha256'],
    ['docs/implementation/workstreams/v7-help-h08-inventory-refresh.md', 'h08RefreshDocSha256'],
    ['docs/implementation/workstreams/v10-h08-help-ui-inventory.md', 'h08InventoryDocSha256'],
    ['docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md', 'w487AuditDocSha256'],
  ];
  assert.deepEqual(VALIDATION.pinRefresh.inputs.map((input) => input.path), pinnedInputsByPath.map(([rel]) => rel));
  assert.deepEqual(VALIDATION.pinRefreshFinal.inputs.map((input) => input.path), pinnedInputsByPath.map(([rel]) => rel));
  for (const [rel, key] of pinnedInputsByPath) {
    const actual = sha256(readFileSync(join(REPO_ROOT, rel)));
    assert.equal(VALIDATION.pinnedInputs[key], actual, `${key} equals the current actual sha256 of ${rel}`);
    assert.equal(
      VALIDATION.pinRefreshFinal.inputs.find((input) => input.path === rel).sha256,
      actual,
      `pinRefreshFinal.inputs sha256 equals the current actual of ${rel}`
    );
  }
  // The w507 snapshot stays historical: v3-client 6ca115a9... and help source
  // v1.3.0 18287b96... (the frozen w487 AUDIT pin) were its current values.
  assert.equal(
    VALIDATION.pinRefresh.inputs.find((input) => input.path === 'apps/local-runtime/src/v3-client.js').sha256,
    '6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf',
    'w507 pinRefresh keeps the historical 6ca115a9 v3-client pin'
  );
  assert.equal(
    VALIDATION.pinRefresh.inputs.find((input) => input.path === 'docs/help/shall-help.v1.json').sha256,
    '18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753',
    'w507 pinRefresh keeps the historical v1.3.0 help source pin'
  );
  assert.equal(VALIDATION.pinnedInputs.helpSourceVersion, '1.4.0');
  assert.equal(VALIDATION.pinnedInputs.helpSourceReviewed, false);
  assert.equal(VALIDATION.pinnedInputs.helpSourceSourceStatus, 'baseline-authored-unreviewed');

  // Cross-pin: the w487 audit evidence keeps its historical v3-client pin;
  // w499 (low UI cleanup only) and then w504 (Project Health UI status/severity
  // honesty, W491-O1) changed v3-client after that snapshot, so SW-507
  // re-pinned VALIDATION; w515 (W509-O1/O2 counters) then moved it again and
  // SW-522 finally re-pinned VALIDATION without rewriting AUDIT.
  assert.equal(AUDIT.pinnedInputs.v3ClientSha256, '394c596939a1ae00c516dddc2cf356363eed21fb5d7d6dc6a325119c45787244');
  assert.notEqual(VALIDATION.pinnedInputs.v3ClientSha256, AUDIT.pinnedInputs.v3ClientSha256, 'w499 + w504 changed v3-client after the w487 audit snapshot');
  assert.equal(VALIDATION.pinRefresh.v3Client.beforeSha256, AUDIT.pinnedInputs.v3ClientSha256);
  assert.equal(VALIDATION.pinRefresh.v3Client.afterSha256, '6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf');
  assert.equal(VALIDATION.pinRefresh.v3Client.changedBy, 'w499 low UI cleanup + w504 Project Health UI status/severity honesty');
  assert.deepEqual(VALIDATION.pinRefresh.v3Client.commits.map((entry) => entry.worker), ['w499', 'w504']);
  assert.equal(VALIDATION.pinRefresh.v3Client.commits[0].sha256, 'dc12b5ccfe1eab34590c42709b9c4ae73d634d965e31ea2d594eb7f4ebafa912');
  assert.equal(VALIDATION.pinRefresh.v3Client.commits[1].commit, '14cd727afd21c6913c241f3b404568e4f70b79ef');
  assert.equal(VALIDATION.pinRefresh.v3Client.commits[1].merge, '112b62b931a20c303958bdc567c01dac8eef2189');
  assert.equal(VALIDATION.pinRefresh.v3Client.commits[1].sha256, '6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf');
  assert.equal(VALIDATION.pinRefresh.v3Client.commit, '14cd727afd21c6913c241f3b404568e4f70b79ef');
  assert.equal(VALIDATION.pinRefresh.v3Client.merge, '112b62b931a20c303958bdc567c01dac8eef2189');
  assert.equal(VALIDATION.pinRefresh.v3Client.bytes, 2509193);
  assert.match(VALIDATION.pinRefresh.v3Client.summary, /payload|KPI|Project Health/i);
  assert.match(VALIDATION.pinRefresh.v3Client.note, /No DOM controls|no hook/i);
  assert.equal(VALIDATION.pinRefresh.countsUnchanged, true);
  assert.equal(VALIDATION.pinRefresh.hookTableUnchanged, true);
  assert.equal(VALIDATION.pinRefresh.sw500F1Fixed, true);
  assert.equal(VALIDATION.headDelta.v3ClientHashStillMatchesW487Pin, false);
  assert.deepEqual(VALIDATION.headDelta.fiveRenderedClientFilesChangedSinceInventoryBase, ['apps/local-runtime/src/v3-client.js']);
  assert.match(VALIDATION.headDelta.v3ClientChangedBy, /w499/);
  assert.match(VALIDATION.headDelta.v3ClientChangedBy, /w504/);

  // SW-522 final pin refresh: w515 + w516 moved the two inputs, w522 re-pinned
  // them to the current actual values and recorded the w516 content state.
  const final = VALIDATION.pinRefreshFinal;
  assert.equal(final.by, 'w522-h08-pins-final');
  assert.equal(final.task, 'SW-522 / H08 / R05');
  assert.equal(final.branch, 'swarm/v7-help-h08-validation-pins-final');
  assert.equal(final.worktree, '.worktrees/worker-522-h08-pins');
  assert.equal(final.baseCommit, '1577f60012a590d34d945a07d9b9296b9cf9a4f2');
  assert.deepEqual(final.changedPins, ['v3ClientSha256', 'helpSourceSha256']);
  assert.equal(final.countsUnchanged, true);
  assert.equal(final.hookTableUnchanged, true);
  assert.equal(final.helpReviewStateUnchanged, true);
  assert.equal(final.noSourceOrHelpContentEdit, true);
  assert.equal(final.v3Client.beforeSha256, VALIDATION.pinRefresh.v3Client.afterSha256);
  assert.equal(final.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256);
  assert.equal(final.v3Client.afterSha256, 'fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74');
  assert.equal(final.v3Client.commit, 'bd70f7da62524a0aa84464d2e634592632faf067');
  assert.equal(final.v3Client.merge, 'f2393abcf345fb5524aec1ea82128182fd6526ff');
  assert.equal(final.v3Client.bytes, 2513670);
  assert.match(final.v3Client.changedBy, /w515/);
  assert.match(final.v3Client.summary, /counter|freshness/i);
  assert.match(final.v3Client.note, /No DOM controls|no hook/i);
  assert.equal(final.helpSource.beforeSha256, AUDIT.pinnedInputs.helpSourceSha256, 'w507 help source pin equals the w487 audit snapshot');
  assert.equal(final.helpSource.afterSha256, VALIDATION.pinnedInputs.helpSourceSha256);
  assert.equal(final.helpSource.afterSha256, 'b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a');
  assert.equal(final.helpSource.version, '1.4.0');
  assert.equal(final.helpSource.beforeVersion, '1.3.0');
  assert.equal(final.helpSource.bytes, 454661);
  assert.equal(final.helpSource.articles, 26);
  assert.equal(final.helpSource.articlesBefore, 23);
  assert.deepEqual(final.helpSource.newArticles, ['release-provenance', 'context-quality', 'project-health']);
  assert.equal(final.helpSource.commit, '872b8e9e743c470f96c28521930917cdf2a9f930');
  assert.equal(final.helpSource.merge, '1577f60012a590d34d945a07d9b9296b9cf9a4f2');
  assert.match(final.helpSource.changedBy, /w516/);
  assert.equal(final.sw487F1AddressedByW516ContentOnly, true);
  assert.equal(final.sw487F2StillOpen, true);
  assert.equal(final.historicalPins.w500.helpSourceSha256, '18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753');
  assert.equal(final.historicalPins.w500.helpSourceVersion, '1.3.0');
  assert.equal(final.historicalPins.w507.v3ClientSha256, '6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf');
  // The archived w487 AUDIT help-source pin is historical and now differs from
  // the current v1.4.0 source; the w507 pinRefresh snapshot still equals AUDIT.
  assert.equal(AUDIT.pinnedInputs.helpSourceSha256, '18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753');
  assert.notEqual(VALIDATION.pinnedInputs.helpSourceSha256, AUDIT.pinnedInputs.helpSourceSha256, 'SW-516 changed the help source to v1.4.0 after the w487 audit snapshot');
  assert.equal(VALIDATION.pinnedInputs.h08InventorySha256, AUDIT.pinnedInputs.committedInventorySha256, 'inventory hash equals the refreshed w487 pin');
  assert.equal(AUDIT.pinnedInputs.helpSourceReviewed, false);
  assert.equal(AUDIT.pinnedInputs.helpSourceSourceStatus, 'baseline-authored-unreviewed');

  // Live rerun was actually recorded (temp output only; tracked file unchanged).
  assert.equal(VALIDATION.liveRerun.performed, true);
  assert.equal(VALIDATION.liveRerun.exitCode, 0);
  assert.equal(VALIDATION.liveRerun.countsEqual, true);
  assert.equal(VALIDATION.liveRerun.surfacesEqual, true);
  assert.equal(VALIDATION.liveRerun.negativeControlEqual, true);
  assert.equal(VALIDATION.liveRerun.classificationVectorEqual, true);
  assert.equal(VALIDATION.liveRerun.trackedEvidenceUnchanged, true);
  assert.equal(VALIDATION.liveRerun.trackedEvidenceShaBefore, INVENTORY_HASH);
  assert.equal(VALIDATION.liveRerun.trackedEvidenceShaAfter, INVENTORY_HASH);
  assert.deepEqual(VALIDATION.liveRerun.counts, INVENTORY.counts);
  assert.equal(VALIDATION.liveRerun.tempEvidenceCommitted, false);
  assert.equal(VALIDATION.liveRerun.screenshots, 0);
  assert.equal(VALIDATION.liveRerun.tests.pass, 2);
  assert.equal(VALIDATION.liveRerun.tests.fail, 0);

  assert.equal(VALIDATION.findings.length, 1);
  assert.equal(VALIDATION.findings[0].id, 'SW-500-F1');
  assert.ok(Array.isArray(VALIDATION.limits) && VALIDATION.limits.length >= 6);
  assert.ok(VALIDATION.limits.some((limit) => /headless/i.test(limit)));
  assert.ok(VALIDATION.limits.some((limit) => /loaded-state|loaded state|explicit owner click/i.test(limit)));
  assert.equal(VALIDATION.evidenceLabel.includes('NO_SOURCE_EDIT'), true);
});

// ---------------------------------------------------------------------------
// 9. Opt-in live rerun at HEAD (writes only a TEMP evidence file)
// ---------------------------------------------------------------------------

const LIVE_RERUN = process.env.SHALL_H08_INVENTORY_VALIDATION_LIVE === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '/tmp/w47-pw/node_modules/playwright-core';
const SKIP_LIVE = !LIVE_RERUN
  ? 'opt-in SW-500 live rerun: set SHALL_H08_INVENTORY_VALIDATION_LIVE=1 (uses the existing v10-h08 inventory harness; temp evidence only)'
  : false;

test('SW-500 live (opt-in) — real Chromium rerun of the unmodified harness at HEAD to a TEMP evidence path reproduces 931/893/38 within the documented ±1 Git-plugin fixture variance and never overwrites the tracked evidence', { skip: SKIP_LIVE }, () => {
  const before = sha256(readFileSync(INVENTORY_PATH));
  const tempDir = mkdtempSync(join(tmpdir(), 'shall-w500-h08-validation-'));
  const tempEvidence = join(tempDir, 'h08-live-evidence.json');
  try {
    assert.notEqual(resolve(tempEvidence), resolve(INVENTORY_PATH), 'the temp evidence path is not the tracked evidence path');
    // Running `node --test` from inside a node:test worker would otherwise be
    // detected as a recursive run and silently skipped (exit 0, no evidence).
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
    // Documented ±1 Git-plugin fixture variance (w494 handoff §3 limit; w500
    // handoff §4): the same code can report Git as "Unavailable for this
    // connection" (disabled grant-help primary + one more grant help trigger)
    // or as "Retry health check" (diagnostics.check help, enabled). That moves
    // totalControls/withHelpHook/consequential/disabled/? by at most 1 in
    // view:plugins:discover only. Missing stays 38 and every other surface and
    // non-variable row must match the committed snapshot exactly.
    const d = live.counts.totalControls - INVENTORY.counts.totalControls;
    assert.ok([-1, 0, 1].includes(d), `live total ${live.counts.totalControls} is within the documented ±1 fixture variance of 931`);
    assert.equal(live.counts.missingHelpHooks, 38, 'live missing hooks stay 38 in every fixture variant');
    assert.equal(live.counts.withHelpHook, live.counts.totalControls - 38, 'live withHelpHook = totalControls - 38');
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
    assert.ok(liveDiscover && committedDiscover, 'view:plugins:discover exists in both snapshots');
    for (const key of ['controlCount', 'withHelpHook', 'consequential', 'disabled']) {
      assert.equal(liveDiscover[key], committedDiscover[key] + d, `view:plugins:discover ${key} moves by the same ±1 fixture delta`);
    }
    assert.equal(liveDiscover.missingHelpHooks, 0);

    const liveTotal = live.counts.totalControls;
    assert.equal(live.negativeControl.baseline.total, liveTotal);
    assert.equal(live.negativeControl.baseline.withHelpHook, live.counts.withHelpHook);
    assert.equal(live.negativeControl.baseline.missingHelpHooks, 38);
    assert.equal(live.negativeControl.baseline.status, 'RED');
    assert.equal(live.negativeControl.oneSyntheticHook.total, liveTotal);
    assert.equal(live.negativeControl.oneSyntheticHook.withHelpHook, live.counts.withHelpHook + 1);
    assert.equal(live.negativeControl.oneSyntheticHook.missingHelpHooks, 37);
    assert.equal(live.negativeControl.oneSyntheticHook.status, 'RED');
    assert.equal(live.negativeControl.allSyntheticHooks.total, liveTotal);
    assert.equal(live.negativeControl.allSyntheticHooks.withHelpHook, liveTotal);
    assert.equal(live.negativeControl.allSyntheticHooks.missingHelpHooks, 0);
    assert.equal(live.negativeControl.allSyntheticHooks.status, 'GREEN');
    assert.equal(live.negativeControl.baselineRedToGreenOnAuthorityChange, true);

    assert.equal(live.inventory.items.length, liveTotal);
    assert.equal(live.helpUi.questionMarkTriggerCount, INVENTORY.helpUi.questionMarkTriggerCount + d, '? triggers follow the same ±1 fixture row');
    assert.equal(live.helpUi.dataHelpIdElementsInFinalDom, 384);
    assert.equal(live.helpUi.ariaDescribedByControls, 9);
    assert.equal(live.helpUi.ariaDescribedByHelpControls, 0);
    assert.equal(live.status ?? live.counts.status, 'RED');
    assert.equal(live.screenshots.length, 0);
    assert.equal(live.diagnostics.pageErrors.length, 0);
    assert.equal(live.diagnostics.unexpectedHttpErrors.length, 0);
    // The hook/class vector must match exactly as a multiset outside the
    // documented Git-plugin fixture rows (fixture nonces and the plugin-health
    // Available/Unavailable split labels may differ).
    const vector = (rows) => rows.map((item) => [item.surfaceId, item.role, item.tag, item.helpId, item.helpHookKind, item.helpHookVia, item.consequential, item.disabled].join('|')).sort();
    const stableItems = (rows) => rows.filter((item) => !isGitPluginVarianceRow(item));
    assert.deepEqual(vector(stableItems(live.inventory.items)), vector(stableItems(ITEMS)), 'per-row hook/class vector equal as a multiset outside the documented Git-plugin fixture rows');
    assert.equal(sha256(readFileSync(INVENTORY_PATH)), before, 'the tracked H08 evidence was not overwritten');
    assert.equal(before, INVENTORY_HASH);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
