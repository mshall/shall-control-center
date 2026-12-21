// Optional browser smoke for the V5 swarm UI wiring.
// Uses the existing local-runtime shell with synthetic fixture APIs. No repo
// dependency is added: Playwright is loaded from PLAYWRIGHT_CORE (or the
// already-present /tmp/shall-v3-visual install) only when this script is run.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { createApp } from '../../apps/local-runtime/src/app.js';

const playwrightPath = process.env.PLAYWRIGHT_CORE || '/tmp/shall-v3-visual/node_modules/playwright-core/index.mjs';
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const evidenceFile = new URL('../../reports/evidence/v5-swarm-ui-browser-qa.json', import.meta.url);
const screenshotDir = new URL('../../reports/screenshots/', import.meta.url);
mkdirSync(screenshotDir, { recursive: true });

const XSS = '<img src=x onerror="window.__uiPwned=1">';
const now = '2026-12-21T10:00:00.000Z';
const project = { id: 'p1', name: 'QA Project' };
const checks = [];

const graphSummary = { nodeCount: 3, edgeCount: 2, staleNodes: 1, staleEdges: 0, lastIndexedAt: '2026-12-20T09:00:00.000Z', byType: { prompt_run: 2, acceptance_criterion: 1 } };
const graphPreview = (mode = 'incremental') => ({
  projectId: 'p1', mode, upToDate: false, nodesSeen: 3, edgesSeen: 2, staleNodes: 1, staleEdges: 0,
  changes: { nodes: { created: 1, updated: 1, unchanged: 1, revived: 0 }, edges: { created: 1, updated: 0, unchanged: 1, revived: 0 } },
  sources: { prompt_runs: { scanned: 3, created: 1, updated: 1, unchanged: 1, stale: 1 } },
  changedSources: ['prompt_runs'],
});
const graphIndex = (mode) => ({ projectId: 'p1', mode, indexedAt: now, nodesSeen: 3, edgesSeen: 2, staleNodes: 1, staleEdges: 0, ...graphPreview(mode), summary: graphSummary });
const templates = [{
  id: 'tpl1', name: 'QA Template', version: 2, category: 'saas', description: 'Synthetic startup template', builtin: false,
  config: { productBrief: 'Synthetic brief', requirements: [{ text: 'QA requirement' }], initialBacklog: [{ title: 'QA backlog' }], workforce: [{ role: 'engineer' }] },
}];
const scaffold = {
  format: 'shall-template-scaffold-v1', template: { id: 'tpl1', name: 'QA Template', version: 2, category: 'saas' },
  projectName: 'QA App', packageName: 'qa-app', deterministic: true,
  files: [{ path: 'README.md', bytes: 48, content: '# QA App\n' + XSS + '\n' }, { path: 'src/index.js', bytes: 22, content: 'export const x = 1;\n' }],
  validation: { ok: true, fileCount: 2, totalBytes: 70 }, limits: { maxFiles: 64, maxFileBytes: 262144, maxTotalBytes: 1048576, maxPathLength: 160 },
  contentDigest: 'sha256-qa', writes: 'none', sideEffects: 'none', note: 'Data only; no files written.',
};
const designSystems = [
  { id: 'ds1', name: 'Primary ' + XSS, status: 'draft', direction: 'Warm', tokens: [{ id: 'dt1', tokenType: 'color', name: 'brand.primary', value: null, lightValue: '#123456', darkValue: '#abcdef' }], components: [], annotations: [], review: { readyForReview: true, checks: [] } },
  { id: 'ds2', name: 'Secondary', status: 'draft', direction: 'Cool', tokens: [{ tokenType: 'color', name: 'brand.secondary', value: '#654321' }], components: [], annotations: [], review: { readyForReview: true, checks: [] } },
];
const designCss = {
  systemId: 'ds1', name: 'Primary ' + XSS, status: 'draft', format: 'shall-design-css-v1',
  selectors: { light: ':root', dark: '[data-theme="dark"]' },
  blocks: { light: { selector: ':root', declarations: [{ name: '--shall-color-brand-primary', value: '#123456', tokenId: 'dt1', tokenName: 'brand.primary', tokenType: 'color' }], css: ':root {\n  --shall-color-brand-primary: #123456;\n}\n' }, dark: { selector: '[data-theme="dark"]', declarations: [], css: '' } },
  css: ':root {\n  --shall-color-brand-primary: #123456;\n}\n/* ' + XSS + ' */\n',
  counts: { tokens: 2, emitted: 1, skipped: 1, warnings: 1, lightDeclarations: 1, darkDeclarations: 0 },
  skipped: [{ tokenId: 'dt2', tokenType: 'color', name: 'bad ' + XSS, cssName: null, theme: 'light', reason: 'unsupported_value', detail: 'color value must be a hex color ' + XSS }],
  warnings: [{ tokenId: 'dt3', tokenType: 'color', name: 'warn ' + XSS, cssName: '--shall-color-warn', theme: 'dark', reason: 'dark_value_missing', detail: 'No dark override ' + XSS }],
  policy: 'Deterministic CSS custom-property export of recorded token values only.',
};
const designDiff = {
  format: 'shall-design-token-diff-v1',
  before: { systemId: 'ds1', name: 'Primary', status: 'draft', updatedAt: now, tokenCount: 2 },
  after: { systemId: 'ds2', name: 'Secondary', status: 'draft', updatedAt: now, tokenCount: 2 },
  summary: { added: 1, removed: 1, changed: 1, unchanged: 1, totalBefore: 2, totalAfter: 2, hasChanges: true },
  added: [{ tokenType: 'color', name: 'new.token', value: '#ffffff', lightValue: null, darkValue: null }],
  removed: [{ tokenType: 'color', name: 'old.token', value: '#000000', lightValue: null, darkValue: null }],
  changed: [{ tokenType: 'color', name: 'brand.primary ' + XSS, fields: ['darkValue'], before: { value: null, lightValue: '#123456', darkValue: '#222222 ' + XSS }, after: { value: null, lightValue: '#123456', darkValue: '#333333' } }],
  policy: 'Data-level comparison of recorded token values only.',
};
const policyDelivery = { runId: 'prun_last', findingId: 'pf1', title: 'QA finding ' + XSS, policy: 'notify', channel: 'notification', outcome: 'delivered', reasonCode: 'policy_delivery', reason: 'Owner authorized ' + XSS, projectId: 'p1', notificationId: 'nt1', actionItemId: null, deliveredAt: now };
const policyStatus = {
  lastRun: { runId: 'prun_last', status: 'completed', dryRun: false, finishedAt: now, counts: { examined: 2, delivered: 1, notifications: 1, actions: 0, skipped: 1, failed: 0, alreadyDelivered: 0, previewed: 0 } },
  recentRuns: [{ runId: 'prun_last', status: 'completed', dryRun: false, finishedAt: now, counts: { examined: 2, delivered: 1, skipped: 1, failed: 0 } }],
  recentDeliveries: [policyDelivery], totals: { delivered: 1, notifications: 1, actions: 0, failed: 0 },
};
function policyRun(body) {
  const dry = body.dryRun === true;
  return {
    runId: 'prun_qa', trigger: body.trigger, projectId: body.projectId, actor: body.actor, dryRun: dry,
    authorizedPolicies: body.authorizedPolicies, limits: body.limits, startedAt: now, finishedAt: now, status: 'completed', error: null,
    counts: { examined: 2, delivered: dry ? 0 : 1, notifications: dry ? 0 : 1, actions: 0, skipped: 0, failed: 0, alreadyDelivered: 0, previewed: dry ? 1 : 0 },
    decisions: [{ findingId: 'pf1', fingerprint: 'fp', title: 'QA finding ' + XSS, category: 'quality', severity: 'high', policy: body.authorizedPolicies?.[0] || 'notify', channel: 'notification', outcome: dry ? 'preview' : 'delivered', reasonCode: dry ? 'preview' : 'policy_delivery', reason: 'Owner authorized ' + XSS, notificationId: dry ? null : 'nt1', actionItemId: null, error: null }],
  };
}
const variantGroups = [{
  id: 'vg1', projectId: 'p1', title: 'QA Variants', status: 'comparing', variantType: 'code_implementation', objective: 'Compare synthetic candidates', selectedVariantId: null,
  variants: [
    { id: 'v1', label: 'Alpha ' + XSS, status: 'candidate', agentName: 'agent-a', providerName: 'local', branch: 'variant/alpha', worktreeId: null, measurements: [{ metric: 'usability', value: 8, unit: '/10', subjective: false }] },
    { id: 'v2', label: 'Beta', status: 'candidate', agentName: 'agent-b', providerName: 'local', branch: 'variant/beta', worktreeId: null, measurements: [{ metric: 'usability', value: 7, unit: '/10', subjective: false }] },
  ],
  decisions: [],
}];
const variantPreview = {
  groupId: 'vg1', title: 'QA Variants', variantType: 'code_implementation', status: 'comparing', selectedVariantId: null, generatedFrom: 'recorded_metadata_and_measurements', requiredMetrics: ['usability'],
  variants: [{
    id: 'v1', label: 'Alpha ' + XSS, status: 'candidate', agentName: 'agent-a', providerName: 'local',
    source: { branch: 'variant/alpha', commitRef: 'abc123', worktreeId: null },
    worktree: { linked: false, exists: false, id: null, state: null, active: false, branch: 'variant/alpha', branchMatches: false, projectMatches: false, path: null, repositoryId: null, repositoryName: null },
    preview: { url: null, recorded: false, runtimeChecked: false },
    evidence: { measurementCount: 1, recordedMetrics: ['usability'], missingMetrics: [], subjectiveMetrics: [], requiredMetrics: ['usability'], missingRequiredMetrics: [], evidenceComplete: true },
    measurements: [], gaps: [{ code: 'branch_missing', message: 'Recorded branch metadata missing ' + XSS }],
  }],
  capabilities: { readOnly: true }, policy: 'Deterministic summary of recorded variant metadata and measurements only.',
};
const variantDiff = {
  groupId: 'vg1', title: 'QA Variants', base: { id: 'v1', label: 'Alpha', status: 'candidate' }, candidate: { id: 'v2', label: 'Beta', status: 'candidate' },
  requiredMetrics: ['usability'], summary: { compared: 1, missingBase: 1, missingCandidate: 0, missingBoth: 0, unitMismatch: 0, directionMismatch: 0 },
  metricDiffs: [
    { metric: 'usability', status: 'compared', comparable: true, delta: -1, better: 'base', higherIsBetter: true, unit: '/10', subjective: false, base: { value: 8, unit: '/10' }, candidate: { value: 7, unit: '/10' } },
    { metric: 'test_coverage ' + XSS, status: 'missing_base', comparable: false, delta: null, better: null, higherIsBetter: true, unit: '%', subjective: false, base: null, candidate: { value: 80, unit: '%' } },
  ],
  missingEvidence: { base: ['test_coverage'], candidate: [] }, metadataDiff: [{ field: 'branch', base: 'variant/alpha', candidate: 'variant/beta', changed: true }],
  previews: { runtimeCheck: 'not_performed' }, sourceDiff: { performed: false, changedFiles: null, reason: 'No source snapshots or file-level diff artifacts are recorded; no git diff was executed.' },
  policy: 'Deterministic recorded-data comparison only.',
};
const variantReadiness = {
  groupId: 'vg1', title: 'QA Variants', status: 'blocked', ready: false, manualOnly: true, requiredMetrics: ['usability'], requiredMetricsSource: 'group_union',
  target: { id: 'v1', label: 'Alpha', status: 'candidate', branch: 'variant/alpha', commitRef: 'abc123', worktreeId: null, previewUrl: null, measurementCount: 1 },
  checks: [{ id: 'variant_selected', status: 'block', message: 'Selection decision not recorded ' + XSS }, { id: 'merge_conflicts_unverified', status: 'warn', message: 'Merge conflicts were not checked.' }],
  blockers: [{ code: 'variant_selected', message: 'Selection decision not recorded ' + XSS }],
  warnings: [{ code: 'merge_conflicts_unverified', message: 'Merge conflicts were not checked.' }],
  manualSteps: [{ order: 1, action: 'Clear blockers and re-evaluate readiness.', performedBy: 'human', executed: false }],
  planDigest: 'qa-plan-digest', planDigestAlgorithm: 'sha256', policy: 'Recorded-evidence gate only.',
};
const variantPlanBase = {
  groupId: 'vg1', projectId: 'p1', variantId: 'v1', label: 'Alpha ' + XSS, alreadyLinked: false, action: 'create_isolated_worktree', ready: false, readyForManualCreation: false, existingWorktree: null, repository: null,
  repositoryOptions: [{ id: 'repo1', name: 'Repo One' }, { id: 'repo2', name: 'Repo Two' }],
  branch: { suggested: 'variant/qa-alpha-deadbeef', source: 'generated', collision: false, conflicts: { variants: [], worktrees: [] } },
  worktreePath: { suggested: null, root: null, rootSource: null, collision: false, conflicts: [], checkedOnFilesystem: false },
  commitRef: 'abc123', preview: { url: null, recorded: false, runtimeChecked: false, createsPreview: false },
  blockers: [{ code: 'repository_not_selected', message: 'Select a repository' }], warnings: [{ code: 'not_checked_against_filesystem_or_git', message: 'Filesystem/git not checked' }],
  policy: 'Metadata-only plan; recorded collisions only.',
};
function variantPlan(repositoryId, root) {
  if (!repositoryId) return variantPlanBase;
  return { ...variantPlanBase, ready: true, readyForManualCreation: true, repository: { id: repositoryId, name: repositoryId === 'repo1' ? 'Repo One' : 'Repo Two' }, repositoryOptions: repositoryId === 'repo1' ? [{ id: 'repo1', name: 'Repo One' }] : [{ id: 'repo1', name: 'Repo One' }, { id: 'repo2', name: 'Repo Two' }], worktreePath: { suggested: (root || '/tmp/qa-worktrees') + '/qa-alpha-deadbeef', root: root || '/tmp/qa-worktrees', rootSource: root ? 'explicit_worktreeRoot' : 'derived_from_repository_local_path', collision: false, conflicts: [], checkedOnFilesystem: false }, blockers: [], warnings: [{ code: 'not_checked_against_filesystem_or_git', message: 'Filesystem/git not checked' }] };
}
const analytics = {
  outcomes: { totalVerified: 2 }, paidCostPerVerifiedOutcome: null, paidCostBasis: 'Paid cost uses actual_billed and incremental_spend only.',
  usage: {
    records: 2, totalRetries: 1, tokensInput: 100, tokensOutput: 50, recordsWithoutTokenCounts: 1,
    byCostClass: { actual_billed: { count: 1, amountUsd: 2 }, unavailable: { count: 1, amountUsd: null } },
    provenance: { manualRecords: 1, capturedRecords: 1, capturedBySourceKind: { provider_invoice: 1 }, manualPaidCostUsd: 0, capturedPaidCostUsd: 2 },
  },
  dataLimitations: { note: 'Synthetic QA data only; window capped at latest 1000 rows.' },
  joins: {
    attribution: {
      byModel: [{ provider: 'local', model: 'qwen', outcomes: 1, usageRecords: 1, tokensInput: 100, tokensOutput: 50, totalTokens: 150, recordsWithoutTokenCounts: 0, totalRetries: 1, averageRetriesPerRecord: 1, paidCostUsd: 2, paidUsageRecords: 1, paidCostPerVerifiedOutcome: null, byCostClass: {}, provenance: { manualRecords: 0, capturedRecords: 1 } }],
      byProvider: [{ provider: 'local', outcomes: 1, usageRecords: 1, tokensInput: 100, tokensOutput: 50, totalTokens: 150, recordsWithoutTokenCounts: 0, totalRetries: 1, averageRetriesPerRecord: 1, paidCostUsd: 2, paidUsageRecords: 1, paidCostPerVerifiedOutcome: null, byCostClass: {}, provenance: { manualRecords: 0, capturedRecords: 1 } }],
    },
    workflow: {
      outcomes: { total: 2, linked: 1, unlinked: 1, firstPass: 1, rework: 0, awaitingCompletionEvidence: 0, firstPassRate: 1, firstPassRateDenominator: 1 },
      workItems: { total: 1, firstPass: 1, rework: 0, awaitingCompletionEvidence: 0, firstPassRate: 1, firstPassRateDenominator: 1 },
      cohorts: { first_pass: { outcomes: 1, workItems: 1, usageRecords: 1, totalTokens: 150, paidCostUsd: 2, paidUsageRecords: 1, paidCostPerVerifiedOutcome: 2 } },
      items: [{ workItemId: 'wi1', title: 'QA Work', kind: 'feature', stage: 'done', classification: 'first_pass', outcomes: 1, usageRecords: 1, totalTokens: 150, paidCostUsd: 2, paidCostPerVerifiedOutcome: 2, reworkEvents: 0 }],
      missing: { outcomes: { total: 1, noPrompt: 1 }, usage: { total: 0 } },
      basis: 'First-pass/rework is inferred from recorded stage transitions; it is not an explicit per-outcome pass flag.',
    },
    limitations: ['Group-level attribution only, not causal.'],
  },
};
const outcomeList = { outcomes: [{ id: 'o1', outcomeType: 'verified_feature', agent: 'agent-a', occurredAt: now, verifiedBy: 'qa', evidence: 'Synthetic QA evidence' }] };
const usageList = { usage: [
  { id: 'u1', costClass: 'actual_billed', agent: 'agent-a', model: 'qwen', amountUsd: 2, tokensInput: 100, tokensOutput: 50, durationMs: 1000, retryCount: 1, allocationMethod: null, evidence: 'Invoice line item', provenance: { mode: 'captured', captured: true, sourceKind: 'provider_invoice', sourceReference: 'INV-QA ' + XSS, sourceUrl: 'https://billing.example/inv/1', lineRef: 'L1', currency: 'USD', sourceAmount: 2, amountUsd: 2, converted: false, conversionEvidence: null, capturedAt: now } },
  { id: 'u2', costClass: 'unavailable', agent: 'agent-b', model: null, amountUsd: null, tokensInput: null, tokensOutput: null, durationMs: null, retryCount: 0, allocationMethod: null, evidence: 'Owner note', provenance: { mode: 'manual', captured: false } },
] };

const appRuntime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
const server = serve({ fetch: appRuntime.app.fetch, port: 0, hostname: '127.0.0.1' });
if (!server.listening) await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const requests = [];
const unknown = [];
const pageErrors = [];
const dialogs = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));
page.on('dialog', async (dialog) => { dialogs.push({ type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() }); await dialog.accept('QA App'); });

const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
await page.route('**/api/v1/**', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname;
  const method = request.method();
  let body = null; try { body = request.postDataJSON(); } catch { /* GET */ }
  requests.push({ method, path, query: Object.fromEntries(url.searchParams), body });
  if (method === 'GET' && path === '/api/v1/models') return json(route, 200, { models: [] });
  if (method === 'GET' && path === '/api/v1/projects') return json(route, 200, { projects: [project] });
  if (method === 'GET' && path === '/api/v1/workforce/roles') return json(route, 200, { roles: [] });
  if (method === 'GET' && path === '/api/v1/permissions/status') return json(route, 200, { activeGrants: [] });
  if (method === 'GET' && path === '/api/v1/conversations') return json(route, 200, { conversations: [] });
  if (method === 'GET' && path === '/api/v1/inbox') return json(route, 200, { counts: { open: 0 } });
  if (path === '/api/v1/context-graph/summary') return json(route, 200, graphSummary);
  if (path === '/api/v1/context-graph/nodes') return json(route, 200, { nodes: [{ id: 'n1', nodeType: 'prompt_run', label: 'QA Node ' + XSS, summary: 'Synthetic node', sourceRef: 'prompt:1', sourceId: 's1', metadata: {}, stale: false }] });
  if (path === '/api/v1/context-graph/edges') return json(route, 200, { edges: [] });
  if (path === '/api/v1/context-graph/preview') return json(route, 200, graphPreview(url.searchParams.get('mode') || 'incremental'));
  if (method === 'POST' && path === '/api/v1/context-graph/index') return json(route, 200, graphIndex(body?.mode || 'incremental'));
  if (path === '/api/v1/templates') return json(route, 200, { templates });
  if (path === '/api/v1/templates/tpl1/scaffold') return json(route, 200, { ...scaffold, projectName: url.searchParams.get('projectName') || scaffold.projectName });
  if (path === '/api/v1/templates/tpl1/scaffold/export') return json(route, 200, { ...scaffold, projectName: url.searchParams.get('projectName') || scaffold.projectName });
  if (path === '/api/v1/design/systems') return json(route, 200, { systems: designSystems });
  if (path === '/api/v1/design/systems/ds1/tokens/css') return json(route, 200, designCss);
  if (path === '/api/v1/design/systems/ds1/tokens/diff') return json(route, 200, designDiff);
  if (path === '/api/v1/intelligence/findings') return json(route, 200, { findings: [], summary: { bySeverity: {} } });
  if (path === '/api/v1/intelligence/scan/status') return json(route, 200, { enabled: false, recent: [] });
  if (path === '/api/v1/intelligence/policies/status') return json(route, 200, policyStatus);
  if (path === '/api/v1/intelligence/policies/deliveries') return json(route, 200, { deliveries: [policyDelivery] });
  if (method === 'POST' && path === '/api/v1/intelligence/policies/run') return json(route, 200, policyRun(body || {}));
  if (path === '/api/v1/variants/groups') return json(route, 200, { groups: variantGroups });
  if (path === '/api/v1/variants/groups/vg1/preview') return json(route, 200, variantPreview);
  if (path === '/api/v1/variants/groups/vg1/diff') return json(route, 200, variantDiff);
  if (path === '/api/v1/variants/groups/vg1/adoption-readiness') return json(route, 200, variantReadiness);
  if (path === '/api/v1/variants/groups/vg1/worktree-plan') return json(route, 200, variantPlan(url.searchParams.get('repositoryId') || '', url.searchParams.get('worktreeRoot') || ''));
  if (path === '/api/v1/outcome-economics/analytics') return json(route, 200, analytics);
  if (path === '/api/v1/outcome-economics/outcomes') return json(route, 200, outcomeList);
  if (method === 'GET' && path === '/api/v1/outcome-economics/usage') return json(route, 200, usageList);
  if (method === 'POST' && path === '/api/v1/outcome-economics/usage/capture') {
    if (body?.sourceReference === 'INV-CONFLICT') return json(route, 409, { error: 'capture line already recorded with different values: L1' });
    return json(route, 201, { projectId: 'p1', sourceKind: body?.sourceKind, sourceReference: body?.sourceReference, insertedCount: 1, existingCount: 0, records: [] });
  }
  unknown.push({ method, path });
  return json(route, 404, { error: 'QA fixture missing for ' + method + ' ' + path });
});

async function shot(name) { await page.screenshot({ path: new URL(name, screenshotDir).pathname }); }
async function noXss(scope = '#v3-view, #v3-modal-box') {
  await page.waitForTimeout(80);
  assert.equal(await page.locator(`:is(${scope}) img[src="x"]`).count(), 0, 'fixture image must remain escaped text');
  assert.equal(await page.evaluate(() => window.__uiPwned ?? null), null, 'fixture onerror must never execute');
}
async function nav(view, heading) {
  await page.locator(`#v3-nav [data-view="${view}"]`).click();
  await page.locator('#v3-view h2').filter({ hasText: heading }).waitFor();
}
async function waitForRequest(method, pathPart, predicate = () => true) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) { const found = requests.find((r) => r.method === method && r.path.includes(pathPart) && predicate(r)); if (found) return found; await page.waitForTimeout(30); }
  throw new Error(`request not observed: ${method} ${pathPart}`);
}

try {
  await page.addInitScript(() => {
    localStorage.setItem('shall.v3.mode', 'command');
    localStorage.setItem('shall.v3.project', 'p1');
    localStorage.setItem('shall.v3.locale', 'en');
  });
  await page.goto(`${base}/v3#graph`);
  await page.locator('#v3-view h2').filter({ hasText: 'Context Graph' }).waitFor();
  assert.ok(await page.locator('#v3-view').innerText().then((t) => t.includes('out of date')));
  await noXss();
  await page.locator('[data-graph-preview]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Context Graph index preview' }).waitFor();
  assert.ok((await page.locator('#v3-modal-box').innerText()).includes('Changed sources'));
  await page.locator('#graph-preview-close').click();
  await page.locator('#graph-index-mode').selectOption('full');
  await page.locator('[data-graph-index]').click();
  const indexRequest = await waitForRequest('POST', '/api/v1/context-graph/index');
  assert.equal(indexRequest.body.mode, 'full');
  await page.locator('#v3-view h2').filter({ hasText: 'Context Graph' }).waitFor();
  checks.push('context graph preview badge/modal and full-mode index body');

  await nav('templates', 'Startup Templates');
  await page.locator('[data-template-scaffold="tpl1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Starter files' }).waitFor();
  const summaries = page.locator('#v3-modal-box details summary');
  for (let i = 0; i < await summaries.count(); i++) await summaries.nth(i).click();
  await page.locator('#v3-modal-box pre').nth(1).waitFor({ state: 'visible' });
  const templateModal = await page.locator('#v3-modal-box').innerText();
  assert.ok(templateModal.includes('Preview only — no repository or files were written.'));
  assert.ok(templateModal.includes('README.md') && templateModal.includes('export const x = 1;'));
  await noXss();
  await shot('v5-swarm-ui-template-scaffold.png');
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#template-scaffold-download').click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), 'qa-app.scaffold.json');
  const downloaded = JSON.parse(readFileSync(await download.path(), 'utf8'));
  assert.equal(downloaded.files[0].path, 'README.md');
  assert.ok(dialogs.some((d) => d.type === 'prompt' && d.defaultValue === ''));
  await page.locator('#template-scaffold-close').click();
  checks.push('template scaffold modal, escaped file content and JSON download');

  await nav('design', 'Shall Design Studio');
  await page.locator('[data-design-css="ds1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Design CSS export' }).waitFor();
  const designModal = await page.locator('#v3-modal-box').innerText();
  assert.ok(designModal.includes('skipped 1') && designModal.includes('warnings 1') && designModal.includes('emitted 1'));
  assert.ok(designModal.includes('Skipped tokens (1)') && designModal.includes('Warnings (1)'));
  await noXss();
  await shot('v5-swarm-ui-design-css.png');
  await page.locator('#design-css-close').click();
  await page.locator('[data-design-compare="ds1"]').click();
  await page.locator('#design-compare-against').selectOption('ds2');
  await page.locator('#design-compare-run').click();
  await page.locator('#design-compare-result').filter({ hasText: 'changed 1' }).waitFor();
  const diffText = await page.locator('#design-compare-result').innerText();
  assert.ok(diffText.includes('added 1') && diffText.includes('removed 1') && diffText.includes('No token value changes') === false);
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui-design-diff.png');
  await page.locator('#design-compare-close').click();
  checks.push('design CSS counts/skipped/warnings and token diff picker/summary');

  await nav('intelligence', 'Proactive');
  assert.ok((await page.locator('#v3-view').innerText()).includes('Owner-authorized policy delivery'));
  assert.ok((await page.locator('#v3-view').innerText()).includes('Recent policy deliveries'));
  await noXss();
  await page.locator('[data-proactive-policy-open]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Owner-authorized policy delivery' }).waitFor();
  const checkboxes = await page.locator('#v3-modal-box input[type="checkbox"]').evaluateAll((els) => els.map((el) => el.id));
  assert.deepEqual(checkboxes.sort(), ['proactive-policy-create-backlog', 'proactive-policy-notify', 'proactive-policy-recommend']);
  assert.equal(await page.locator('#v3-modal-box').locator('[value="auto_remediate"], [value="remediate_and_verify"]').count(), 0);
  await page.locator('#proactive-policy-notify').check();
  await page.locator('#proactive-policy-max-deliveries').fill('3');
  await page.locator('#proactive-policy-min-severity').selectOption('high');
  await page.locator('#proactive-policy-max-age-days').fill('30');
  await page.locator('#proactive-policy-dry-run').click();
  await page.locator('#proactive-policy-result').filter({ hasText: 'dry run — nothing written' }).waitFor();
  const dryRequest = await waitForRequest('POST', '/api/v1/intelligence/policies/run', (r) => r.body?.dryRun === true);
  assert.deepEqual(dryRequest.body, { projectId: 'p1', authorizedPolicies: ['notify'], limits: { maxDeliveries: 3, minSeverity: 'high', maxAgeDays: 30 }, dryRun: true, trigger: 'manual', actor: 'owner' });
  assert.ok((await page.locator('#proactive-policy-result').innerText()).includes('Decisions (1)'));
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui-proactive-policy.png');
  await page.locator('#proactive-policy-close').click();
  await page.locator('[data-proactive-policy-open]').click();
  await page.locator('#proactive-policy-create-backlog').check();
  await page.locator('#proactive-policy-run').click();
  await page.locator('#proactive-policy-result').filter({ hasText: 'recorded run' }).waitFor();
  const runRequest = await waitForRequest('POST', '/api/v1/intelligence/policies/run', (r) => r.body?.dryRun === false);
  assert.deepEqual(runRequest.body.authorizedPolicies, ['create_backlog']);
  await page.locator('#proactive-policy-close').click();
  const scanRequests = requests.filter((r) => r.path.includes('/intelligence/scan') && r.method === 'POST');
  assert.equal(scanRequests.length, 0, 'policy runner must never be called by a scan');
  checks.push('proactive owner-only checkboxes/limits, dry-run/run bodies and audit display');

  await nav('variants', 'Variants');
  await page.locator('[data-variant-preview="vg1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Variant preview' }).waitFor();
  const previewText = await page.locator('#v3-modal-box').innerText();
  assert.ok(previewText.includes('Recorded evidence only — no browser preview was executed or verified.'));
  assert.ok(previewText.includes('branch_missing'));
  assert.equal(await page.locator('#v3-modal-box').getByRole('button', { name: /^Adopt/ }).count(), 0);
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui-variants-preview.png');
  await page.locator('#variant-preview-close').click();
  await page.locator('[data-variant-diff="vg1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Variant diff' }).waitFor();
  await page.locator('#variant-diff-run').click();
  await page.locator('#variant-diff-result').filter({ hasText: 'compared 1' }).waitFor();
  const variantDiffText = await page.locator('#variant-diff-result').innerText();
  assert.ok(variantDiffText.includes('not comparable') && variantDiffText.includes('missing base 1'));
  assert.equal(await page.locator('#v3-modal-box').getByRole('button', { name: /^Adopt/ }).count(), 0);
  await page.locator('#variant-diff-close').click();
  await page.locator('[data-variant-readiness="vg1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Recorded-evidence readiness' }).waitFor();
  const readinessText = await page.locator('#v3-modal-box').innerText();
  assert.ok(readinessText.includes('Blockers (1)') && readinessText.includes('Warnings (1)'));
  assert.ok(readinessText.includes('human · not executed') && readinessText.includes('qa-plan-digest'));
  assert.equal(await page.locator('#v3-modal-box').getByRole('button', { name: /^Adopt/ }).count(), 0);
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui-variants-readiness.png');
  await page.locator('#variant-readiness-close').click();
  await page.locator('[data-variant-plan="vg1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Worktree plan' }).waitFor();
  assert.ok((await page.locator('#v3-modal-box').innerText()).includes('Suggestion only — nothing created; filesystem/git not checked.'));
  assert.equal(await page.locator('#variant-plan-repository option').count(), 3);
  await page.locator('#variant-plan-repository').selectOption('repo1');
  await page.locator('#variant-plan-root').fill('/tmp/qa-worktrees');
  await page.locator('#variant-plan-refresh').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'ready for manual worktree creation' }).waitFor();
  const planRequest = await waitForRequest('GET', '/api/v1/variants/groups/vg1/worktree-plan', (r) => r.query.repositoryId === 'repo1');
  assert.equal(planRequest.query.worktreeRoot, '/tmp/qa-worktrees');
  assert.ok((await page.locator('#v3-modal-box').innerText()).includes('/tmp/qa-worktrees/qa-alpha-deadbeef'));
  assert.equal(await page.locator('#v3-modal-box').getByRole('button', { name: /Adopt|Merge|Create worktree/i }).count(), 0);
  await page.locator('#variant-plan-close').click();
  checks.push('variants preview/diff/readiness/worktree-plan safe views, blockers/warnings and no Adopt control');

  await nav('outcomes', 'Outcome Economics');
  await noXss();
  const badges = await page.locator('#v3-view [data-usage-provenance]').evaluateAll((els) => els.map((el) => el.textContent.trim()));
  assert.deepEqual(badges.sort(), ['captured', 'manual']);
  const outcomeText = await page.locator('#v3-view').innerText();
  assert.ok(outcomeText.includes('Attribution efficiency joins') && outcomeText.includes('Workflow first-pass / rework join'));
  assert.ok(outcomeText.includes('No token counts') && outcomeText.includes('Missing joins (unlinked, excluded from rates)'));
  const modelRow = await page.locator('#v3-view table').filter({ hasText: 'local' }).first().locator('tbody tr').first().innerText();
  assert.ok(modelRow.includes('—') && !modelRow.includes('$0'), 'null per-outcome cost stays an em dash');
  await shot('v5-swarm-ui-outcomes-joins.png');
  await page.locator('[data-outcome-capture-new]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Capture usage source' }).waitFor();
  await page.locator('#outcome-capture-source-kind').selectOption('provider_invoice');
  await page.locator('#outcome-capture-source-ref').fill('INV-QA-1');
  await page.locator('#outcome-capture-evidence').fill('Invoice + usage export ' + XSS);
  await page.locator('#outcome-capture-currency').fill('USD');
  await page.locator('#outcome-capture-line-ref').fill('L1');
  await page.locator('#outcome-capture-amount').fill('1.5');
  await page.locator('#outcome-capture-amount-usd').fill('1.5');
  await page.locator('#outcome-capture-tokens-in').fill('100');
  await page.locator('#outcome-capture-tokens-out').fill('50');
  await page.locator('#outcome-capture-duration-ms').fill('1000');
  await page.locator('#outcome-capture-retry-count').fill('1');
  await page.locator('#outcome-capture-save').click();
  await page.locator('#outcome-capture-result').filter({ hasText: 'Source batch accepted' }).waitFor();
  const captureText = await page.locator('#outcome-capture-result').innerText();
  assert.ok(captureText.includes('Inserted 1') && captureText.includes('already existing 0'));
  const captureRequest = await waitForRequest('POST', '/api/v1/outcome-economics/usage/capture');
  assert.equal(captureRequest.body.projectId, 'p1');
  assert.equal(captureRequest.body.sourceKind, 'provider_invoice');
  assert.equal(captureRequest.body.sourceReference, 'INV-QA-1');
  assert.deepEqual(captureRequest.body.rows[0], { lineRef: 'L1', costClass: 'actual_billed', amount: 1.5, amountUsd: 1.5, tokensInput: 100, tokensOutput: 50, durationMs: 1000, retryCount: 1 });
  assert.ok(captureRequest.body.evidence.includes(XSS));
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui-outcomes-capture.png');
  await page.locator('#outcome-capture-source-ref').fill('INV-CONFLICT');
  await page.locator('#outcome-capture-save').click();
  await page.locator('#outcome-capture-result').filter({ hasText: 'Capture blocked' }).waitFor();
  assert.ok((await page.locator('#outcome-capture-result').innerText()).includes('capture line already recorded with different values'));
  await page.locator('#outcome-capture-close').click();
  checks.push('outcomes provenance badges, capture modal payload/result/conflict and joins display');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/v3#outcomes`);
  await page.locator('#v3-view h2').filter({ hasText: 'Outcome Economics' }).waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `narrow viewport horizontal overflow: ${overflow}`);
  await shot('v5-swarm-ui-mobile-outcomes.png');
  checks.push('390px viewport has no document-level horizontal overflow');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  assert.deepEqual(unknown, [], 'no fixture API routes were missing');
  const report = {
    ranAt: new Date().toISOString(),
    browser: 'Chrome headless via Playwright-core (no repo dependency)',
    viewport: '1280x900 plus 390x844 responsive check',
    data: 'synthetic fixtures only; in-memory runtime for static assets',
    checks,
    requestCount: requests.length,
    dialogCount: dialogs.length,
    pageErrors,
    missingFixtures: unknown,
    screenshots: ['v5-swarm-ui-template-scaffold.png', 'v5-swarm-ui-design-css.png', 'v5-swarm-ui-design-diff.png', 'v5-swarm-ui-proactive-policy.png', 'v5-swarm-ui-variants-preview.png', 'v5-swarm-ui-variants-readiness.png', 'v5-swarm-ui-outcomes-joins.png', 'v5-swarm-ui-outcomes-capture.png', 'v5-swarm-ui-mobile-outcomes.png'],
  };
  writeFileSync(evidenceFile, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(`PASS ${checks.length} browser checks\n${checks.map((c) => ' - ' + c).join('\n')}\n`);
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  appRuntime.db.close();
}
