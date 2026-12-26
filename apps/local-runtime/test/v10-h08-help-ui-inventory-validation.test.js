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
//   * SW-599 batch-reconciled the CURRENT validation to the w596 snapshot after
//     the v1.4.2 Workspace-tree / rich-response / Steer / isolated-restore hook
//     wiring: 975 controls / 937 hooked / 38 missing / 96.10% RED, 119 ? triggers,
//     307 expanded specs / 307 unique selectors / 84 triggers / 133 helpIds.
//     pinRefreshW599 records the moved v3-client + H08 inventory pins; the
//     w487/w522/w527/w534/w538/w551/w588 pin blocks stay frozen history.
//   * SW-614 synced the embedded contextual help to v1.4.3 (62 pure helpIds),
//     wired the Account security card + dialog actions and re-ran the live H08
//     Chromium inventory: 995 controls / 957 hooked / 38 missing / 96.18% RED,
//     128 ? triggers. The account-security card (11 controls) and the three
//     enabled confirmation dialogs (3 controls each) are now enumerated; the
//     withdraw dialog is skipped honestly because the action starts disabled.
//     pinRefreshW614 records the moved v3-client + H08 inventory pins; every
//     earlier pin block stays frozen history.
//
//   * SW-678 batch-refreshed the current v3-client pin after the integrated
//     local-first UX wave (w664/w665/w666/w667/w668/w671/w675/w677/w679): 33514
//     lines / 2847346 bytes / c6b45e87…. The sealed helpSourceSha256 snapshot
//     pin stays historical; live help source stays 624421 B / b424d19d… and the
//     H08 inventory, counts, hook table and RED review state are unchanged.
//
//   * SW-678 final re-pin at e144ba03 (w685 mobile polish): v3-client moves to
//     33520 lines / 2847906 bytes / 7a472df9…; Help source, H08 inventory,
//     counts, hook table and RED review state unchanged.
//
//   * SW-678 Help UI scope re-pin at 8eb2ade0 (w695): v3-client moves to
//     33786 lines / 2864743 bytes / 7e311674…; Help source, H08 inventory,
//     counts, hook table and RED review state unchanged.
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
  'settings:v7-controls': 1,
  'settings:canonical-index': 3,
  'settings:canonical-registry': 1,
  'dialog:account-menu': 1,
  'view:remote': 4,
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
  'data-v7qe-refresh',
  'id=v3-collapse',
  'id=v3-font-scale',
  'id=v3-mode-select',
  'id=v3-new-pairing',
  'id=v3-pair-profile',
  'id=v3-palette-open',
  'id=v3-panel-toggle',
  'id=v3-relay-base',
  'id=v3-save-relay',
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
// 1. Counts independently re-derived from the 995 raw rows
// ---------------------------------------------------------------------------

test('SW-627 counts — independent recomputation of the 1039 raw items reproduces 1039/997/42, 95.96% RED, 79 surfaces and 164 ? triggers', () => {
  assert.equal(INVENTORY.schema, 'shall.evidence.v1');
  assert.equal(INVENTORY.id, 'v10-h08-help-ui-inventory-2026-12-23');
  assert.equal(INVENTORY.kind, 'v10-h08-help-ui-inventory');
  assert.equal(INVENTORY.worker, 'w627-pwr-live-help-pins');
  assert.equal(INVENTORY.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation');
  assert.equal(INVENTORY.branch, 'swarm/v10-pwr-help-live-hooks-final-pins');
  assert.equal(INVENTORY.baseCommit, '5f847405');
  assert.equal(INVENTORY.worktree, '.worktrees/worker-627-pwr-live-help-pins');
  assert.deepEqual(INVENTORY.timeline, { treeId: 'tree-5b69afa374319480', tasks: ['SW-627', 'PWR-10', 'H08', 'H04'] });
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
  assert.equal(ITEMS.length, 1039);
  assert.equal(INVENTORY.inventory.surfaceCount, 79);
  assert.equal(INVENTORY.inventory.surfaces.length, 79);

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
  assert.equal(withHelpHook, 997);
  assert.equal(missing.length, 42);
  assert.equal(Number(((withHelpHook / ITEMS.length) * 100).toFixed(2)), 95.96);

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
    totalControls: 1039,
    withHelpHook: 997,
    missingHelpHooks: 42,
    helpHookCoveragePercent: 95.96,
    helpHookKinds: { dataHelpId: 997, ariaDescribedByToHelp: 0 },
    surfacesWithControls: 78,
    surfacesWithAnyHelpHook: 74,
    surfacesAllMissing: allMissing,
    missingHelpHookSurfaceIds: missingSurfaceIds,
    consequential,
    disabled,
    ok: false,
    status: 'RED',
  });
  assert.equal(surfaceIds.length, 78, '78 surfaces have >=1 rendered control');
  assert.equal(surfacesWithAnyHelpHook, 74);
  assert.equal(surfaceIds.length + 1, INVENTORY.inventory.surfaces.length, '79 enumerated = 78 with controls + one empty surface');
  assert.deepEqual(allMissing, ['settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:canonical-registry']);
  assert.deepEqual(INVENTORY.counts, INVENTORY.inventory.coverage);
  assert.equal(consequential, 179);
  assert.equal(disabled, 20);

  const labelTriggers = ITEMS.filter((item) =>
    QUESTION_MARK_TRIGGER_RE.test(normalize(item.label))
    || QUESTION_MARK_TRIGGER_RE.test(normalize(item.ariaLabel))
    || QUESTION_MARK_TRIGGER_RE.test(normalize(item.title)));
  const actionTriggers = ITEMS.filter((item) => String(item.action || '').startsWith('data-help-trigger='));
  assert.equal(labelTriggers.length, 164);
  assert.equal(actionTriggers.length, 164);
  assert.deepEqual(new Set(labelTriggers), new Set(actionTriggers), 'label-based and action-based ? trigger sets are the same records');
  assert.equal(new Set(actionTriggers.map((item) => item.action)).size, 71);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 164);
  assert.equal(INVENTORY.helpUi.questionMarkHelpTriggers.length, 164);
  assert.equal(actionTriggers.filter((item) => String(item.action).startsWith('data-help-trigger=ui.v7.')).length, 5, 'exactly the 5 new-UI ? triggers were added');

  assert.equal(ITEMS.filter((item) => (item.ariaDescribedBy || []).length > 0).length, 18);
  assert.equal(ITEMS.filter((item) => item.helpHookKind === 'aria-describedby').length, 0);
  assert.deepEqual(
    [INVENTORY.helpUi.dataHelpIdControls, INVENTORY.helpUi.ariaDescribedByControls, INVENTORY.helpUi.ariaDescribedByHelpControls, INVENTORY.helpUi.dataHelpIdElementsInFinalDom],
    [997, 18, 0, 443]
  );
  assert.equal(INVENTORY.checks.visibleControlCount, 1039);
  assert.equal(INVENTORY.checks.renderedDisabledControlCount, 20);
  assert.equal(INVENTORY.checks.renderedConsequentialControlCount, 179);
  assert.equal(INVENTORY.checks.questionMarkHelpTriggerCount, 164);
  assert.equal(INVENTORY.checks.dataHelpIdElementsInFinalDom, 443);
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
  assert.deepEqual(INVENTORY.negativeControl.baseline, { total: 1039, withHelpHook: 997, missingHelpHooks: 42, status: 'RED' });
  assert.deepEqual(INVENTORY.negativeControl.oneSyntheticHook, { total: 1039, withHelpHook: 998, missingHelpHooks: 41, status: 'RED' });
  assert.deepEqual(INVENTORY.negativeControl.allSyntheticHooks, { total: 1039, withHelpHook: 1039, missingHelpHooks: 0, status: 'GREEN' });
  assert.equal(INVENTORY.negativeControl.baselineRedToGreenOnAuthorityChange, true);
  assert.ok(INVENTORY.limits.some((line) => /SW-527 refresh/.test(line)), 'the SW-527 refresh limit is recorded');
  assert.ok(INVENTORY.limits.some((line) => /SW-596 refresh/.test(line)), 'the SW-596 refresh limit is recorded');
  assert.ok(INVENTORY.limits.some((line) => /SW-614 refresh/.test(line)), 'the SW-614 refresh limit is recorded');
  assert.ok(INVENTORY.limits.some((line) => /SW-627 refresh/.test(line)), 'the SW-627 refresh limit is recorded');

  // SW-614 account-security surfaces: the card is fully hooked (11/11) and the
  // three enabled confirmation dialogs are 3/3 each (confirm + sibling trigger
  // + cancel). The honest fresh-state-disabled withdraw button is counted and
  // hooked on the card; its dialog is not reachable without mutating consent.
  const accountSurface = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:account-security');
  assert.deepEqual([accountSurface.controlCount, accountSurface.withHelpHook, accountSurface.missingHelpHooks], [11, 11, 0]);
  for (const slug of ['grant-consent', 'revoke', 'delete']) {
    const row = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === `dialog:account-security-${slug}`);
    assert.ok(row, `account-security dialog surface ${slug} enumerated`);
    assert.deepEqual([row.controlCount, row.withHelpHook, row.missingHelpHooks], [3, 3, 0]);
  }
  for (const item of ITEMS.filter((entry) => entry.surfaceId === 'settings:account-security' || entry.surfaceId.startsWith('dialog:account-security-'))) {
    assert.ok(item.helpId && item.helpId.startsWith('settings.account-security'), `${item.surfaceId} ${item.action} carries a v1.4.3 account-security helpId`);
    assert.equal(item.helpHookKind, 'data-help-id');
  }
  assert.equal(ITEMS.some((item) => item.surfaceId === 'settings:account-security' && item.action === 'data-account-security-action=withdrawConsent' && item.disabled === true), true,
    'withdraw consent is counted as the honest disabled control in the fresh fixture');
});

// ---------------------------------------------------------------------------
// 2. Missing 37 by surface = the prior w487 set (the select is no longer missing)
// ---------------------------------------------------------------------------

test('SW-627 missing — the 42-by-surface table = the prior 37 w487 set + Check QA evidence (data-v7qe-refresh) + 4 pre-existing unhooked legacy remote-view controls; the PWR panel adds no unhooked control', () => {
  const missing = ITEMS.filter((item) => !item.helpHookKind);
  const missingBySurface = {};
  for (const item of missing) missingBySurface[item.surfaceId] = (missingBySurface[item.surfaceId] || 0) + 1;
  assert.deepEqual(missingBySurface, MISSING_BY_SURFACE_EXPECTED);
  assert.equal(Object.values(missingBySurface).reduce((sum, n) => sum + n, 0), 42);
  assert.equal(missingBySurface['settings:v7-controls'], 1, 'settings:v7-controls has exactly one new missing hook');
  assert.equal(missing.find((item) => item.surfaceId === 'settings:v7-controls').action, 'data-v7qe-refresh');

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
    shell: { surfaces: 4, controls: 86, withHelpHook: 81, missingHelpHooks: 5, consequential: 9, disabled: 0 },
    view: { surfaces: 26, controls: 457, withHelpHook: 453, missingHelpHooks: 4, consequential: 52, disabled: 3 },
    settings: { surfaces: 29, controls: 375, withHelpHook: 343, missingHelpHooks: 32, consequential: 74, disabled: 15 },
    dialog: { surfaces: 19, controls: 108, withHelpHook: 107, missingHelpHooks: 1, consequential: 44, disabled: 2 },
    inline: { surfaces: 1, controls: 13, withHelpHook: 13, missingHelpHooks: 0, consequential: 0, disabled: 0 },
  });
  assert.deepEqual(
    [familyTotals.shell.controls + familyTotals.view.controls + familyTotals.settings.controls + familyTotals.dialog.controls + familyTotals.inline.controls,
      familyTotals.shell.withHelpHook + familyTotals.view.withHelpHook + familyTotals.settings.withHelpHook + familyTotals.dialog.withHelpHook + familyTotals.inline.withHelpHook,
      familyTotals.shell.missingHelpHooks + familyTotals.view.missingHelpHooks + familyTotals.settings.missingHelpHooks + familyTotals.dialog.missingHelpHooks + familyTotals.inline.missingHelpHooks],
    [1039, 997, 42]
  );

  // The archived w487 prior snapshot (928/891/37, 97 ?) had exactly the prior 37
  // missing action classes; the w596 snapshot keeps those 37 and adds exactly
  // one new unhooked control (Check QA evidence, data-v7qe-refresh).
  const prior = AUDIT.inventory.priorLiveRerunAt487Base;
  const priorMissingBySurface = { ...MISSING_BY_SURFACE_EXPECTED };
  delete priorMissingBySurface['settings:v7-controls'];
  delete priorMissingBySurface['view:remote'];
  assert.deepEqual([prior.totalControls, prior.withHelpHook, prior.missingHelpHooks, prior.helpHookCoveragePercent, prior.questionMarkTriggerCount], [928, 891, 37, 96.01, 97]);
  assert.deepEqual(prior.missingBySurface, priorMissingBySurface, 'the prior w487 missing-by-surface map is the prior 37 as recorded');
  assert.deepEqual(missing.map((item) => item.action).sort(), EXPECTED_MISSING_ACTIONS);
  assert.equal(missing.some((item) => item.action === 'data-v7ph-project'), false, 'the former 38th missing hook (Project Health select) is now hooked');
  assert.equal(missing.filter((item) => item.disabled).length, 0, 'no disabled control remains unhooked');
  const consequentialMissing = missing.filter((item) => item.consequential);
  assert.equal(consequentialMissing.length, 9);
  assert.equal(INVENTORY.counts.missingHelpHookSurfaceIds.includes('settings:v7-controls'), true);
  assert.equal(ITEMS.filter((item) => item.surfaceId === 'settings:build' && !item.helpHookKind).length, 0, 'settings:build has no missing hook');
  // v7-controls 25 -> 26 controls: the new QA-evidence button is the one gap.
  const v7 = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:v7-controls');
  const build = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:build');
  assert.deepEqual([v7.controlCount, v7.withHelpHook, v7.missingHelpHooks], [26, 25, 1]);
  assert.deepEqual([build.controlCount, build.withHelpHook, build.missingHelpHooks], [3, 3, 0]);
  assert.equal(v7.controlCount - 25, 1, 'one new rendered QA-evidence control landed after the w527 snapshot');
  // Delta from the w487 prior: +111 controls (w596 hooks + w527 triggers + the
  // documented fixture row + the QA-evidence button + the SW-614
  // account-security card/3 dialogs + the SW-627 remote view with its PWR panel),
  // +106 hooked, +5 missing, ? 97 -> 164.
  assert.equal(INVENTORY.counts.totalControls - prior.totalControls, 111);
  assert.equal(INVENTORY.counts.withHelpHook - prior.withHelpHook, 106);
  assert.equal(INVENTORY.counts.missingHelpHooks - prior.missingHelpHooks, 5);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount - prior.questionMarkTriggerCount, 67);
  const remote = INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'view:remote');
  assert.deepEqual([remote.controlCount, remote.withHelpHook, remote.missingHelpHooks], [44, 40, 4]);
  assert.deepEqual(INVENTORY.inventory.items.filter((item) => item.surfaceId === 'view:remote' && !item.helpHookKind).map((item) => item.action).sort(), ['id=v3-new-pairing', 'id=v3-pair-profile', 'id=v3-relay-base', 'id=v3-save-relay']);
  assert.equal(INVENTORY.inventory.items.some((item) => item.surfaceId === 'view:remote' && item.helpHookKind && String(item.helpId).startsWith('power-recovery')), true, 'PWR panel controls are hooked in view:remote');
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
  // No duplicate non-empty element ids within one rendered surface. Dialogs are
  // mutually exclusive (`#v3-modal-box` replaces the previous dialog content),
  // so the same fixed modal control id may legitimately repeat across separate
  // dialog surfaces; only the three account-security dialogs do that here.
  const idsBySurface = new Map();
  const idsAcrossSurfaces = new Map();
  for (const item of ITEMS) {
    if (!item.elementId) continue;
    if (!idsBySurface.has(item.surfaceId)) idsBySurface.set(item.surfaceId, []);
    idsBySurface.get(item.surfaceId).push(item.elementId);
    if (!idsAcrossSurfaces.has(item.elementId)) idsAcrossSurfaces.set(item.elementId, []);
    idsAcrossSurfaces.get(item.elementId).push(item);
  }
  for (const [surfaceId, ids] of idsBySurface) {
    assert.equal(new Set(ids).size, ids.length, `no duplicate element ids within surface ${surfaceId}`);
  }
  for (const [id, rows] of idsAcrossSurfaces) {
    if (rows.length < 2) continue;
    assert.equal(rows.every((row) => row.surfaceId.startsWith('dialog:account-security-')), true,
      `repeated modal control id ${id} belongs only to mutually exclusive account-security dialogs`);
  }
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

test('SW-627 static hook table — 18 original / 384 expanded specs, 384 unique selectors, 132 triggers, 176 helpIds; all anchored', () => {
  assert.equal(HOOK_SPECS.length, 18, 'original hook specs unchanged');
  assert.equal(ORIGINAL_HELP_IDS.length, 15, 'original distinct helpIds unchanged');
  assert.equal(HOOK_SPECS_EXPANDED.length, 384, '264 w527 specs + 43 w596 specs + 17 SW-614 account-security card/dialog specs + 60 SW-627 PWR specs = 384');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 384, 'every expanded selector is unique');
  assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 132, 'expanded trigger specs (95 + 37 PWR)');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId)).size, 176, 'distinct expanded helpIds (140 + 36 PWR)');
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
  assert.equal(staticPins.expandedHookSpecs, 384);
  assert.equal(staticPins.uniqueExpandedSelectors, 384);
  assert.equal(staticPins.expandedTriggerSpecs, 132);
  assert.equal(staticPins.expandedDistinctHelpIds, 176);
  assert.equal(staticPins.embeddedHelpIds, 101);
  assert.equal(staticPins.pwrSpecs, 60);
  assert.equal(staticPins.pwrTriggerSpecs, 37);
  assert.equal(staticPins.pwrDistinctHelpIds, 36);
  assert.equal(VALIDATION.pinRefreshW527.hookTable.after.expandedHookSpecs, 264);
  assert.equal(VALIDATION.pinRefreshW527.hookTable.after.expandedTriggerSpecs, 63);
  assert.equal(VALIDATION.pinRefreshW527.hookTable.after.expandedDistinctHelpIds, 122);
  // SW-614 appended the v1.4.3 account-security card + dialog specs.
  const sw614Specs = HOOK_SPECS_EXPANDED.slice(307, 324);
  assert.equal(sw614Specs.length, 17);
  assert.equal(sw614Specs.every((spec) => spec.helpId.startsWith('settings.account-security')), true);
  assert.equal(sw614Specs.filter((spec) => spec.trigger === true).length, 11);
  for (const spec of sw614Specs) {
    assert.ok(HELP_CONTEXTUAL[spec.helpId], `${spec.helpId} is embedded in the synced HELP_CONTEXTUAL registry`);
  }
  // SW-627 appended the v1.4.4 PWR-10 Device Power & Recovery specs after the
  // SW-614 block. Every one resolves to the synced 101-id embed.
  const sw627Specs = HOOK_SPECS_EXPANDED.slice(324);
  assert.equal(sw627Specs.length, 60);
  assert.equal(sw627Specs.every((spec) => spec.helpId === 'surface.power-recovery' || spec.helpId.startsWith('power-recovery.')), true);
  assert.equal(sw627Specs.filter((spec) => spec.trigger === true).length, 37);
  for (const spec of sw627Specs) {
    assert.ok(HELP_CONTEXTUAL[spec.helpId], `${spec.helpId} is embedded in the synced HELP_CONTEXTUAL registry`);
  }
});

// ---------------------------------------------------------------------------
// 5. Help review / coverage / benchmark honesty (unchanged, RED)
// ---------------------------------------------------------------------------

test('SW-527 help review — reviewed:false, 18 critical articles pending / 0 independent, coverage RED and benchmark unreviewed', () => {
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP_SOURCE.version, '1.4.6');
  assert.equal(HELP_SOURCE.updatedAt, '2026-12-23');
  assert.equal(HELP_SOURCE.reviewQueue.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.articles, 30);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.criticalArticles, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingArticles.length, 30);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.every((id) => HELP_SOURCE.reviewQueue.pendingArticles.includes(id)), true);
  const critical = HELP_SOURCE.articles.filter((article) => article.criticalSafety === true);
  assert.equal(HELP_SOURCE.articles.length, 30);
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
  assert.deepEqual(coverage.summary.articles, { total: 30, critical: 18, fullyLocalized: 30 });
  assert.equal(coverage.summary.screens.total, 27);
  assert.equal(coverage.summary.screens.mapped, 27);
  assert.equal(coverage.summary.actions.total, 80);
  assert.equal(coverage.summary.actions.mapped, 80);
  assert.match(HELP_SOURCE.inventory.scope, /not the exhaustive shipped surface list/i);
  assert.equal(/provenance|context quality|project health/i.test(JSON.stringify(HELP_SOURCE.inventory)), false, 'help source inventory has no new-UI screen/action');

  const quality = auditHelpQuality(HELP_SOURCE, { now: '2026-12-23T00:00:00Z' });
  assert.equal(quality.ok, false);
  assert.equal(quality.summary.articles.total, 30);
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
  assert.equal(r.version, '1.4.6');
  assert.equal(r.articles, 30);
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
  assert.equal(w527.h08Inventory.afterSha256, '47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78');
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
  assert.equal(w551.v3Client.afterSha256, '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3');
  assert.equal(w551.v3Client.bytes, 2526888);
  assert.equal(w551.noHelpContentEdit, true);
  assert.equal(w551.noSourceOrHelpContentEdit, true);
  assert.equal(w551.countsUnchanged, true);
  assert.equal(w551.hookTableUnchanged, true);
  assert.equal(w551.helpReviewStateUnchanged, true);
  assert.equal(w551.archivedW487Unchanged, true);
  // SW-599 batch reconciliation: w596 moved v3-client and the H08 inventory;
  // w551 and every earlier pin block stay frozen history.
  const w599 = VALIDATION.pinRefreshW599;
  assert.equal(w599.by, 'w599-help-pins-batch');
  assert.equal(w599.task, 'SW-599 / H08 / current-validation batch');
  assert.equal(w599.branch, 'swarm/v7-help-v142-current-validation-reconcile');
  assert.equal(w599.worktree, '.worktrees/worker-599-help-pins-batch');
  assert.equal(w599.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.deepEqual(w599.changedPins, ['v3ClientSha256', 'h08InventorySha256']);
  assert.equal(w599.v3Client.beforeSha256, '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3');
  assert.equal(w599.v3Client.afterSha256, '8def27d6ce0132f3a389e6ee5bc3fa578b3e2442e438d78ded14e6578f0167b1');
  assert.equal(w599.v3Client.bytes, 2672188);
  assert.equal(w599.h08Inventory.beforeSha256, '47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78');
  assert.equal(w599.h08Inventory.afterSha256, 'c02980a50a508f8c58d1f04ed0b669974a412aa2d1b8e5e5981089caa0c10129');
  assert.deepEqual(w599.h08Inventory.countsBefore, { totalControls: 935, withHelpHook: 898, missingHelpHooks: 37, helpHookCoveragePercent: 96.04, questionMarkTriggerCount: 102 });
  assert.deepEqual(w599.h08Inventory.countsAfter, { totalControls: 975, withHelpHook: 937, missingHelpHooks: 38, helpHookCoveragePercent: 96.1, questionMarkTriggerCount: 119 });
  assert.deepEqual(w599.hookTable.before, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 264, expandedUniqueSelectors: 264, expandedTriggerSpecs: 63, expandedDistinctHelpIds: 122 });
  assert.deepEqual(w599.hookTable.after, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 307, expandedUniqueSelectors: 307, expandedTriggerSpecs: 84, expandedDistinctHelpIds: 133 });
  assert.deepEqual(w599.unchangedInputs, ['helpSourceSha256', 'w487AuditEvidenceSha256', 'h08RefreshDocSha256', 'h08InventoryDocSha256', 'w487AuditDocSha256']);
  assert.equal(w599.noSourceOrHelpContentEdit, true);
  assert.equal(w599.helpReviewStateUnchanged, true);
  assert.equal(w599.archivedW487Unchanged, true);
  assert.deepEqual(w599.newMissing, ['data-v7qe-refresh']);
  assert.equal(w599.reviewUnchanged.reviewed, false);
  assert.equal(w599.reviewUnchanged.criticalSafetyArticles, 18);
});

// ---------------------------------------------------------------------------
// 7. Pins across the help tests are current (no stale literals)
// ---------------------------------------------------------------------------

test('SW-627 stale pins — current help tests pin 1039/997/42 (95.96% RED) and the 384/132/176 hook table; only labelled w487/w527 history keeps old counts', () => {
  const readTest = (name) => readFileSync(join(TEST_DIR, name), 'utf8');
  const remaining = readTest('v10-help-hooks-remaining.test.js');
  for (const needle of [
    "assert.equal(after.worker, 'w627-pwr-live-help-pins')",
    "assert.equal(after.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation')",
    "assert.equal(after.baseCommit, '5f847405')",
    'assert.equal(c.totalControls, 1039',
    'assert.equal(c.withHelpHook, 997',
    'assert.equal(c.missingHelpHooks, 42',
    'assert.equal(after.helpUi.questionMarkTriggerCount, 164',
    'ui.v7.releaseProvenance.open',
    'data-v7qe-refresh',
  ]) assert.ok(remaining.includes(needle), `remaining-hooks test pins: ${needle}`);

  const expansion = readTest('v10-help-hooks-expansion.test.js');
  assert.ok(expansion.includes("assert.equal(after.worker, 'w627-pwr-live-help-pins')"));
  assert.ok(expansion.includes("assert.equal(after.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation')"));

  const h05 = readTest('v10-h05-accessibility-audit.test.js');
  assert.ok(h05.includes('w303 !== null && w303.totalControls === 1039 && w303.withHelpHook === 997 && w303.missingHelpHooks === 42 && w303.helpHookCoveragePercent === 95.96'));
  assert.ok(h05.includes('(SW-627: 997 / 1039 controls, 95.96%'));

  const anchor = readTest('v10-help-new-ui-anchors-audit.test.js');
  for (const needle of [
    "assert.equal(HOOK_SPECS_EXPANDED.length, 384",
    "assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 384",
    "assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 132",
    "assert.deepEqual([c.totalControls, c.withHelpHook, c.missingHelpHooks], [1039, 997, 42])",
    "assert.equal(c.helpHookCoveragePercent, 95.96)",
    "assert.equal(COMMITTED_INVENTORY.helpUi.questionMarkTriggerCount, 164)",
  ]) assert.ok(anchor.includes(needle), `new-ui-anchors test pins: ${needle}`);

  const inventoryTest = readTest('v10-h08-help-ui-inventory.test.js');
  for (const needle of [
    "worker: 'w627-pwr-live-help-pins'",
    "task: 'SW-627 / PWR-10 / H08 / H04 / current-validation'",
    "baseCommit: '5f847405'",
    "worktree: '.worktrees/worker-627-pwr-live-help-pins'",
  ]) assert.ok(inventoryTest.includes(needle), `inventory harness metadata pin: ${needle}`);

  // New dedicated test + handoff exist and carry the new pins.
  assert.ok(existsSync(NEW_TEST_PATH), 'v10-help-new-ui-triggers.test.js exists');
  assert.ok(existsSync(NEW_DOC_PATH), 'SW-527 handoff exists (kept as history)');
  const newTest = readTest('v10-help-new-ui-triggers.test.js');
  for (const needle of ["1039", "997", "42", "164", "384", "132", "176", 'ui.v7.releaseProvenance.open', 'ui.v7.projectHealth.project']) {
    assert.ok(newTest.includes(needle), `new test carries ${needle}`);
  }
  // The w527 handoff stays historical at its SW-527 counts; it was NOT rewritten.
  const doc = readFileSync(NEW_DOC_PATH, 'utf8');
  for (const needle of ['935', '898', '37', '96.04', '102', '264', '63', '122', 'reviewed:false', '18 critical', '0/18 independent', 'benchmark unreviewed', 'coverage RED']) {
    assert.ok(doc.includes(needle), `SW-527 historical handoff states ${needle}`);
  }
});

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
  assert.equal(VALIDATION.missing.total, 42);
  assert.equal(VALIDATION.missing.prior37UnchangedFromW487, true);
  assert.equal(VALIDATION.missing.projectHealthSelectNowHooked, true);
  assert.equal(VALIDATION.missing.missingConsequential, 9);
  assert.equal(VALIDATION.missing.missingDisabled, 0);
  assert.equal(VALIDATION.missing.settingsV7ControlsMissing, 1);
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
    // w667: the Help source moved after this evidence snapshot was sealed. Its
    // snapshot pin stays the historical v1.4.6 digest; the live digest is
    // pinned separately below, so neither claim is dropped.
    // w668 help source remains the sealed historical snapshot pin; the w678 W766
    // pin refresh moved pinnedInputs.v3ClientSha256 to the current actual.
    if (rel === 'docs/help/shall-help.v1.json') continue;
    const actual = sha256(readFileSync(join(REPO_ROOT, rel)));
    assert.equal(VALIDATION.pinnedInputs[key], actual, `${key} equals the current actual sha256 of ${rel}`);
  }
  assert.equal(VALIDATION.pinnedInputs.helpSourceSha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2', 'sealed v1.4.6 snapshot pin stays historical');
  assert.equal(sha256(readFileSync(HELP_SOURCE_PATH)), '0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f', 'current w667 source sha256');
  assert.notEqual(sha256(readFileSync(HELP_SOURCE_PATH)), 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(VALIDATION.pinnedInputs.v3ClientSha256, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  // W678 W766 current pin: this is the actual v3-client at this HEAD after the
  // post-snapshot S-01/S-02 approvals wiring; pinnedInputs.v3ClientSha256 is
  // refreshed to the same current digest.
  const CURRENT_V3_CLIENT = Object.freeze({
    sha256: '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3',
    bytes: 3389624, lines: 41427,
  });
  assert.equal(sha256(CLIENT), CURRENT_V3_CLIENT.sha256, 'current v3-client digest (post-snapshot S-01/S-02 pin refresh)');
  assert.equal(Buffer.byteLength(CLIENT), CURRENT_V3_CLIENT.bytes, 'current v3-client byte length');
  assert.equal(CLIENT.split('\n').length - 1, CURRENT_V3_CLIENT.lines, 'current v3-client line count');
  assert.equal(VALIDATION.pinnedInputs.h08InventorySha256, '5b275cfa7b6b2caac83e712d1a330fe536998e922514fbd3936b64073de8a48c');
  assert.equal(VALIDATION.pinnedInputs.helpSourceSha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(VALIDATION.pinnedInputs.helpSourceVersion, '1.4.6');
  assert.equal(VALIDATION.pinnedInputs.helpSourceReviewed, false);
  assert.equal(VALIDATION.pinnedInputs.helpSourceSourceStatus, 'baseline-authored-unreviewed');

  const w527 = VALIDATION.pinRefreshW527;
  assert.deepEqual(w527.changedPins, ['v3ClientSha256', 'h08InventorySha256']);
  assert.equal(w527.v3Client.beforeSha256, 'fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74');
  assert.equal(w527.v3Client.afterSha256, 'fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70');
  assert.equal(w527.v3Client.bytes, 2518540);
  assert.match(w527.v3Client.summary, /ui\.v7|helpId|trigger/i);
  assert.equal(w527.h08Inventory.beforeSha256, '28d8e033443a0dc255cd0c6eb78bbd954b78127dfd37800d303b9138feaa1452');
  assert.equal(w527.h08Inventory.afterSha256, '47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78');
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
  assert.equal(w551.v3Client.afterSha256, '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3');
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

  // SW-599 batch reconciliation after w596; the earlier blocks stay frozen.
  const w599 = VALIDATION.pinRefreshW599;
  assert.equal(w599.by, 'w599-help-pins-batch');
  assert.equal(w599.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.deepEqual(w599.changedPins, ['v3ClientSha256', 'h08InventorySha256']);
  assert.equal(w599.v3Client.beforeSha256, '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3');
  assert.equal(w599.v3Client.afterSha256, '8def27d6ce0132f3a389e6ee5bc3fa578b3e2442e438d78ded14e6578f0167b1');
  assert.equal(w599.v3Client.bytes, 2672188);
  assert.equal(w599.h08Inventory.beforeSha256, '47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78');
  assert.equal(w599.h08Inventory.afterSha256, 'c02980a50a508f8c58d1f04ed0b669974a412aa2d1b8e5e5981089caa0c10129');
  assert.deepEqual(w599.h08Inventory.countsBefore, { totalControls: 935, withHelpHook: 898, missingHelpHooks: 37, helpHookCoveragePercent: 96.04, questionMarkTriggerCount: 102 });
  assert.deepEqual(w599.h08Inventory.countsAfter, { totalControls: 975, withHelpHook: 937, missingHelpHooks: 38, helpHookCoveragePercent: 96.1, questionMarkTriggerCount: 119 });
  assert.deepEqual(w599.hookTable.before, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 264, expandedUniqueSelectors: 264, expandedTriggerSpecs: 63, expandedDistinctHelpIds: 122 });
  assert.deepEqual(w599.hookTable.after, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 307, expandedUniqueSelectors: 307, expandedTriggerSpecs: 84, expandedDistinctHelpIds: 133 });
  assert.equal(w599.helpReviewStateUnchanged, true);
  assert.equal(w599.noSourceOrHelpContentEdit, true);
  assert.deepEqual(w599.newMissing, ['data-v7qe-refresh']);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW599, 'w599-help-pins-batch');

  // SW-611 v1.4.3: only the help source pins move; the v3-client pin and the
  // H08 inventory are NOT re-pinned (w610 may still change v3-client.js).
  const w611 = VALIDATION.pinRefreshW611;
  assert.equal(w611.by, 'w611-help-v143');
  assert.equal(w611.task, 'SW-611 / H01-H08 / P1');
  assert.equal(w611.branch, 'swarm/v7-help-audit-findings-v143');
  assert.equal(w611.worktree, '.worktrees/worker-611-help-v143');
  assert.equal(w611.baseCommit, 'fc419ba8');
  assert.deepEqual(w611.changedPins, ['helpSourceSha256', 'helpSourceVersion']);
  assert.equal(w611.helpSource.beforeVersion, '1.4.2');
  assert.equal(w611.helpSource.version, '1.4.3');
  // w611's v1.4.3 sha is now frozen history (the current pin moved to v1.4.4 via w621).
  assert.equal(w611.helpSource.afterSha256, 'aab487ec5be0c074fad8f74c382d7cbe7cbb1c31f5fb7e2bc1cfe09013590ae7');
  assert.equal(w611.helpSource.beforeSha256, 'b47bf338495327b2511d7ce53aea2fd1395b65d01373feff92e03ab75fa5e1f4');
  assert.equal(w611.reviewUnchanged.reviewed, false);
  assert.equal(w611.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w611.v3ClientRepinned, false);
  assert.equal(w611.h08InventoryRepinned, false);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW611, 'w611-help-v143');

  // SW-614: v3-client + the re-run H08 inventory pins moved; help source
  // stays v1.4.3 and every earlier pin block remains frozen history.
  const w614 = VALIDATION.pinRefreshW614;
  assert.equal(w614.by, 'w614-help-live-embeds');
  assert.equal(w614.task, 'SW-614 / H01-H08 / R02 P1/P0');
  assert.equal(w614.branch, 'swarm/v7-help-v143-live-embeds-terminal-lows');
  assert.equal(w614.worktree, '.worktrees/worker-614-help-live-embeds');
  assert.equal(w614.baseCommit, '3d6c355d');
  assert.deepEqual(w614.changedPins, ['v3ClientSha256', 'h08InventorySha256', 'h08InventoryDocSha256']);
  assert.deepEqual(w614.unchangedInputs, ['helpSourceSha256', 'w487AuditEvidenceSha256', 'h08RefreshDocSha256', 'w487AuditDocSha256']);
  assert.equal(w614.v3Client.beforeSha256, '8def27d6ce0132f3a389e6ee5bc3fa578b3e2442e438d78ded14e6578f0167b1');
  assert.equal(w614.v3Client.afterSha256, '1d7632fd2ae442b314ad513f5bc905cda553b84746f90964cc16ecb229fe6d53');
  assert.equal(w614.v3Client.beforeBytes, 2738418);
  assert.equal(w614.h08Inventory.beforeSha256, 'c02980a50a508f8c58d1f04ed0b669974a412aa2d1b8e5e5981089caa0c10129');
  assert.equal(w614.h08Inventory.afterSha256, '0b872b78ace860cbbbd0181549d03e5ce3fd01f44368cf4a4a7521497b2b2efc');
  assert.deepEqual(w614.h08Inventory.countsBefore, { totalControls: 975, withHelpHook: 937, missingHelpHooks: 38, helpHookCoveragePercent: 96.1, questionMarkTriggerCount: 119 });
  assert.deepEqual(w614.h08Inventory.countsAfter, { totalControls: 995, withHelpHook: 957, missingHelpHooks: 38, helpHookCoveragePercent: 96.18, questionMarkTriggerCount: 128 });
  assert.equal(w614.h08Inventory.surfacesBefore, 74);
  assert.equal(w614.h08Inventory.surfacesAfter, 78);
  assert.deepEqual(w614.h08Inventory.newSurfaces, ['settings:account-security', 'dialog:account-security-grant-consent', 'dialog:account-security-revoke', 'dialog:account-security-delete']);
  assert.equal(w614.h08Inventory.newAccountSecurityControls, 20);
  assert.equal(w614.h08Inventory.newAccountSecurityHooks, 20);
  assert.equal(w614.h08Inventory.missingUnchanged, true);
  assert.deepEqual(w614.hookTable.after, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 324, expandedUniqueSelectors: 324, expandedTriggerSpecs: 95, expandedDistinctHelpIds: 140 });
  assert.deepEqual(w614.accountSecuritySurfaces.card, { surfaceId: 'settings:account-security', controls: 11, withHelpHook: 11, missingHelpHooks: 0 });
  for (const slug of ['grant-consent', 'revoke', 'delete']) {
    assert.deepEqual(w614.accountSecuritySurfaces.dialogs[`dialog:account-security-${slug}`], { controls: 3, withHelpHook: 3 });
  }
  assert.equal(w614.accountSecuritySurfaces.withdrawDialogNotOpenedBecauseActionDisabled, true);
  assert.equal(w614.reviewUnchanged.reviewed, false);
  assert.equal(w614.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w614.noReviewStateChange, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW614, 'w614-help-live-embeds');

  // SW-617: SW-616's workspace-tree DnD fixes moved only the v3-client current
  // pin (help source, H08 inventory, counts, hook table and review unchanged).
  const w617 = VALIDATION.pinRefreshW617;
  assert.equal(w617.by, 'w617-final-pins');
  assert.equal(w617.branch, 'swarm/v7-final-current-validation-pins-0c113267');
  assert.equal(w617.worktree, '.worktrees/worker-617-final-pins');
  assert.equal(w617.baseCommit, '0c113267');
  assert.deepEqual(w617.changedPins, ['v3ClientSha256']);
  assert.equal(w617.v3Client.beforeSha256, '1d7632fd2ae442b314ad513f5bc905cda553b84746f90964cc16ecb229fe6d53');
  assert.equal(w617.v3Client.afterSha256, '42308fa9f8b646b7a68d9836e4db751e5db6c879e9e0a59fa8dd709e2f2b2718');
  assert.equal(w617.v3Client.beforeBytes, 2754921);
  assert.equal(w617.v3Client.bytes, 2755499);
  assert.equal(w617.countsUnchanged, true);
  assert.equal(w617.hookTableUnchanged, true);
  assert.equal(w617.helpReviewStateUnchanged, true);
  assert.equal(w617.noSourceOrHelpContentEdit, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW617, 'w617-final-pins');

  // SW-627: the v1.4.4 embed sync + PWR hooks + rerun H08 inventory move the
  // v3-client and H08 evidence pins; help source version/hash and review state stay unchanged.
  const w627 = VALIDATION.pinRefreshW627;
  assert.equal(w627.by, 'w627-pwr-live-help-pins');
  assert.equal(w627.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation');
  assert.equal(w627.branch, 'swarm/v10-pwr-help-live-hooks-final-pins');
  assert.equal(w627.worktree, '.worktrees/worker-627-pwr-live-help-pins');
  assert.equal(w627.baseCommit, '5f847405');
  assert.deepEqual(w627.changedPins, ['v3ClientSha256', 'h08InventorySha256']);
  assert.equal(w627.v3Client.beforeSha256, '9000b25a5fbefc779bbd442e8bbddf1851174e4dda1ec7c38ae781b2c0876a95');
  assert.equal(w627.v3Client.afterSha256, '915129a9c9001e6cf6c223ccf602f4ee1c46cb62b85d3c71a3f81cd6ba6b0a8f'); // historical; superseded by w633
  assert.equal(w627.v3Client.beforeBytes, 2780047);
  assert.equal(w627.v3Client.bytes, 2823579);
  assert.equal(w627.h08Inventory.beforeSha256, '0b872b78ace860cbbbd0181549d03e5ce3fd01f44368cf4a4a7521497b2b2efc');
  assert.equal(w627.h08Inventory.afterSha256, VALIDATION.pinnedInputs.h08InventorySha256);
  assert.deepEqual(w627.h08Inventory.countsBefore, { totalControls: 995, withHelpHook: 957, missingHelpHooks: 38, helpHookCoveragePercent: 96.18, questionMarkTriggerCount: 128 });
  assert.deepEqual(w627.h08Inventory.countsAfter, { totalControls: 1039, withHelpHook: 997, missingHelpHooks: 42, helpHookCoveragePercent: 95.96, questionMarkTriggerCount: 164 });
  assert.equal(w627.h08Inventory.surfacesBefore, 78);
  assert.equal(w627.h08Inventory.surfacesAfter, 79);
  assert.equal(w627.h08Inventory.newSurface, 'view:remote');
  assert.deepEqual(w627.hookTable.before, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 324, expandedUniqueSelectors: 324, expandedTriggerSpecs: 95, expandedDistinctHelpIds: 140 });
  assert.deepEqual(w627.hookTable.after, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 384, expandedUniqueSelectors: 384, expandedTriggerSpecs: 132, expandedDistinctHelpIds: 176 });
  assert.equal(w627.embeddedHelpIds.before, 62);
  assert.equal(w627.embeddedHelpIds.after, 101);
  assert.equal(w627.embeddedHelpIds.pwrHelpIds, 39);
  assert.equal(w627.embeddedHelpIds.helpSourceVersion, '1.4.4');
  assert.equal(w627.embeddedHelpIds.helpSourceSha256, 'c4a50834d08819a8161b25aced3d0c2f43744c5eb8ff892a93e7dad8e9705181'); // historical; superseded by w633
  assert.equal(w627.noHelpContentEdit, true);
  assert.equal(w627.noReviewStateChange, true);
  assert.equal(w627.noGoClaimed, true);
  assert.equal(w627.reviewUnchanged.reviewed, false);
  assert.equal(w627.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w627.reviewUnchanged.coverageGate, 'RED');
  assert.equal(VALIDATION.verdict.pinsRefreshedByW627, 'w627-pwr-live-help-pins');

  // PWR-HELP-V145: Help v1.4.5 is a content-only PWR wording refresh. It moves
  // the help source pin and the regenerated pure-answer embed in v3-client;
  // the H08 inventory, hook table, counts and review state stay unchanged.
  const w633 = VALIDATION.pinRefreshW633;
  assert.equal(w633.by, 'w633-pwr-help-v145');
  assert.equal(w633.task, 'PWR-HELP-V145 / PWR-10 / H01-H08 / P1');
  assert.equal(w633.branch, 'swarm/v7-pwr-help-v145');
  assert.equal(w633.worktree, '.worktrees/worker-633-pwr-help-v145');
  assert.equal(w633.baseCommit, '462b253c');
  assert.deepEqual(w633.changedPins, ['v3ClientSha256', 'helpSourceSha256', 'helpSourceVersion']);
  assert.equal(w633.v3Client.beforeSha256, '915129a9c9001e6cf6c223ccf602f4ee1c46cb62b85d3c71a3f81cd6ba6b0a8f');
  assert.equal(w633.v3Client.afterSha256, 'aa84a9219459d24b3dd082d63f519b0f512173e3fc799161e81ab9b03f6cb755');
  assert.equal(w633.v3Client.beforeBytes, 2823579);
  assert.equal(w633.v3Client.bytes, 2828948);
  assert.equal(w633.v3Client.beforeLines, 33223);
  assert.equal(w633.v3Client.lines, 33225);
  assert.equal(w633.helpSource.beforeVersion, '1.4.4');
  assert.equal(w633.helpSource.version, '1.4.5');
  assert.equal(w633.helpSource.beforeSha256, 'c4a50834d08819a8161b25aced3d0c2f43744c5eb8ff892a93e7dad8e9705181');
  assert.equal(w633.helpSource.afterSha256, 'd5ea50aa8d5f654503d7a0e9ce0b371de7adce160571c918f781e3f36f40a7d2');
  assert.equal(w633.helpSource.beforeBytes, 601828);
  assert.equal(w633.helpSource.bytes, 605764);
  assert.equal(w633.helpSource.beforeSemanticHash, '12a655a39e68ce2a9b000ce8be3f135588d95cfb31133a399a93fae5e07f1c27');
  assert.equal(w633.helpSource.afterSemanticHash, '2565a68376a0ff772fd7c894cb799667f519d5f50505d8f94fdf87ce1a522d0c');
  assert.deepEqual(w633.unchangedInputs, ['h08InventorySha256', 'w487AuditEvidenceSha256', 'h08RefreshDocSha256', 'h08InventoryDocSha256', 'w487AuditDocSha256']);
  assert.equal(w633.helpContentEdited, true);
  assert.equal(w633.noUiHookChanges, true);
  assert.equal(w633.h08InventoryUnchanged, true);
  assert.equal(w633.reviewUnchanged.reviewed, false);
  assert.equal(w633.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w633.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w633.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW633, 'w633-pwr-help-v145');

  // PWR-HELP-V146-FIXES: Help v1.4.6 documentation-accuracy fixes (W634-F1/F2/F3)
  // move the source pin and the regenerated pure-answer embed in v3-client;
  // H08 inventory, hook table, counts and review state stay unchanged.
  const w635 = VALIDATION.pinRefreshW635;
  assert.equal(w635.by, 'w635-help-v146-fixes');
  assert.equal(w635.task, 'PWR-HELP-V146-FIXES / PWR-10 / H01-H08 / P1');
  assert.equal(w635.branch, 'swarm/v7-pwr-help-v146-fixes');
  assert.equal(w635.worktree, '.worktrees/worker-635-help-v146-fixes');
  assert.equal(w635.baseCommit, '848c59e7');
  assert.deepEqual(w635.changedPins, ['v3ClientSha256', 'helpSourceSha256', 'helpSourceVersion']);
  assert.equal(w635.v3Client.beforeSha256, 'aa84a9219459d24b3dd082d63f519b0f512173e3fc799161e81ab9b03f6cb755');
  assert.equal(w635.v3Client.afterSha256, '6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e');
  assert.equal(w635.v3Client.beforeBytes, 2828948);
  assert.equal(w635.v3Client.bytes, 2829343);
  assert.equal(w635.v3Client.beforeLines, 33225);
  assert.equal(w635.v3Client.lines, 33229);
  assert.equal(w635.helpSource.beforeVersion, '1.4.5');
  assert.equal(w635.helpSource.version, '1.4.6');
  assert.equal(w635.helpSource.beforeSha256, 'd5ea50aa8d5f654503d7a0e9ce0b371de7adce160571c918f781e3f36f40a7d2');
  assert.equal(w635.helpSource.afterSha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(w635.helpSource.beforeBytes, 605764);
  assert.equal(w635.helpSource.bytes, 607089);
  assert.equal(w635.helpSource.beforeSemanticHash, '2565a68376a0ff772fd7c894cb799667f519d5f50505d8f94fdf87ce1a522d0c');
  assert.equal(w635.helpSource.afterSemanticHash, 'dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa');
  assert.deepEqual(w635.unchangedInputs, ['h08InventorySha256', 'w487AuditEvidenceSha256', 'h08RefreshDocSha256', 'h08InventoryDocSha256', 'w487AuditDocSha256']);
  assert.equal(w635.helpContentEdited, true);
  assert.equal(w635.noUiHookChanges, true);
  assert.equal(w635.h08InventoryUnchanged, true);
  assert.equal(w635.reviewUnchanged.reviewed, false);
  assert.equal(w635.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w635.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w635.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW635, 'w635-help-v146-fixes');

  // W646-O2: the qualification-evidence UI copy fix moves only the current
  // v3-client pin. Help source/content, the hook table, H08 inventory counts
  // and the review state stay exactly as the frozen w635 snapshot recorded them.
  const w648 = VALIDATION.pinRefreshW648;
  assert.equal(w648.by, 'w648-qualification-ui-copy');
  assert.equal(w648.task, 'QA01-DOSSIER-O2-UI-COPY');
  assert.equal(w648.branch, 'swarm/v10-qa01-dossier-ui-copy');
  assert.equal(w648.worktree, '.worktrees/worker-648-qualification-ui-copy');
  assert.equal(w648.baseCommit, 'b38f0102a38b993a8035d4eb03e61e14764f3d7b');
  assert.deepEqual(w648.changedPins, ['v3ClientSha256']);
  assert.equal(w648.v3Client.beforeSha256, '6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e');
  assert.equal(w648.v3Client.afterSha256, 'df8708fc38d29bc5cf8b85d85aa9a837600cde0bd0251f40bfb54da6c8f8eac3');
  assert.notEqual(w648.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w648 pin was superseded by the w649 pin refresh');
  assert.equal(w648.v3Client.beforeBytes, 2829343);
  assert.equal(w648.v3Client.bytes, 2830838);
  assert.equal(w648.v3Client.beforeLines, 33229);
  assert.equal(w648.v3Client.lines, 33239);
  assert.equal(w648.helpContentEdited, false);
  assert.equal(w648.noUiHookChanges, true);
  assert.equal(w648.h08InventoryUnchanged, true);
  assert.equal(w648.reviewUnchanged.reviewed, false);
  assert.equal(w648.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w648.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w648.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW648, 'w648-qualification-ui-copy');

  // W649: wiring the fourth pure core and updating the UI copy moved only the
  // current v3-client pin; Help content/review and the H08 inventory stay put.
  const w649 = VALIDATION.pinRefreshW649;
  assert.equal(w649.by, 'w649-permission-rehearsal');
  assert.equal(w649.task, 'QA01-PERMISSION-REHEARSAL-WIRING');
  assert.equal(w649.branch, 'swarm/v10-qa01-permission-rehearsal-wiring');
  assert.equal(w649.worktree, '.worktrees/worker-649-permission-rehearsal');
  assert.equal(w649.baseCommit, '99ce37f15c3ef1a85b67d5867069b8f81c8475ae');
  assert.deepEqual(w649.changedPins, ['v3ClientSha256']);
  assert.equal(w649.v3Client.beforeSha256, 'df8708fc38d29bc5cf8b85d85aa9a837600cde0bd0251f40bfb54da6c8f8eac3');
  assert.equal(w649.v3Client.afterSha256, '0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16');
  assert.notEqual(w649.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w649 pin was superseded by the w652 pin refresh');
  assert.equal(w649.v3Client.beforeBytes, 2830838);
  assert.equal(w649.v3Client.bytes, 2831267);
  assert.equal(w649.v3Client.beforeLines, 33239);
  assert.equal(w649.v3Client.lines, 33240);
  assert.equal(w649.v3Client.bytes, 2831267);
  assert.equal(w649.v3Client.lines, 33240);
  assert.deepEqual(w649.unchangedInputs, w648.unchangedInputs);
  assert.equal(w649.helpContentEdited, false);
  assert.equal(w649.noUiHookChanges, true);
  assert.equal(w649.h08InventoryUnchanged, true);
  assert.equal(w649.reviewUnchanged.reviewed, false);
  assert.equal(w649.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w649.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w649.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW649, 'w649-permission-rehearsal');

  // W652: wiring the fifth pure core faultLab and updating the UI copy moves
  // only the current v3-client pin; Help content/review and the H08 inventory
  // stay exactly as recorded.
  const w652 = VALIDATION.pinRefreshW652;
  assert.equal(w652.by, 'w652-faultlab-wiring');
  assert.equal(w652.task, 'QA01-FAULTLAB-WIRING');
  assert.equal(w652.branch, 'swarm/v10-qa01-faultlab-wiring');
  assert.equal(w652.worktree, '.worktrees/worker-652-faultlab-wiring');
  assert.equal(w652.baseCommit, '72a6e2d67b5372d29a56319c9ed86ac3a304a743');
  assert.deepEqual(w652.changedPins, ['v3ClientSha256']);
  assert.equal(w652.v3Client.beforeSha256, '0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16');
  assert.equal(w652.v3Client.afterSha256, '742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20');
  assert.notEqual(w652.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w652 pin was superseded by the w678 pin refresh');
  assert.equal(w652.v3Client.beforeBytes, 2831267);
  assert.equal(w652.v3Client.bytes, 2831781);
  assert.equal(w652.v3Client.beforeLines, 33240);
  assert.equal(w652.v3Client.lines, 33241);
  assert.deepEqual(w652.unchangedInputs, w649.unchangedInputs);
  assert.equal(w652.helpContentEdited, false);
  assert.equal(w652.noUiHookChanges, true);
  assert.equal(w652.h08InventoryUnchanged, true);
  assert.equal(w652.reviewUnchanged.reviewed, false);
  assert.equal(w652.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w652.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w652.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW652, 'w652-faultlab-wiring');

  // W678: the integrated local-first UX wave (w664-w679) moved the current
  // v3-client identity; the sealed help source pin stays historical, the live
  // Help source digest is pinned separately, and the H08 inventory, counts,
  // hook table and RED review state are unchanged.
  const w678 = VALIDATION.pinRefreshW678;
  assert.equal(w678.by, 'w678-current-pins');
  assert.equal(w678.task, 'CURRENT-PINS-UX');
  assert.equal(w678.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678.baseCommit, 'b0e012c80f5b7696b3faa1f4844214f53fe8f65a');
  assert.deepEqual(w678.changedPins, ['v3ClientSha256']);
  assert.equal(w678.v3Client.beforeSha256, '742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20');
  assert.equal(w678.v3Client.beforeSha256, w652.v3Client.afterSha256);
  assert.equal(w678.v3Client.afterSha256, 'c6b45e87041078b604d5cb7aa545373c101d872afc005d9423abcca7964f5168');
  assert.notEqual(w678.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 pin was superseded by the w678-final pin refresh');
  assert.equal(w678.v3Client.beforeBytes, 2831781);
  assert.equal(w678.v3Client.bytes, 2847346);
  assert.equal(w678.v3Client.beforeLines, 33241);
  assert.equal(w678.v3Client.lines, 33514);
  assert.equal(w678.helpSource.snapshotPinRetained, true);
  assert.equal(w678.helpSource.snapshotSha256, VALIDATION.pinnedInputs.helpSourceSha256);
  assert.equal(w678.helpSource.liveSha256, sha256(readFileSync(HELP_SOURCE_PATH)));
  assert.equal(w678.helpSource.liveBytes, Buffer.byteLength(readFileSync(HELP_SOURCE_PATH, 'utf8')));
  assert.equal(w678.helpSource.version, '1.4.6');
  assert.equal(w678.helpSource.reviewed, false);
  assert.deepEqual(w678.unchangedInputs, w652.unchangedInputs);
  assert.equal(w678.helpContentEdited, true);
  assert.equal(w678.noUiHookChanges, true);
  assert.equal(w678.h08InventoryUnchanged, true);
  assert.equal(w678.reviewUnchanged.reviewed, false);
  assert.equal(w678.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678, 'w678-current-pins');

  // W678 final re-pin at e144ba03: w685 mobile polish moved only the current
  // v3-client identity; Help source/content, H08 inventory and RED review state
  // are unchanged from the previous W678 snapshot.
  const w678Final = VALIDATION.pinRefreshW678Final;
  assert.equal(w678Final.by, 'w678-current-pins-final');
  assert.equal(w678Final.task, 'CURRENT-PINS-UX');
  assert.equal(w678Final.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Final.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Final.baseCommit, 'e144ba0316d21ef4791cf78ab659a2472a0a4ddc');
  assert.deepEqual(w678Final.changedPins, ['v3ClientSha256']);
  assert.equal(w678Final.v3Client.beforeSha256, 'c6b45e87041078b604d5cb7aa545373c101d872afc005d9423abcca7964f5168');
  assert.equal(w678Final.v3Client.beforeSha256, w678.v3Client.afterSha256);
  assert.equal(w678Final.v3Client.afterSha256, '7a472df9b36bb0d98c23a4d7f814282426f6014f5cf22baf48c65a6055bf4073');
  assert.notEqual(w678Final.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678-final pin was superseded by the w678 Help UI scope pin refresh');
  assert.equal(w678Final.v3Client.beforeBytes, 2847346);
  assert.equal(w678Final.v3Client.bytes, 2847906);
  assert.equal(w678Final.v3Client.beforeLines, 33514);
  assert.equal(w678Final.v3Client.lines, 33520);
  assert.deepEqual(w678Final.unchangedInputs, w678.unchangedInputs);
  assert.equal(w678Final.helpContentEdited, false);
  assert.equal(w678Final.noUiHookChanges, true);
  assert.equal(w678Final.h08InventoryUnchanged, true);
  assert.equal(w678Final.reviewUnchanged.reviewed, false);
  assert.equal(w678Final.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Final.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Final.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Final.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Final.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678Final, 'w678-current-pins-final');

  // W678 Help UI scope re-pin at 8eb2ade0 (w695): only the current v3-client
  // identity moved; Help source/content, H08 inventory and RED review state
  // are unchanged from the previous W678Final snapshot.
  const w678Scope = VALIDATION.pinRefreshW678HelpUiScope;
  assert.equal(w678Scope.by, 'w678-current-pins-scope');
  assert.equal(w678Scope.task, 'CURRENT-PINS-UX');
  assert.equal(w678Scope.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Scope.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Scope.baseCommit, '8eb2ade03182299c0d885f3128e3324d765119d3');
  assert.deepEqual(w678Scope.changedPins, ['v3ClientSha256']);
  assert.equal(w678Scope.v3Client.beforeSha256, '7a472df9b36bb0d98c23a4d7f814282426f6014f5cf22baf48c65a6055bf4073');
  assert.equal(w678Scope.v3Client.beforeSha256, w678Final.v3Client.afterSha256);
  assert.equal(w678Scope.v3Client.afterSha256, '7e311674e4cc24cdd175875810efd8f6bef4f930b255055d243f3cc4e7eac4b0');
  assert.notEqual(w678Scope.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 Help UI scope pin was superseded by the w678 Help UI fixes pin refresh');
  assert.equal(w678Scope.v3Client.beforeBytes, 2847906);
  assert.equal(w678Scope.v3Client.bytes, 2864743);
  assert.equal(w678Scope.v3Client.beforeLines, 33520);
  assert.equal(w678Scope.v3Client.lines, 33786);
  assert.deepEqual(w678Scope.unchangedInputs, w678Final.unchangedInputs);
  assert.equal(w678Scope.helpContentEdited, false);
  assert.equal(w678Scope.noUiHookChanges, true);
  assert.equal(w678Scope.h08InventoryUnchanged, true);
  assert.equal(w678Scope.reviewUnchanged.reviewed, false);
  assert.equal(w678Scope.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Scope.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Scope.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Scope.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Scope.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678HelpUiScope, 'w678-current-pins-scope');

  // W678 Help UI fixes re-pin at 00c0baab (w699 F1/F2/F2-empty/F3): only the
  // current v3-client identity moved; Help source/content, H08 inventory and
  // RED review state are unchanged from the previous snapshot.
  const w678Fixes = VALIDATION.pinRefreshW678HelpUiFixes;
  assert.equal(w678Fixes.by, 'w678-current-pins-fixes');
  assert.equal(w678Fixes.task, 'CURRENT-PINS-UX');
  assert.equal(w678Fixes.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Fixes.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Fixes.baseCommit, '00c0baabfea1d2a8be4b7b261e0e1ad3e6d46b24');
  assert.deepEqual(w678Fixes.changedPins, ['v3ClientSha256']);
  assert.equal(w678Fixes.v3Client.beforeSha256, '7e311674e4cc24cdd175875810efd8f6bef4f930b255055d243f3cc4e7eac4b0');
  assert.equal(w678Fixes.v3Client.beforeSha256, w678Scope.v3Client.afterSha256);
  assert.equal(w678Fixes.v3Client.afterSha256, '906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36');
  assert.notEqual(w678Fixes.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 Help UI fixes pin was superseded by the w678 marketplace pin refresh');
  assert.equal(w678Fixes.v3Client.beforeBytes, 2864743);
  assert.equal(w678Fixes.v3Client.bytes, 2865675);
  assert.equal(w678Fixes.v3Client.beforeLines, 33786);
  assert.equal(w678Fixes.v3Client.lines, 33802);
  assert.deepEqual(w678Fixes.unchangedInputs, w678Scope.unchangedInputs);
  assert.equal(w678Fixes.helpContentEdited, false);
  assert.equal(w678Fixes.noUiHookChanges, true);
  assert.equal(w678Fixes.h08InventoryUnchanged, true);
  assert.equal(w678Fixes.reviewUnchanged.reviewed, false);
  assert.equal(w678Fixes.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Fixes.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Fixes.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Fixes.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Fixes.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678HelpUiFixes, 'w678-current-pins-fixes');

  // W678 marketplace/commercial re-pin at 4a70983d: only the current v3-client
  // identity moved; Help source/content, H08 inventory and RED review state
  // are unchanged from the previous snapshot.
  const w678Market = VALIDATION.pinRefreshW678Marketplace;
  assert.equal(w678Market.by, 'w678-current-pins-marketplace');
  assert.equal(w678Market.task, 'CURRENT-PINS-UX');
  assert.equal(w678Market.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Market.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Market.baseCommit, '4a70983db5efd73e6de5e7ee4fa19740ddacfe2e');
  assert.deepEqual(w678Market.changedPins, ['v3ClientSha256']);
  assert.equal(w678Market.v3Client.beforeSha256, '906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36');
  assert.equal(w678Market.v3Client.beforeSha256, w678Fixes.v3Client.afterSha256);
  assert.equal(w678Market.v3Client.afterSha256, 'b23bc57d2bc2f23bfe765a213013db15a4439bd7c51f84a8d882f1e111f88677');
  assert.notEqual(w678Market.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 marketplace pin was superseded by the w678 marketplace UI pin refresh');
  assert.equal(w678Market.v3Client.beforeBytes, 2865675);
  assert.equal(w678Market.v3Client.bytes, 2871868);
  assert.equal(w678Market.v3Client.beforeLines, 33802);
  assert.equal(w678Market.v3Client.lines, 33853);
  assert.deepEqual(w678Market.unchangedInputs, w678Fixes.unchangedInputs);
  assert.equal(w678Market.helpContentEdited, false);
  assert.equal(w678Market.noUiHookChanges, true);
  assert.equal(w678Market.h08InventoryUnchanged, true);
  assert.equal(w678Market.reviewUnchanged.reviewed, false);
  assert.equal(w678Market.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Market.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Market.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Market.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Market.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678Marketplace, 'w678-current-pins-marketplace');

  // W678 marketplace UI/skill docs re-pin at ea403fed: only the current
  // v3-client identity moved; Help source/content, H08 inventory and RED
  // review state are unchanged from the previous snapshot.
  const w678MarketUi = VALIDATION.pinRefreshW678MarketplaceUi;
  assert.equal(w678MarketUi.by, 'w678-current-pins-marketplace-ui');
  assert.equal(w678MarketUi.task, 'CURRENT-PINS-UX');
  assert.equal(w678MarketUi.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678MarketUi.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678MarketUi.baseCommit, 'ea403fed9a9045157a76ca81fdf72bd1ca62746c');
  assert.deepEqual(w678MarketUi.changedPins, ['v3ClientSha256']);
  assert.equal(w678MarketUi.v3Client.beforeSha256, 'b23bc57d2bc2f23bfe765a213013db15a4439bd7c51f84a8d882f1e111f88677');
  assert.equal(w678MarketUi.v3Client.beforeSha256, w678Market.v3Client.afterSha256);
  assert.equal(w678MarketUi.v3Client.afterSha256, 'e2399455d8d15b1dcb10a267095e996510029428b1ed9b101b5f43573d49ca92');
  assert.notEqual(w678MarketUi.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 marketplace UI pin was superseded by the w678 quick-actions pin refresh');
  assert.equal(w678MarketUi.v3Client.beforeBytes, 2871868);
  assert.equal(w678MarketUi.v3Client.bytes, 2877143);
  assert.equal(w678MarketUi.v3Client.beforeLines, 33853);
  assert.equal(w678MarketUi.v3Client.lines, 33892);
  assert.deepEqual(w678MarketUi.unchangedInputs, w678Market.unchangedInputs);
  assert.equal(w678MarketUi.helpContentEdited, false);
  assert.equal(w678MarketUi.noUiHookChanges, true);
  assert.equal(w678MarketUi.h08InventoryUnchanged, true);
  assert.equal(w678MarketUi.reviewUnchanged.reviewed, false);
  assert.equal(w678MarketUi.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678MarketUi.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678MarketUi.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678MarketUi.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678MarketUi.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678MarketplaceUi, 'w678-current-pins-marketplace-ui');

  // W678 quick-actions/sidebar roving scope re-pin at 246d1bcb: only the
  // current v3-client identity moved; Help source/content, H08 inventory and
  // RED review state are unchanged from the previous snapshot.
  const w678Quick = VALIDATION.pinRefreshW678MarketplaceQuickActions;
  assert.equal(w678Quick.by, 'w678-current-pins-quick-actions');
  assert.equal(w678Quick.task, 'CURRENT-PINS-UX');
  assert.equal(w678Quick.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Quick.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Quick.baseCommit, '246d1bcb76d1f0b6937262a63e666c00f99ce48f');
  assert.deepEqual(w678Quick.changedPins, ['v3ClientSha256']);
  assert.equal(w678Quick.v3Client.beforeSha256, 'e2399455d8d15b1dcb10a267095e996510029428b1ed9b101b5f43573d49ca92');
  assert.equal(w678Quick.v3Client.beforeSha256, w678MarketUi.v3Client.afterSha256);
  assert.equal(w678Quick.v3Client.afterSha256, '5cbff0c1ebef8a865d553f2c727fa80ce54bdebb24bc0a2959b0d44f56e9ce75');
  assert.notEqual(w678Quick.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 quick-actions pin was superseded by the w678 Vanthor rebrand refresh');
  assert.equal(w678Quick.v3Client.beforeBytes, 2877143);
  assert.equal(w678Quick.v3Client.bytes, 2879345);
  assert.equal(w678Quick.v3Client.beforeLines, 33892);
  assert.equal(w678Quick.v3Client.lines, 33929);
  assert.deepEqual(w678Quick.unchangedInputs, w678MarketUi.unchangedInputs);
  assert.equal(w678Quick.helpContentEdited, false);
  assert.equal(w678Quick.noUiHookChanges, true);
  assert.equal(w678Quick.h08InventoryUnchanged, true);
  assert.equal(w678Quick.reviewUnchanged.reviewed, false);
  assert.equal(w678Quick.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Quick.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Quick.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Quick.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Quick.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678MarketplaceQuickActions, 'w678-current-pins-quick-actions');

  // W678 Vanthor rebrand re-pin at d60fef1e: only the current v3-client
  // identity moved; Help source/content, H08 inventory and RED review state
  // are unchanged from the previous snapshot.
  const w678Vanthor = VALIDATION.pinRefreshW678VanthorRebrand;
  assert.equal(w678Vanthor.by, 'w678-current-pins-vanthor-rebrand');
  assert.equal(w678Vanthor.task, 'CURRENT-PINS-UX');
  assert.equal(w678Vanthor.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Vanthor.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Vanthor.baseCommit, 'd60fef1ed2d3c5766842548502f9ae2cc90a9ebc');
  assert.deepEqual(w678Vanthor.changedPins, ['v3ClientSha256']);
  assert.equal(w678Vanthor.v3Client.beforeSha256, '5cbff0c1ebef8a865d553f2c727fa80ce54bdebb24bc0a2959b0d44f56e9ce75');
  assert.equal(w678Vanthor.v3Client.beforeSha256, w678Quick.v3Client.afterSha256);
  assert.equal(w678Vanthor.v3Client.afterSha256, 'aaf0c7c0623b13b8823940bb8476bd9a64b92f0020c0f624e1a8dcdb000115fc');
  assert.notEqual(w678Vanthor.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 Vanthor rebrand pin was superseded by the wave2 refresh');
  assert.equal(w678Vanthor.v3Client.beforeBytes, 2879345);
  assert.equal(w678Vanthor.v3Client.bytes, 2881078);
  assert.equal(w678Vanthor.v3Client.beforeLines, 33929);
  assert.equal(w678Vanthor.v3Client.lines, 33954);
  assert.deepEqual(w678Vanthor.unchangedInputs, w678Quick.unchangedInputs);
  assert.equal(w678Vanthor.helpContentEdited, false);
  assert.equal(w678Vanthor.noUiHookChanges, true);
  assert.equal(w678Vanthor.h08InventoryUnchanged, true);
  assert.equal(w678Vanthor.reviewUnchanged.reviewed, false);
  assert.equal(w678Vanthor.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Vanthor.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Vanthor.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Vanthor.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Vanthor.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678VanthorRebrand, 'w678-current-pins-vanthor-rebrand');

  // W678 Vanthor wave2 re-pin at 52d36c7a: only the current v3-client identity
  // moved; Help source/content, H08 inventory and RED review state are unchanged.
  const w678Wave2 = VALIDATION.pinRefreshW678VanthorWave2;
  assert.equal(w678Wave2.by, 'w678-current-pins-vanthor-wave2');
  assert.equal(w678Wave2.task, 'CURRENT-PINS-UX');
  assert.equal(w678Wave2.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Wave2.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Wave2.baseCommit, '52d36c7a89680347a9200545a340975c485ffc75');
  assert.deepEqual(w678Wave2.changedPins, ['v3ClientSha256']);
  assert.equal(w678Wave2.v3Client.beforeSha256, 'aaf0c7c0623b13b8823940bb8476bd9a64b92f0020c0f624e1a8dcdb000115fc');
  assert.equal(w678Wave2.v3Client.beforeSha256, w678Vanthor.v3Client.afterSha256);
  assert.equal(w678Wave2.v3Client.afterSha256, '0c1c2b896dc008bb21f55c7d4bf3255bdcc4ecf83fe571d628ee886c0573a2f5');
  assert.equal(w678Wave2.v3Client.beforeBytes, 2881078);
  assert.equal(w678Wave2.v3Client.bytes, 2881098);
  // W678 w741 copy refresh at cfdb2745: v3-client copy moved again; the wave2
  // block stays historical and the new block carries the chain to the current pin.
  const w741Copy = VALIDATION.pinRefreshW678W741Copy;
  assert.equal(w741Copy.by, 'w678-current-pins-w741-copy');
  assert.equal(w741Copy.task, 'CURRENT-PINS-UX');
  assert.equal(w741Copy.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w741Copy.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w741Copy.baseCommit, 'cfdb2745d744ee7eb6d8272d4b093017d3cac654');
  assert.deepEqual(w741Copy.changedPins, ['v3ClientSha256']);
  assert.equal(w741Copy.v3Client.beforeSha256, w678Wave2.v3Client.afterSha256);
  assert.equal(w741Copy.v3Client.afterSha256, 'a55b41a22240e7d5bfea8161184dcd87da835bc9330cc0cc63ab054234ae35d0');
  assert.equal(w741Copy.v3Client.beforeBytes, w678Wave2.v3Client.bytes);
  assert.equal(w741Copy.v3Client.bytes, 2881330);
  assert.equal(w741Copy.v3Client.lines, 33954);
  assert.equal(w741Copy.helpContentEdited, false);
  assert.equal(w741Copy.noUiHookChanges, true);
  assert.equal(w741Copy.h08InventoryUnchanged, true);
  assert.equal(w741Copy.noGoClaimed, true);
  // W678 w743 approval-review pin at f94d7265: v3-client help metadata/copy
  // moved again; the w741 block stays historical and this block is current.
  const w743ApprovalReview = VALIDATION.pinRefreshW678W743ApprovalReview;
  assert.equal(w743ApprovalReview.by, 'w678-current-pins-w743-approval-review');
  assert.equal(w743ApprovalReview.task, 'CURRENT-PINS-UX');
  assert.equal(w743ApprovalReview.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w743ApprovalReview.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w743ApprovalReview.baseCommit, 'f94d7265a0d3d47f9635c19b4c4c5b5d98aa8cab');
  assert.deepEqual(w743ApprovalReview.changedPins, ['v3ClientSha256']);
  assert.equal(w743ApprovalReview.v3Client.beforeSha256, w741Copy.v3Client.afterSha256);
  assert.equal(w743ApprovalReview.v3Client.afterSha256, '87ab60f9476e8d1cb3341d1707b63d30801a98cf31c996f803501ca1905efd69');
  assert.equal(w743ApprovalReview.v3Client.beforeBytes, w741Copy.v3Client.bytes);
  assert.equal(w743ApprovalReview.v3Client.bytes, 2881701);
  assert.equal(w743ApprovalReview.v3Client.lines, 33954);
  assert.equal(w743ApprovalReview.helpContentEdited, false);
  assert.equal(w743ApprovalReview.noUiHookChanges, true);
  assert.equal(w743ApprovalReview.h08InventoryUnchanged, true);
  assert.equal(w743ApprovalReview.noGoClaimed, true);
  // W678 w745 F6 owner-hardening pin at 95cc6838: v3-client help metadata/copy
  // moved again; the w743 block stays historical and this block is current.
  const w745OwnerHardening = VALIDATION.pinRefreshW678W745OwnerHardening;
  assert.equal(w745OwnerHardening.by, 'w678-current-pins-w745-owner-hardening');
  assert.equal(w745OwnerHardening.task, 'CURRENT-PINS-UX');
  assert.equal(w745OwnerHardening.baseCommit, '95cc6838a5d21436cca1c880e0bf0f54d6f39ede');
  assert.deepEqual(w745OwnerHardening.changedPins, ['v3ClientSha256']);
  assert.equal(w745OwnerHardening.v3Client.beforeSha256, w743ApprovalReview.v3Client.afterSha256);
  assert.equal(w745OwnerHardening.v3Client.afterSha256, '51a6a020a2ecd9c6c66cfbd62faa43c5aefcf007ee3ee336ab1fe5730bc262bf');
  assert.equal(w745OwnerHardening.v3Client.beforeBytes, w743ApprovalReview.v3Client.bytes);
  assert.equal(w745OwnerHardening.v3Client.bytes, 2882080);
  assert.equal(w745OwnerHardening.v3Client.lines, 33954);
  assert.equal(w745OwnerHardening.helpContentEdited, false);
  assert.equal(w745OwnerHardening.noUiHookChanges, true);
  assert.equal(w745OwnerHardening.h08InventoryUnchanged, true);
  assert.equal(w745OwnerHardening.noGoClaimed, true);
  // STEER integration at 9247c2ee: v3-client grew with the S-02 approval panel
  // and Help prep; w745 stays historical and this block is the current pin.
  const w678Steer = VALIDATION.pinRefreshW678SteerIntegration;
  assert.equal(w678Steer.by, 'w678-current-pins-steer-integration');
  assert.equal(w678Steer.task, 'CURRENT-PINS-UX');
  assert.equal(w678Steer.baseCommit, '9247c2ee3de375674405bea0c6ad88e46ff8fc68');
  assert.deepEqual(w678Steer.changedPins, ['v3ClientSha256']);
  assert.equal(w678Steer.v3Client.beforeSha256, w745OwnerHardening.v3Client.afterSha256);
  assert.equal(w678Steer.v3Client.afterSha256, '5c9922ddaea6bf157f2fa2a4937bedc7127ec41a896be815c12004604b6eaa55');
  assert.equal(w678Steer.v3Client.beforeBytes, w745OwnerHardening.v3Client.bytes);
  assert.equal(w678Steer.v3Client.bytes, 2937681);
  assert.equal(w678Steer.v3Client.lines, 34805);
  assert.equal(w678Steer.helpContentEdited, false);
  assert.equal(w678Steer.noUiHookChanges, false);
  assert.equal(w678Steer.h08InventoryUnchanged, true);
  assert.equal(w678Steer.noGoClaimed, true);
  // W766 / S-01+S-02 UI fixes at 2b51c6ff: v3-client and v3-style moved again;
  // STEER stays historical and this block is the current pin.
  const w766SteerUiFixes = VALIDATION.pinRefreshW678W766SteerUiFixes;
  assert.equal(w766SteerUiFixes.by, 'w678-current-pins-w766-steer-ui-fixes');
  assert.equal(w766SteerUiFixes.task, 'CURRENT-PINS-UX');
  assert.equal(w766SteerUiFixes.baseCommit, '2b51c6ff0bd3e966e1f7b26c6c5ff4aaf5fddfea');
  assert.deepEqual(w766SteerUiFixes.changedPins, ['v3ClientSha256']);
  assert.equal(w766SteerUiFixes.v3Client.beforeSha256, w678Steer.v3Client.afterSha256);
  assert.equal(w766SteerUiFixes.v3Client.afterSha256, '7e6430b4f5cb7eda86e4155db3d7a1c9958e6a6f3ebdc26fa5afc705b19e051a');
  assert.equal(w766SteerUiFixes.v3Client.beforeBytes, w678Steer.v3Client.bytes);
  assert.equal(w766SteerUiFixes.v3Client.bytes, 2973482);
  assert.equal(w766SteerUiFixes.v3Client.lines, 35363);
  assert.equal(w766SteerUiFixes.v3Style.beforeSha256, '972a5c1ac5ea15930cb8dc9f0bab50a59a0dbc875efcfd7203ae0ee2819960de');
  assert.equal(w766SteerUiFixes.v3Style.afterSha256, 'b4a40f9859bde3ca24c2e94cb613a937a368186199bf25f87878c0dc8d4a466c');
  assert.equal(w766SteerUiFixes.v3Style.bytes, 205083);
  assert.equal(w766SteerUiFixes.v3Style.lines, 2512);
  assert.equal(w766SteerUiFixes.helpContentEdited, false);
  assert.equal(w766SteerUiFixes.noUiHookChanges, false);
  assert.equal(w766SteerUiFixes.h08InventoryUnchanged, true);
  assert.equal(w766SteerUiFixes.noGoClaimed, true);
  // MASTER DIRECTIVE 3b39769a: w772 marketplace authz removed the free
  // Validate button in v3-client plus w773/w775 P0 fixes. W766 stays historical.
  const w772W775P0Fixes = VALIDATION.pinRefreshW678W772W775P0Fixes;
  assert.equal(w772W775P0Fixes.by, 'w678-current-pins-w772-w775-p0-fixes');
  assert.equal(w772W775P0Fixes.task, 'CURRENT-PINS-UX');
  assert.equal(w772W775P0Fixes.baseCommit, '3b39769a1487b3f8dc07bb4d5ba8bea757fcaaf3');
  assert.deepEqual(w772W775P0Fixes.changedPins, ['v3ClientSha256']);
  assert.equal(w772W775P0Fixes.v3Client.beforeSha256, w766SteerUiFixes.v3Client.afterSha256);
  assert.equal(w772W775P0Fixes.v3Client.afterSha256, 'bcb37fbc7b7eabfedffbaca06c6363c639df8f42dcc186537f9e50e1e1c0510f');
  assert.equal(w772W775P0Fixes.v3Client.beforeBytes, w766SteerUiFixes.v3Client.bytes);
  assert.equal(w772W775P0Fixes.v3Client.bytes, 2973343);
  assert.equal(w772W775P0Fixes.v3Client.lines, 35363);
  assert.equal(w772W775P0Fixes.helpContentEdited, false);
  assert.equal(w772W775P0Fixes.noUiHookChanges, false);
  assert.equal(w772W775P0Fixes.h08InventoryUnchanged, true);
  assert.equal(w772W775P0Fixes.noGoClaimed, true);
  // Round 237 w827 merge-train mission-view UI wiring: v3-client grew again;
  // W772 stays historical and this block is the current pin.
  const round237 = VALIDATION.pinRefreshW678Round237;
  assert.equal(round237.by, 'w678-current-pins-round-237');
  assert.equal(round237.task, 'CURRENT-PINS-UX');
  assert.equal(round237.baseCommit, '031c7ff64c25ba2be57a3997587d406395b2d1af');
  assert.deepEqual(round237.changedPins, ['v3ClientSha256']);
  assert.equal(round237.v3Client.beforeSha256, w772W775P0Fixes.v3Client.afterSha256);
  assert.equal(round237.v3Client.afterSha256, 'cf8c6f58bb5d66e62365369fff0c7080dbfab1b01943f0b273d7db182b251d85');
  assert.equal(round237.v3Client.beforeBytes, w772W775P0Fixes.v3Client.bytes);
  assert.equal(round237.v3Client.bytes, 3016237);
  assert.equal(round237.v3Client.lines, 35910);
  assert.equal(round237.helpContentEdited, false);
  assert.equal(round237.noUiHookChanges, false);
  assert.equal(round237.h08InventoryUnchanged, true);
  assert.equal(round237.noGoClaimed, true);
  // Round 239 w834 token accounting UI: v3-client moved again; round237 stays
  // historical and this block is the current pin.
  const round239 = VALIDATION.pinRefreshW678Round239;
  assert.equal(round239.by, 'w678-current-pins-round-239');
  assert.equal(round239.task, 'CURRENT-PINS-UX');
  assert.equal(round239.baseCommit, 'd52bef2f93417cdc5e5518a50b6ab6dbd1641187');
  assert.deepEqual(round239.changedPins, ['v3ClientSha256']);
  assert.equal(round239.v3Client.beforeSha256, round237.v3Client.afterSha256);
  assert.equal(round239.v3Client.afterSha256, '813fe132abb0f2cfbd6452a7077c51cd6c3f070a01bfa6158f28fb8fde47770e');
  assert.equal(round239.v3Client.beforeBytes, round237.v3Client.bytes);
  assert.equal(round239.v3Client.bytes, 3061370);
  assert.equal(round239.v3Client.lines, 36574);
  assert.equal(round239.helpContentEdited, false);
  assert.equal(round239.noUiHookChanges, false);
  assert.equal(round239.h08InventoryUnchanged, true);
  assert.equal(round239.noGoClaimed, true);
  // Round 241 w841 Help review UI: v3-client moved again; round239 stays
  // historical and this block is the current pin.
  const round241 = VALIDATION.pinRefreshW678Round241;
  assert.equal(round241.by, 'w678-current-pins-round-241');
  assert.equal(round241.task, 'CURRENT-PINS-UX');
  assert.equal(round241.baseCommit, '0e340dc4270b6deb7f322a67fda81b5816551d4f');
  assert.deepEqual(round241.changedPins, ['v3ClientSha256']);
  assert.equal(round241.v3Client.beforeSha256, round239.v3Client.afterSha256);
  assert.equal(round241.v3Client.afterSha256, '5753e06f035d044ba233fb5057950ab705398dd7f9672a2d7ca9e5cf149a9a24');
  assert.equal(round241.v3Client.beforeBytes, round239.v3Client.bytes);
  assert.equal(round241.v3Client.bytes, 3130037);
  assert.equal(round241.v3Client.lines, 37728);
  assert.equal(round241.helpContentEdited, false);
  assert.equal(round241.noUiHookChanges, false);
  assert.equal(round241.h08InventoryUnchanged, true);
  assert.equal(round241.noGoClaimed, true);
  // Round 242 w844 Budget forecast UI: v3-client moved again; round241 stays
  // historical and this block is the current pin.
  const round242 = VALIDATION.pinRefreshW678Round242;
  assert.equal(round242.by, 'w678-current-pins-round-242');
  assert.equal(round242.task, 'CURRENT-PINS-UX');
  assert.equal(round242.baseCommit, '74f9313ef51eda92bc17caa28d790140ac8055c1');
  assert.deepEqual(round242.changedPins, ['v3ClientSha256']);
  assert.equal(round242.v3Client.beforeSha256, round241.v3Client.afterSha256);
  assert.equal(round242.v3Client.afterSha256, 'b9dfc532e6f7e5089e257a6378bf90929761a6662789d1ca08c7914cb6095904');
  assert.equal(round242.v3Client.beforeBytes, round241.v3Client.bytes);
  assert.equal(round242.v3Client.bytes, 3190513);
  assert.equal(round242.v3Client.lines, 38588);
  assert.equal(round242.helpContentEdited, false);
  assert.equal(round242.noUiHookChanges, false);
  assert.equal(round242.h08InventoryUnchanged, true);
  assert.equal(round242.noGoClaimed, true);
  // Round 243 w847 Storage admission UI: v3-client moved again; round242 stays
  // historical and this block is the current pin.
  const round243 = VALIDATION.pinRefreshW678Round243;
  assert.equal(round243.by, 'w678-current-pins-round-243');
  assert.equal(round243.task, 'CURRENT-PINS-UX');
  assert.equal(round243.baseCommit, '320017227a58f708b1fa1d3fbecf2f46339e8f5a');
  assert.deepEqual(round243.changedPins, ['v3ClientSha256']);
  assert.equal(round243.v3Client.beforeSha256, round242.v3Client.afterSha256);
  assert.equal(round243.v3Client.afterSha256, '028515063f54b9f67f0196d4ed7191010d2dd05faabf05b4f1a273107160321a');
  assert.equal(round243.v3Client.beforeBytes, round242.v3Client.bytes);
  assert.equal(round243.v3Client.bytes, 3258693);
  assert.equal(round243.v3Client.lines, 39549);
  assert.equal(round243.helpContentEdited, false);
  assert.equal(round243.noUiHookChanges, false);
  assert.equal(round243.h08InventoryUnchanged, true);
  assert.equal(round243.noGoClaimed, true);
  // Round 246 w859 Help review store mode/note UI: v3-client moved again;
  // round243 stays historical and this block is the current pin.
  const round246 = VALIDATION.pinRefreshW678Round246;
  assert.equal(round246.by, 'w678-current-pins-round-246');
  assert.equal(round246.task, 'CURRENT-PINS-UX');
  assert.equal(round246.baseCommit, 'd883a948ee5d19f41f13384d9a15bfc1648efe38');
  assert.deepEqual(round246.changedPins, ['v3ClientSha256']);
  assert.equal(round246.v3Client.beforeSha256, round243.v3Client.afterSha256);
  assert.equal(round246.v3Client.afterSha256, 'b620c627b0ab63468e948050a3ffee816ab5f8a396bb03fdc80d9d14527b6efe');
  assert.equal(round246.v3Client.beforeBytes, round243.v3Client.bytes);
  assert.equal(round246.v3Client.bytes, 3264255);
  assert.equal(round246.v3Client.lines, 39602);
  assert.equal(round246.helpContentEdited, false);
  assert.equal(round246.noUiHookChanges, false);
  assert.equal(round246.h08InventoryUnchanged, true);
  assert.equal(round246.noGoClaimed, true);
  // Round 248 w865 usageCoverage warning UI: v3-client moved again;
  // round246 stays historical and this block is the current pin.
  const round248 = VALIDATION.pinRefreshW678Round248;
  assert.equal(round248.by, 'w678-current-pins-round-248');
  assert.equal(round248.task, 'CURRENT-PINS-UX');
  assert.equal(round248.baseCommit, '7152bb3f60fe415957d23f3ed379d618ab91a351');
  assert.deepEqual(round248.changedPins, ['v3ClientSha256']);
  assert.equal(round248.v3Client.beforeSha256, round246.v3Client.afterSha256);
  assert.equal(round248.v3Client.afterSha256, '197f5d4059ad390dc0c71437cebbe350ada44bb8838d401406500f648fe1a310');
  assert.equal(round248.v3Client.beforeBytes, round246.v3Client.bytes);
  assert.equal(round248.v3Client.bytes, 3276905);
  assert.equal(round248.v3Client.lines, 39782);
  assert.equal(round248.helpContentEdited, false);
  assert.equal(round248.noUiHookChanges, false);
  assert.equal(round248.h08InventoryUnchanged, true);
  assert.equal(round248.noGoClaimed, true);
  // Round 251 Vanthor rebrand + Ops Center integration block is now historical;
  // round248 remains historical and round251b is the current pin.
  const round251 = VALIDATION.pinRefreshW678Round251;
  assert.equal(round251.by, 'w678-current-pins-round-251');
  assert.equal(round251.task, 'CURRENT-PINS-UX');
  assert.equal(round251.baseCommit, '43b5aa44eba049fb375174f38befd2285023698d');
  assert.deepEqual(round251.changedPins, ['v3ClientSha256']);
  assert.equal(round251.v3Client.beforeSha256, round248.v3Client.afterSha256);
  assert.equal(round251.v3Client.afterSha256, 'f336ee93a2444e6960ff8d3a6cb44b32ac612209f204412ae44113b75cbcfe3b');
  assert.equal(round251.v3Client.beforeBytes, round248.v3Client.bytes);
  assert.equal(round251.v3Client.bytes, 3343773);
  assert.equal(round251.v3Client.lines, 40767);
  assert.equal(round251.helpContentEdited, false);
  assert.equal(round251.noUiHookChanges, false);
  assert.equal(round251.h08InventoryUnchanged, true);
  assert.equal(round251.noGoClaimed, true);
  // Round 251b W886 Ops UI chrome restore/opsCenterReset guard block is now historical;
  // round251 stays historical and round252 is the current pin.
  const round251b = VALIDATION.pinRefreshW678Round251b;
  assert.equal(round251b.by, 'w678-current-pins-round-251b');
  assert.equal(round251b.task, 'CURRENT-PINS-UX');
  assert.equal(round251b.baseCommit, 'f5f211f873d06654241312df9db280d2028d1f98');
  assert.deepEqual(round251b.changedPins, ['v3ClientSha256']);
  assert.equal(round251b.v3Client.beforeSha256, round251.v3Client.afterSha256);
  assert.equal(round251b.v3Client.afterSha256, '9d95591fe8abcbf596a059f33bfd924b18361e7d9ff515356ff545e1884e7c96');
  assert.equal(round251b.v3Client.beforeBytes, round251.v3Client.bytes);
  assert.equal(round251b.v3Client.bytes, 3345176);
  assert.equal(round251b.v3Client.lines, 40788);
  assert.equal(round251b.helpContentEdited, false);
  assert.equal(round251b.noUiHookChanges, false);
  assert.equal(round251b.h08InventoryUnchanged, true);
  assert.equal(round251b.noGoClaimed, true);
  // Round 252 W889 G2 qualification + W891 Ops Approvals Center + W892 overview: v3-client moved;
  // round251b stays historical and this block is the current pin.
  const round252 = VALIDATION.pinRefreshW678Round252;
  assert.equal(round252.by, 'w678-current-pins-round-252');
  assert.equal(round252.task, 'CURRENT-PINS-UX');
  assert.equal(round252.baseCommit, 'af45d3b9aea761f670e0fe5cb0c1b1cd4512b6a4');
  assert.deepEqual(round252.changedPins, ['v3ClientSha256']);
  assert.equal(round252.v3Client.beforeSha256, round251b.v3Client.afterSha256);
  assert.equal(round252.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256);
  assert.equal(round252.v3Client.afterSha256, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  assert.equal(round252.v3Client.beforeBytes, round251b.v3Client.bytes);
  assert.equal(round252.v3Client.bytes, 3389624);
  assert.equal(round252.v3Client.bytes, Buffer.byteLength(CLIENT));
  assert.equal(round252.v3Client.lines, 41427);
  assert.equal(round252.v3Client.lines, CLIENT.split('\n').length - 1);
  assert.equal(round252.helpContentEdited, false);
  assert.equal(round252.noUiHookChanges, false);
  assert.equal(round252.h08InventoryUnchanged, true);
  assert.equal(round252.noGoClaimed, true);
  assert.equal(w678Wave2.v3Client.beforeLines, 33954);
  assert.equal(w678Wave2.v3Client.lines, 33954);
  assert.equal(w678Wave2.v3Client.lines, 33954);
  assert.deepEqual(w678Wave2.unchangedInputs, w678Vanthor.unchangedInputs);
  assert.equal(w678Wave2.helpContentEdited, false);
  assert.equal(w678Wave2.noUiHookChanges, true);
  assert.equal(w678Wave2.h08InventoryUnchanged, true);
  assert.equal(w678Wave2.reviewUnchanged.reviewed, false);
  assert.equal(w678Wave2.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Wave2.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Wave2.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Wave2.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Wave2.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678VanthorWave2, 'w678-current-pins-vanthor-wave2');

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
  assert.equal(Object.values(perSurface).reduce((sum, n) => sum + n, 0), 42);
  assert.equal(INVENTORY.counts.missingHelpHooks, 42);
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

test('SW-627 live (opt-in) — real Chromium rerun of the unmodified harness at HEAD to a TEMP evidence path reproduces the current-head 1044/997/47 baseline within the documented ±2 Git/Ollama-plugin fixture variance and never overwrites the tracked evidence', { skip: SKIP_LIVE }, () => {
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
    // W761-F8: the tracked 1039/997/42 snapshot is historical (2026-12-23).
    // Post-snapshot integrations at this HEAD add 5 controls (2 sidebar:
    // theme/collapse quick controls for the Vanthor rebrand; 1 Goals
    // disclosure summary; 1 Approvals action; 1 v7-mission control) — all
    // unhooked, so withHelpHook stays 997 and missingHelpHooks becomes 47
    // (95.5% RED). W761-F8 also saw the dialog label Shall -> Vanthor.
    const CURRENT = Object.freeze({
      totalControls: 1044,
      withHelpHook: 997,
      missingHelpHooks: 47,
      helpHookCoveragePercent: 95.5,
      consequential: 179,
      disabled: 20,
      questionMarkTriggerCount: 164,
      helpCenterNameSourceOccurrences: 44,
    });
    const d = live.counts.totalControls - CURRENT.totalControls;
    assert.ok([-2, -1, 0, 1, 2].includes(d), `live total ${live.counts.totalControls} is within the documented ±2 fixture variance of ${CURRENT.totalControls}`);
    assert.equal(live.counts.missingHelpHooks, CURRENT.missingHelpHooks, `live missing hooks stay ${CURRENT.missingHelpHooks} in every fixture variant`);
    assert.equal(live.counts.withHelpHook, live.counts.totalControls - CURRENT.missingHelpHooks, 'live withHelpHook = totalControls - missingHelpHooks');
    assert.equal(live.counts.helpHookCoveragePercent, Number(((live.counts.withHelpHook / live.counts.totalControls) * 100).toFixed(2)));
    assert.equal(live.counts.surfacesWithControls, INVENTORY.counts.surfacesWithControls);
    assert.equal(live.counts.surfacesWithAnyHelpHook, INVENTORY.counts.surfacesWithAnyHelpHook);
    assert.deepEqual(live.counts.surfacesAllMissing, INVENTORY.counts.surfacesAllMissing);
    // The three surfaces that gained the 5 new unhooked controls.
    assert.deepEqual(
      [...live.counts.missingHelpHookSurfaceIds].sort(),
      [...INVENTORY.counts.missingHelpHookSurfaceIds, 'view:goals', 'view:actions', 'settings:v7-mission'].sort(),
      'missing surface ids = the snapshot list plus the three post-snapshot unhooked surfaces',
    );
    assert.equal(live.counts.consequential, CURRENT.consequential + d, 'consequential follows the same ± d fixture row');
    assert.equal(live.counts.disabled, CURRENT.disabled + d, 'disabled follows the same ± d fixture row');
    assert.equal(live.counts.ok, false);
    assert.equal(live.counts.status, 'RED');

    // W761-F8: expected live surfaces = snapshot + the declared post-snapshot
    // deltas (all other surfaces must remain byte-identical).
    const SURFACE_DELTAS = {
      sidebar: { controlCount: 2, missingHelpHooks: 2 },
      'view:goals': { controlCount: 1, missingHelpHooks: 1 },
      'view:actions': { controlCount: 1, missingHelpHooks: 1 },
      'settings:v7-mission': { controlCount: 1, missingHelpHooks: 1 },
    };
    const RENAMED_SURFACES = {
      'dialog:diagnose': { label: 'Diagnose Vanthor', title: 'Diagnose Vanthor — attention' },
    };
    const expectedSurfaces = INVENTORY.inventory.surfaces.map((surface) => {
      const copy = { ...surface };
      const delta = SURFACE_DELTAS[surface.surfaceId];
      if (delta) for (const [key, n] of Object.entries(delta)) copy[key] += n;
      if (RENAMED_SURFACES[surface.surfaceId]) Object.assign(copy, RENAMED_SURFACES[surface.surfaceId]);
      return copy;
    });
    // The Git/Ollama plugin-discovery fixture varies by up to 2 controls
    // between runs (documented in the harness limits). The observed variance
    // changes a plugin card's diagnostics.check button into a disabled
    // settings.plugins.grant button (or back). Exclude only that variable
    // button class from the exact multiset compare; the ±d bounds and the
    // view:plugins:discover surface counts below still gate the variance.
    const isGitPluginVarianceRow = (item) => item.surfaceId === 'view:plugins:discover'
      && item.role === 'button' && item.tag === 'button'
      && (item.helpId === 'diagnostics.check' || item.helpId === 'settings.plugins.grant');
    const stableSurfaces = (surfaces) => surfaces.filter((surface) => surface.surfaceId !== 'view:plugins:discover');
    assert.deepEqual(stableSurfaces(live.inventory.surfaces), stableSurfaces(expectedSurfaces), 'every surface except the Git-plugin discovery surface equals the snapshot plus the declared post-snapshot deltas');
    const liveDiscover = live.inventory.surfaces.find((surface) => surface.surfaceId === 'view:plugins:discover');
    const committedDiscover = expectedSurfaces.find((surface) => surface.surfaceId === 'view:plugins:discover');
    for (const key of ['controlCount', 'withHelpHook', 'consequential', 'disabled']) {
      assert.equal(liveDiscover[key], committedDiscover[key] + d, `view:plugins:discover ${key} moves by the same ±1 fixture delta`);
    }
    assert.equal(liveDiscover.missingHelpHooks, 0);

    const liveTotal = live.counts.totalControls;
    assert.equal(live.negativeControl.baseline.total, liveTotal);
    assert.equal(live.negativeControl.baseline.withHelpHook, live.counts.withHelpHook);
    assert.equal(live.negativeControl.baseline.missingHelpHooks, CURRENT.missingHelpHooks);
    assert.equal(live.negativeControl.baseline.status, 'RED');
    assert.equal(live.negativeControl.oneSyntheticHook.withHelpHook, live.counts.withHelpHook + 1);
    assert.equal(live.negativeControl.oneSyntheticHook.missingHelpHooks, CURRENT.missingHelpHooks - 1);
    assert.equal(live.negativeControl.oneSyntheticHook.status, 'RED');
    assert.equal(live.negativeControl.allSyntheticHooks.status, 'GREEN');

    assert.equal(live.inventory.items.length, liveTotal);
    assert.equal(live.helpUi.questionMarkTriggerCount, CURRENT.questionMarkTriggerCount + d, '? triggers follow the same ±1 fixture row');
    assert.equal(live.helpUi.helpCenterNameSourceOccurrences, CURRENT.helpCenterNameSourceOccurrences, 'Vanthor help-center wording occurrences');
    assert.equal(live.sourceScan.helpCenterNameOccurrences, CURRENT.helpCenterNameSourceOccurrences, 'source scan help-center wording occurrences');
    assert.equal(live.helpUi.dataHelpIdElementsInFinalDom, 443);
    assert.equal(live.helpUi.ariaDescribedByControls, 18);
    assert.equal(live.helpUi.ariaDescribedByHelpControls, 0);
    assert.equal(live.status ?? live.counts.status, 'RED');
    assert.equal(live.screenshots.length, 0);
    assert.equal(live.diagnostics.pageErrors.length, 0);
    assert.equal(live.diagnostics.unexpectedHttpErrors.length, 0);
    const vector = (rows) => rows.map((item) => [item.surfaceId, item.role, item.tag, item.helpId, item.helpHookKind, item.helpHookVia, item.consequential, item.disabled].join('|')).sort();
    const stableItems = (rows) => rows.filter((item) => !isGitPluginVarianceRow(item));
    // The 5 post-snapshot controls in per-row vector form (all unhooked).
    const POST_SNAPSHOT_ITEM_VECTORS = [
      'sidebar|button|button||||false|false',
      'sidebar|searchbox|input||||false|false',
      'view:goals|disclosure-summary|summary||||false|false',
      'view:actions|button|button||||false|false',
      'settings:v7-mission|button|button||||false|false',
    ];
    assert.deepEqual(
      vector(stableItems(live.inventory.items)),
      [...vector(stableItems(ITEMS)), ...POST_SNAPSHOT_ITEM_VECTORS].sort(),
      'per-row hook/class vector equals the snapshot plus exactly the 5 declared post-snapshot controls (Git-plugin variance rows excluded)',
    );
    assert.equal(sha256(readFileSync(INVENTORY_PATH)), before, 'the tracked H08 evidence was not overwritten');
    assert.equal(before, INVENTORY_HASH);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
