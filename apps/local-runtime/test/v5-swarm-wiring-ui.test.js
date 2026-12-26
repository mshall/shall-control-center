import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const client = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');

function between(start, end) {
  const a = client.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = client.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after start: ${end}`);
  return client.slice(a, b);
}
function hasAll(text, needles) {
  for (const needle of needles) assert.ok(text.includes(needle), `missing literal: ${needle}`);
}

test('UI wiring: Context Graph preview, mode choice and honest incremental counts', () => {
  hasAll(client, [
    'data-graph-preview',
    'id="graph-index-mode"',
    '<option value="incremental">incremental</option>',
    '<option value="full">full</option>',
    'function graphPreviewBadge(preview)',
    "preview.upToDate ? '<span class=\"badge green\">up to date</span>' : '<span class=\"badge orange\">out of date</span>'",
    'function openGraphPreviewModal(p)',
    'Read-only dry run. Nothing was written, marked stale, updated or deleted.',
    'created ${esc(nodes.created ?? 0)} · updated ${esc(nodes.updated ?? 0)} · unchanged ${esc(nodes.unchanged ?? 0)} · revived ${esc(nodes.revived ?? 0)}',
    'changedSources',
    'Last content write ',
    'incremental preview:',
    'data-graph-preview',
    'if (t.hasAttribute(\'data-graph-preview\')) { previewGraphIndex(); return; }',
    "post('/api/v1/context-graph/index', { projectId: state.projectId, mode })",
  ]);
  assert.ok(client.includes('api(`/api/v1/context-graph/preview?projectId=${encodeURIComponent(state.projectId)}&mode=incremental`)'));
  assert.ok(client.includes('api(`/api/v1/context-graph/preview?projectId=${encodeURIComponent(state.projectId)}&mode=${encodeURIComponent(mode)}`)'));
  assert.ok(client.includes("if (t.hasAttribute('data-graph-index'))"));
  assert.ok(client.includes('<button class="btn primary" data-graph-index>Index project</button>'), 'existing Index project button must remain');
});

test('UI wiring: Startup Templates scaffold modal escapes files/content and downloads JSON', () => {
  hasAll(client, [
    'data-template-scaffold="${esc(t.id)}"',
    'data-template-preview="${esc(t.id)}"',
    'data-template-use="${esc(t.id)}"',
    'async function templateScaffold(id)',
    'Preview only — no repository or files were written.',
    '<summary class="small" style="cursor:pointer;"><code>${esc(file.path)}</code> <span class="muted">· ${esc(file.bytes)} bytes</span></summary>',
    '<pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:42vh;overflow:auto;">${esc(file.content)}</pre>',
    'Download scaffold JSON',
    "safeDownloadName(payload.packageName, 'template') + '.scaffold.json'",
    "if (t.dataset.templateScaffold) { templateScaffold(t.dataset.templateScaffold); return; }",
  ]);
  const fn = between('async function templateScaffold(id)', 'async function useTemplate(id)');
  assert.ok(fn.includes('api(`/api/v1/templates/${encodeURIComponent(id)}/scaffold${qs}`)'));
  assert.ok(fn.includes('api(`/api/v1/templates/${encodeURIComponent(id)}/scaffold/export${qs}`)'));
  assert.ok(fn.includes('downloadBlobText(JSON.stringify(payload, null, 2), \'application/json\''));
  assert.ok(!fn.includes('${file.content}</pre>'), 'file content must not be inserted raw');
  assert.ok(!fn.includes('${file.path}</code>'), 'file path must not be inserted raw');
});

test('UI wiring: Design Studio CSS export, picker and token diff use read-only endpoints', () => {
  hasAll(client, [
    'data-design-css="${esc(s.id)}"',
    'data-design-compare="${esc(s.id)}"',
    'data-design-new',
    'data-design-approve',
    'async function openDesignCss(systemId)',
    'function openDesignCompare(systemId)',
    'function designTokenDiffHtml(d)',
    'Token-level CSS custom-property export only — not a screenshot or visual regression, and never edits source.',
    'skipped ${esc(counts.skipped ?? 0)}',
    'warnings ${esc(counts.warnings ?? 0)}',
    'emitted ${esc(counts.emitted ?? 0)}',
    'designCssIssuesHtml(payload.skipped',
    'designCssIssuesHtml(payload.warnings',
    'Nothing emitted — no CSS declarations were generated.',
    'data-design-css',
    'data-design-compare',
    'if (t.dataset.designCss) { openDesignCss(t.dataset.designCss); return; }',
    'if (t.dataset.designCompare) { openDesignCompare(t.dataset.designCompare); return; }',
    'id="design-compare-against"',
    'id="design-compare-run"',
    'function designTokenDiffHtml(d)',
    'added ${esc(s.added ?? 0)}',
    'removed ${esc(s.removed ?? 0)}',
    'changed ${esc(s.changed ?? 0)}',
    'unchanged ${esc(s.unchanged ?? 0)}',
    'No token value changes',
    'before ${esc(s.totalBefore ?? \'—\')} tokens · after ${esc(s.totalAfter ?? \'—\')} tokens',
    'Token-level snapshot diff only — not a screenshot or visual regression, and never edits source.',
  ]);
  const cssFn = between('async function openDesignCss(systemId)', 'function openDesignCompare(systemId)');
  assert.ok(cssFn.includes('api(`/api/v1/design/systems/${encodeURIComponent(systemId)}/tokens/css${projectQuery()}`)'));
  assert.ok(cssFn.includes('${css ? esc(css) : \'Nothing emitted — no CSS declarations were generated.\'}'));
  assert.ok(cssFn.includes('navigator.clipboard.writeText(css)'));
  assert.ok(cssFn.includes("downloadBlobText(css, 'text/css;charset=utf-8'"));
  assert.ok(!cssFn.includes('${css}</pre>'), 'CSS text must not be inserted raw');
  const compareFn = between('function openDesignCompare(systemId)', 'function openDesignSystemModal()');
  assert.ok(compareFn.includes('api(`/api/v1/design/systems/${encodeURIComponent(systemId)}/tokens/diff?${q.toString()}`)'));
  assert.ok(compareFn.includes("const q = new URLSearchParams({ against }); if (state.projectId) q.set('projectId', state.projectId);"));
  assert.ok(client.includes('esc(t.name)'), 'diff must escape token names');
  assert.ok(client.includes('esc(c.before?.[f] ?? \'—\')'), 'diff must escape before values');
  assert.ok(client.includes('esc(c.after?.[f] ?? \'—\')'), 'diff must escape after values');
});

test('UI wiring: Proactive policy runner is explicit, bounded, project-scoped and never auto-remediates', () => {
  const modal = between('function openProactivePolicyModal()', 'async function loadIntelligence()');
  hasAll(modal, [
    'id="proactive-policy-notify"',
    'id="proactive-policy-recommend"',
    'id="proactive-policy-create-backlog"',
    'id="proactive-policy-max-deliveries"',
    'id="proactive-policy-min-severity"',
    'id="proactive-policy-max-age-days"',
    'id="proactive-policy-dry-run"',
    'id="proactive-policy-run"',
    'id="proactive-policy-close"',
    'id="proactive-policy-result"',
    'Manual, project-scoped delivery only.',
    'no automatic remediation, backlog work item, queued prompt or code change is performed.',
    'Dry run preview',
    'Run policy delivery',
  ]);
  assert.ok(!/value="(?:auto_remediate|remediate_and_verify)"/.test(modal), 'no remediation selectable in runner modal');
  assert.ok(!/id="proactive-policy-(?:auto|remediate)/.test(modal), 'no remediation control ids');

  const collect = between('function collectProactivePolicyBody(dryRun)', 'async function runProactivePolicy(dryRun)');
  assert.ok(collect.includes("['notify', 'recommend', 'create_backlog'].filter((policy) =>"));
  assert.ok(collect.includes('maxDeliveries < 0 || maxDeliveries > 100'));
  assert.ok(collect.includes('maxAgeDays < 1 || maxAgeDays > 365'));
  assert.ok(collect.includes('projectId: state.projectId'));
  assert.ok(collect.includes('dryRun: Boolean(dryRun)'));
  assert.ok(collect.includes("trigger: 'manual', actor: 'owner'"));

  const run = between('async function runProactivePolicy(dryRun)', 'function openProactivePolicyModal()');
  assert.ok(run.includes("post('/api/v1/intelligence/policies/run', body)"));
  assert.equal((client.match(/\/api\/v1\/intelligence\/policies\/run/g) || []).length, 1, 'runner POST must have a single explicit call site');
  assert.ok(run.indexOf('/policies/run') > run.indexOf('async function runProactivePolicy'), 'run POST belongs to the owner-triggered function');
  assert.ok(run.includes('proactivePolicyResultHtml(r)'));

  assert.ok(client.includes("data-proactive-policy-open"));
  assert.ok(client.includes("if (t.hasAttribute('data-proactive-policy-open')) { openProactivePolicyModal(); return; }"));
  assert.ok(client.includes("api('/api/v1/intelligence/policies/status').catch(() => null)"));
  assert.ok(client.includes("api('/api/v1/intelligence/policies/deliveries?limit=20').catch(() => null)"));
  assert.ok(client.includes('proactivePolicyAuditHtml(policyStatus, policyDeliveriesData)'));
  assert.ok(client.includes('function proactivePolicyAuditHtml(status, deliveriesData)'));
  assert.ok(client.includes('function proactivePolicyResultHtml(r)'));
  assert.ok(client.includes('esc(d.reasonCode'));
  assert.ok(client.includes('esc(d.title'));

  const loadFn = between('async function loadIntelligence()', 'async function proactiveAction(id, action)');
  assert.ok(!loadFn.includes('/policies/run'), 'loading/scanning must never trigger a policy run');
  const scanLine = client.split('\n').find((line) => line.includes("t.hasAttribute('data-proactive-scan')"));
  assert.ok(scanLine && !scanLine.includes('policies/run'), 'scan button must not invoke policy delivery');
});

test('UI wiring: Variants preview/diff/readiness/worktree plan show safety state without an Adopt button', () => {
  hasAll(client, [
    'data-variant-preview="${esc(g.id)}"',
    'data-variant-diff="${esc(g.id)}"',
    'data-variant-readiness="${esc(g.id)}"',
    'data-variant-plan="${esc(g.id)}"',
    'data-variant-compare="${esc(g.id)}"',
    'data-variant-new',
    'data-variant-select',
    'async function openVariantPreview(groupId)',
    'function openVariantDiff(groupId)',
    'async function openVariantReadiness(groupId)',
    'async function openVariantWorktreePlan(groupId)',
    'Recorded evidence only — no browser preview was executed or verified.',
    'No source files are diffed, no git command is executed and no candidate is automatically adopted.',
    'Human-led review only — this gate is not merge or adoption approval.',
    'Suggestion only — nothing created; filesystem/git not checked.',
    'Missing or incomparable measurements never produce a winner.',
    'not comparable',
    'function variantDiffHtml(d)',
    'function variantWorktreePlanModalHtml(plan, selectedRepositoryId = \'\', worktreeRoot = \'\')',
    'id="variant-plan-repository"',
    'id="variant-plan-root"',
    'id="variant-plan-refresh"',
    'id="variant-diff-run"',
    'id="variant-diff-base"',
    'id="variant-diff-candidate"',
    'if (t.dataset.variantPreview) { openVariantPreview(t.dataset.variantPreview); return; }',
    'if (t.dataset.variantDiff) { openVariantDiff(t.dataset.variantDiff); return; }',
    'if (t.dataset.variantReadiness) { openVariantReadiness(t.dataset.variantReadiness); return; }',
    'if (t.dataset.variantPlan) { openVariantWorktreePlan(t.dataset.variantPlan); return; }',
    'requiredMetrics',
    'variantIssueList(r.blockers',
    'variantIssueList(r.warnings',
    'variantIssueList(plan.blockers',
    'variantIssueList(plan.warnings',
    'planDigest',
    'manualSteps',
    'human · not executed',
  ]);
  assert.ok(client.includes('api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/preview?${q.toString()}`)'));
  assert.ok(client.includes('api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/diff?${q.toString()}`)'));
  assert.ok(client.includes('api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/adoption-readiness?${q.toString()}`)'));
  assert.ok(client.includes('api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/worktree-plan?${q.toString()}`)'));
  assert.ok(client.includes('baseVariantId'));
  assert.ok(client.includes('candidateVariantId'));
  assert.ok(client.includes('requiredMetrics'));
  assert.ok(client.includes('esc(v.label || v.id') || client.includes('esc(v.label)'));
  assert.ok(client.includes('esc(m.metric'));
  assert.ok(client.includes('esc(c.id'));
  assert.ok(!client.includes('data-variant-adopt'), 'no variant adopt button/handler');
  assert.ok(!/<button[^>]*>\s*Adopt\b/i.test(client), 'no button labelled Adopt');
  assert.ok(!/\/adopt(?:\/|\?|`|')/.test(client), 'no client adopt endpoint');
  // W827 added the read-only merge-train Mission view route
  // (/api/v1/v7/local-ci/merge-train/mission-view). It is a GET-only owner
  // projection, not a variant merge endpoint. Strip only that exact known
  // read-only route before the legacy no-client-merge assertion so any other
  // '/merge' path (or a mutation endpoint) still fails closed.
  const clientWithoutMergeTrainMissionView = client.replaceAll('/merge-train/mission-view', '');
  assert.ok(!clientWithoutMergeTrainMissionView.includes('/merge'), 'no client merge endpoint');
});

test('UI wiring: Outcome Economics shows provenance, capture modal and null-safe joins', () => {
  hasAll(client, [
    'data-outcome-capture-new',
    'data-outcome-usage-new',
    'data-outcome-new',
    'function openOutcomeCaptureModal()',
    'function outcomeProvenanceBadge(u)',
    'function outcomeProvenanceDetailsHtml(u)',
    'function outcomeProvenanceSummaryHtml(a)',
    'function outcomeAttributionTable(title, rows, includeModel)',
    'function outcomeWorkflowHtml(w)',
    'function outcomeJoinsHtml(a)',
    'data-usage-provenance="${esc(mode)}"',
    'data-usage-provenance="${esc(mode)}">${mode}</span>',
    "const mode = captured ? 'captured' : 'manual';",
    'Captured provenance ·',
    'sourceReference',
    'lineRef',
    'Capture source',
    'id="outcome-capture-source-kind"',
    'id="outcome-capture-source-ref"',
    'id="outcome-capture-source-url"',
    'id="outcome-capture-currency"',
    'id="outcome-capture-captured-at"',
    'id="outcome-capture-evidence"',
    'id="outcome-capture-line-ref"',
    'id="outcome-capture-row-cost-class"',
    'id="outcome-capture-amount"',
    'id="outcome-capture-amount-usd"',
    'id="outcome-capture-conversion-evidence"',
    'id="outcome-capture-allocation-method"',
    'id="outcome-capture-extra-rows"',
    'id="outcome-capture-result"',
    'id="outcome-capture-save"',
    "if (t.hasAttribute('data-outcome-capture-new')) { openOutcomeCaptureModal(); return; }",
    'insertedCount',
    'existingCount',
    'Capture blocked',
    'a.joins',
    'attribution.byModel',
    'attribution.byProvider',
    'outcomeAttributionTable(\'By model\', attribution.byModel, true)',
    'outcomeAttributionTable(\'By provider\', attribution.byProvider, false)',
    'workflow',
    'w.missing?.outcomes',
    'w.missing?.usage',
    'w.cohorts',
    'w.items',
    'paidCostPerVerifiedOutcome',
    'No recorded attribution groups.',
  ]);
  assert.ok(client.includes("post('/api/v1/outcome-economics/usage/capture', body)"));
  assert.ok(client.includes("const [a, oData, uData] = await Promise.all([api('/api/v1/outcome-economics/analytics' + q)"));
  assert.ok(client.includes('function outcomeMoney(value) { return value === null || value === undefined || value === \'\' ? \'—\' : \'$\' + esc(value); }'));
  assert.ok(client.includes('outcomeMoney(r.paidCostPerVerifiedOutcome)'));
  assert.ok(client.includes('outcomeMoney(c.paidCostPerVerifiedOutcome)'));
  assert.ok(client.includes('outcomeMoney(i.paidCostPerVerifiedOutcome)'));
  assert.ok(!client.includes("'$' + esc(value) : '$0'"), 'null per-outcome cost must not be rendered as zero');
  assert.ok(client.includes('No provider data is fetched, no exchange rate is invented and unavailable amounts stay unavailable.'));
  assert.ok(client.includes('if (costClass !== \'unavailable\') {'), 'unavailable rows must omit monetary fields');
  assert.ok(client.includes('if (!Array.isArray(extra)) throw new Error(\'Additional rows must be a JSON array.\');'));
});

test('UI wiring preserves existing view markers and modal API defaults', () => {
  hasAll(client, [
    'data-graph-index',
    'data-template-preview',
    'data-template-use',
    'data-design-new',
    'data-design-approve',
    'data-variant-new',
    'data-variant-compare',
    'data-variant-select',
    'data-outcome-new',
    'data-outcome-usage-new',
    'data-proactive-scan',
    'function openModal(html, { wide = false } = {})',
    'box.style.width = wide ? \'min(920px, 96vw)\' : \'\';',
    'function openWideModal(html) { openModal(html, { wide: true }); }',
  ]);
  assert.ok(client.includes('<button class="btn primary" data-graph-index>Index project</button>'));
  assert.ok(client.includes('<button class="btn small" data-template-preview="${esc(t.id)}">Preview</button>'));
  assert.ok(client.includes('<button class="btn small primary" data-template-use="${esc(t.id)}">Use template…</button>'));
  assert.ok(client.includes('data-variant-compare="${esc(g.id)}">Compare</button>'));
  assert.ok(client.includes('<button class="btn" data-outcome-usage-new>＋ Record usage</button>'));
  assert.ok(client.includes('<button class="btn primary" data-outcome-new>＋ Record verified outcome</button>'));
  assert.ok(client.includes('<button class="btn primary" data-proactive-scan>'));
});

test('UI wiring escapes service-controlled data in new HTML renderers', () => {
  const templateFn = between('async function templateScaffold(id)', 'async function useTemplate(id)');
  assert.ok(templateFn.includes('esc(file.path)') && templateFn.includes('esc(file.content)') && templateFn.includes('esc(p.projectName'));
  const cssFn = between('async function openDesignCss(systemId)', 'function openDesignCompare(systemId)');
  const cssIssueFn = between('function designCssIssuesHtml(items, empty)', 'function designTokenDiffHtml(d)');
  assert.ok(cssFn.includes('esc(css)') && cssFn.includes('esc(payload.name') && cssIssueFn.includes('esc(x.tokenType'));
  const diffFn = between('function designTokenDiffHtml(d)', 'async function openDesignCss(systemId)');
  assert.ok(diffFn.includes('esc(t.name)') && diffFn.includes('esc(c.name)') && diffFn.includes('esc(c.before?.[f]'));
  const proactiveFn = between('function proactivePolicyAuditHtml(status, deliveriesData)', 'function collectProactivePolicyBody(dryRun)');
  assert.ok(proactiveFn.includes('esc(d.title') && proactiveFn.includes('esc(d.reasonCode') && proactiveFn.includes('esc(r.error'));
  const variantPreviewFn = between('async function openVariantPreview(groupId)', 'function variantDiffHtml(d)');
  assert.ok(variantPreviewFn.includes('esc(v.label || v.id') && variantPreviewFn.includes('esc(source.branch'));
  const variantDiffFn = between('function variantDiffHtml(d)', 'function openVariantDiff(groupId)');
  assert.ok(variantDiffFn.includes('esc(m.metric') && variantDiffFn.includes('esc(m.base') && variantDiffFn.includes('esc(m.candidate'));
  const readinessFn = between('async function openVariantReadiness(groupId)', 'function variantWorktreePlanModalHtml');
  assert.ok(readinessFn.includes('esc(c.message') && readinessFn.includes('esc(r.planDigest'));
  const planFn = between('function variantWorktreePlanModalHtml', 'function bindVariantPlanModal(groupId)');
  assert.ok(planFn.includes('esc(branch.suggested') && planFn.includes('esc(path.suggested') && planFn.includes('esc(plan.label'));
  assert.ok(client.includes('esc(p.sourceReference)') && client.includes('esc(u.evidence)') && client.includes('esc(r.title'));
});
