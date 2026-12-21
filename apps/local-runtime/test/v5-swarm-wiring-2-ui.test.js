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

test('Wave-2 UI: Engineering Reality receipts are explicit owner-supplied facts, never a command runner', () => {
  hasAll(client, [
    'data-reality-receipt-new="${esc(cap.id)}"',
    'data-reality-receipts="${esc(cap.id)}"',
    "if (t.dataset.realityReceiptNew) { openRealityReceiptModal(t.dataset.realityReceiptNew); return; }",
    "if (t.dataset.realityReceipts) { openRealityReceiptsModal(t.dataset.realityReceipts); return; }",
    'const REALITY_RECEIPT_KINDS = [\'command\', \'test\', \'browser_run\'];',
    'function collectRealityReceiptBody()',
    'function realityReceiptResultHtml(result)',
    'function openRealityReceiptModal(capId)',
    'async function openRealityReceiptsModal(capId, filters = {})',
    'Owner-supplied local receipt — recorded, not independently verified; command was not run by this service.',
    'already recorded — no duplicate evidence added',
    'stale reasons:',
    'Recomputed capability state:',
    'id="reality-receipt-result"',
    'id="rr-incident-wrap" hidden',
    'id="rr-exit-code" type="number" min="0" max="255" step="1"',
    'if (exitCode !== 0) {',
    'body.incident = { state: incidentState, reason: incidentReason };',
    'id="reality-receipts-status"',
    'id="reality-receipts-incident"',
    'No local receipts recorded for this capability',
    'Receipts unavailable',
  ]);
  assert.ok(!/id="rr-exit-code"[^>]*value=/.test(between('function openRealityReceiptModal(capId)', 'async function openRealityReceiptsModal(capId, filters = {})')), 'exit code must not have a default value');

  const collect = between('function collectRealityReceiptBody()', 'function openRealityReceiptModal(capId)');
  hasAll(collect, [
    "if (exitRaw === '') throw new Error('Exit code is required — it is never defaulted.');",
    'if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255)',
    'const outputDigest = ($(\'#rr-digest\')?.value || \'\').trim();',
    'const outputExcerpt = ($(\'#rr-excerpt\')?.value || \'\').trim();',
    'if (confidenceRaw === \'\' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)',
    'const provenance = { source, recordedBy };',
    'if (exitCode !== 0) {',
    'Redact secrets before saving.',
  ]);
  assert.ok(collect.includes('projectId: state.projectId, kind, command, exitCode, outputDigest, outputExcerpt, observedAt, freshnessTtlSeconds, confidence, provenance'), 'body must carry explicit receipt fields and projectId');
  assert.ok(!collect.includes('incident:') || collect.includes('body.incident = { state: incidentState, reason: incidentReason };'), 'incident is attached only for failed receipts');
  assert.ok(collect.indexOf('body.incident =') > collect.indexOf('if (exitCode !== 0) {'), 'incident must be nested inside the failed-receipt branch');
  assert.ok(!client.includes('child_process'), 'shell execution must not be introduced in the client');
  assert.ok(!client.includes('reality/execute') && !client.includes('/receipts/run'), 'no receipt command runner endpoint');

  const modal = between('function openRealityReceiptModal(capId)', 'async function openRealityReceiptsModal(capId, filters = {})');
  assert.ok(modal.includes('post(`/api/v1/reality/capabilities/${encodeURIComponent(capId)}/receipts`, body)'));
  assert.ok(modal.includes('if (r.deduped)') === false && modal.includes("toast(r.deduped ? 'Receipt already recorded — no duplicate evidence added.'"));
  const list = between('async function openRealityReceiptsModal(capId, filters = {})', 'async function loadAutopilot()');
  hasAll(list, [
    'api(`/api/v1/reality/capabilities/${encodeURIComponent(capId)}/receipts?${q.toString()}`)',
    "q.set('status', status);",
    "q.set('incidentLinked', '1');",
    "q.set('projectId', state.projectId);",
    'esc(r.command)',
    'esc(r.outputDigest)',
    'esc(prov.source',
    'esc(prov.recordedBy',
    'esc(r.incident.state',
    'esc(x)',
    'esc(r.outputExcerpt',
    '<code style="word-break:break-all;font-size:11px;">${esc(r.outputDigest)}</code>',
    'stale',
    'fresh',
  ]);
  assert.ok(!list.includes('eval(') && !list.includes('new Function'), 'receipt list must not evaluate data');
});

test('Wave-2 UI: Prompt Autopilot queues only owner-selected read-only plan prompts with dry-run and audit', () => {
  hasAll(client, [
    'function autopilotAuditHtml(run, audit)',
    'function renderAutopilotExecutionResultHtml(r)',
    'async function openAutopilotQueueModal(runId)',
    'function collectAutopilotExecuteBody(dryRun)',
    'async function runAutopilotExecute(runId, dryRun)',
    'if (t.dataset.autopilotQueue) { openAutopilotQueueModal(t.dataset.autopilotQueue); return; }',
    'data-autopilot-queue="${esc(run.id)}"',
    'data-autopilot-exec-gap="${esc(g.id)}"',
    'id="autopilot-exec-max-steps"',
    'min="0" max="10"',
    'id="autopilot-exec-dry-run"',
    'id="autopilot-exec-run"',
    'id="autopilot-exec-result"',
    'Dry run preview',
    'Queue selected plans',
    'read-only plan · $0',
    'owner identity bound server-side',
    'this form never sends an owner or actor id',
    'No code is changed, no work item is created and nothing is auto-remediated or auto-verified.',
    'Dry run preview — no prompt was queued, no gap was linked and no execution audit row was written.',
    'Queued read-only plan prompts only (mode=plan, $0). No work item, code change, automatic remediation or automatic verification is performed.',
    'waiting at $0',
    'Execution audit (',
    'Steps audit (',
    'Execution audit unavailable on this runtime.',
    'Step audit unavailable on this runtime.',
    'data-open-progress="${esc(g.correctivePromptId)}"',
    'data-open-progress="${esc(s.promptId)}"',
  ]);
  const modal = between('async function openAutopilotQueueModal(runId)', 'function collectAutopilotExecuteBody(dryRun)');
  hasAll(modal, [
    'api(\'/api/v1/autopilot/runs/\' + encodeURIComponent(runId))',
    'openGaps.map((g) =>',
    'type="checkbox"',
    '$(\'#autopilot-exec-dry-run\').onclick = () => runAutopilotExecute(runId, true);',
    '$(\'#autopilot-exec-run\').onclick = () => runAutopilotExecute(runId, false);',
    'cycle budget ${esc(config.maxCorrectionCycles ?? \'—\')}',
    'duration ${esc(config.maxDurationMinutes ?? \'—\')}min',
    'A dry run counts previews against maxSteps and projected cycles but writes nothing.',
  ]);
  const collect = between('function collectAutopilotExecuteBody(dryRun)', 'async function runAutopilotExecute(runId, dryRun)');
  hasAll(collect, [
    "if (!state.projectId) throw new Error('Select an explicit project first.');",
    "document.querySelectorAll('[data-autopilot-exec-gap]:checked')",
    "if (!authorizedGapIds.length) throw new Error('Select at least one open gap to authorize.');",
    'const body = { authorizedGapIds, dryRun: Boolean(dryRun), projectId: state.projectId };',
    "if (!Number.isInteger(maxSteps) || maxSteps < 0 || maxSteps > 10) throw new Error('Max steps must be an integer from 0 to 10, or blank.');",
    'body.maxSteps = maxSteps;',
  ]);
  assert.ok(!collect.includes('authorizedBy'), 'autopilot execute body must never send authorizedBy/owner id from the client');
  assert.ok(!modal.includes('authorizedBy'), 'queue modal must not name a client-supplied owner id field');
  assert.ok(modal.includes('README') === false);
  const run = between('async function runAutopilotExecute(runId, dryRun)', 'async function loadHandoffs()');
  hasAll(run, [
    'post(`/api/v1/autopilot/runs/${encodeURIComponent(runId)}/execute`, body)',
    'if (resultEl) resultEl.innerHTML = renderAutopilotExecutionResultHtml(r);',
    'if (!dryRun) await loadAutopilot();',
    'Queue action blocked',
  ]);
  const load = between('async function loadAutopilot()', 'async function autopilotGap(id, body, msg)');
  hasAll(load, [
    '`/api/v1/autopilot/runs/${encodeURIComponent(r.id)}/executions?limit=10`).catch(() => null)',
    '`/api/v1/autopilot/runs/${encodeURIComponent(r.id)}/steps?limit=100`).catch(() => null)',
    'autopilotAuditHtml(r, auditsByRun.get(r.id))',
    'g.correctivePromptId',
  ]);
  assert.ok((load.match(/\/executions/g) || []).length === 1, 'executions audit fetched once per run load');
  assert.ok((load.match(/\/steps\?limit=/g) || []).length === 1, 'steps audit fetched once per run load');
  assert.ok(!load.includes('/execute'), 'loading the view must not execute or queue plans');
  const result = between('function renderAutopilotExecutionResultHtml(r)', 'function autopilotAuditHtml(run, audit)');
  hasAll(result, ['esc(d.gapId', 'esc(d.reasonCode', 'esc(d.reason)', 'esc(d.error)', 'esc(r.executionId', 'esc(r.error)', 'esc(g)']);
});

test('Wave-2 UI: Missions execution ledger shows $0 authorization, steps, evidence, stop and escalations', () => {
  hasAll(client, [
    'function missionExecutionHtml(m)',
    'function missionStepEvidenceHtml(step)',
    'function missionStepActionsHtml(m, e, step)',
    'function missionActorFromCard(el)',
    'data-mission-exec-card="${esc(m.id)}"',
    'data-mission-actor="${esc(m.id)}"',
    'server remains authoritative',
    '$0 spend boundary',
    'records state only',
    'Records state only — no agent, tool, provider, payment or destructive action is run from this ledger. Spend is fixed at $0.',
    'Not owner-authorized yet.',
    'ready steps: ${esc((e.readyStepKeys || []).join(\', \') || \'none\')}',
    'open escalations: ${esc(openEscCount)}',
    'Authorization:</strong> <code>${esc(auth.id)}</code>',
    'Grant limits: maxSpendUsd $0',
    'terminal for this ledger (no resume)',
    'Execution stopped:',
    'Attempts / corrections',
    'Submission evidence',
    'Verification —',
    'Last rejection — cycle',
    'Escalations (${escalations.length})',
    'Execution events in history (${execEvents.length})',
    'data-mission-authorize="${esc(m.id)}"',
    'data-mission-add-steps="${esc(m.id)}"',
    'data-mission-escalate-mission="${esc(m.id)}"',
    'data-mission-stop="${esc(m.id)}"',
    'data-mission-assignee="${esc(step.key)}"',
    'data-mission-assign="${esc(step.key)}"',
    'data-mission-start="${esc(step.key)}"',
    'data-mission-submit="${esc(step.key)}"',
    'data-mission-verify="${esc(step.key)}"',
    'data-mission-escalate="${esc(step.key)}"',
    'data-mission-resolve="${esc(es.id)}"',
    'function openMissionAuthorizeModal(missionId)',
    'function openMissionQueueStepsModal(missionId)',
    'function openMissionSubmitModal(missionId, stepKey, actor)',
    'function openMissionVerifyModal(missionId, stepKey, actor)',
    'function openMissionStopModal(missionId, actor)',
    'function openMissionEscalateModal(missionId, actor, presetStepKey = \'\')',
    'function openMissionResolveModal(missionId, escalationId, actor)',
  ]);
  const panel = between('function missionExecutionHtml(m)', 'function openMissionAuthorizeModal(missionId)');
  hasAll(panel, [
    'const canAuthorize = !auth && !stop && [\'planning\', \'ready\', \'active\', \'monitoring\'].includes(m.missionStatus);',
    'const canStop = !!auth && !stop && ![\'completed\', \'cancelled\'].includes(m.missionStatus) && (e.canPlan || e.canExecute || e.canVerify);',
    'const canEscalate = !!auth && !stop && (e.canPlan || e.canExecute || e.canVerify);',
    'esc(step.title)',
    'esc(step.description)',
    'esc(step.status)',
    'esc(step.assignee',
    'esc(step.blockedReason)',
    'esc(es.reason',
    'esc(es.resolution',
    'esc(ev.summary)',
    'Execution ledger unavailable on this runtime response.',
  ]);
  assert.ok(!panel.includes('${step.title}') && !panel.includes('${es.reason}'), 'service-controlled mission fields must be escaped');
  const actions = between('function missionStepActionsHtml(m, e, step)', 'function missionExecutionHtml(m)');
  hasAll(actions, [
    "if (step.status === 'queued' && e.canPlan) {",
    "if (step.status === 'assigned' && e.canExecute) {",
    "if (step.status === 'in_progress' && e.canExecute)",
    "if (step.status === 'submitted' && e.canVerify)",
    "!['verified', 'blocked'].includes(step.status) && (e.canPlan || e.canExecute || e.canVerify)",
    'ready && !openEsc',
    'disabled',
    'esc(w)',
    'esc(step.assignee',
  ]);
  assert.ok(actions.indexOf('e.canPlan') > 0 && actions.indexOf('e.canExecute') > 0 && actions.indexOf('e.canVerify') > 0);

  const load = between('async function loadMissions()', 'function openMissionModal()');
  hasAll(load, [
    'state.missions = items;',
    '`/api/v1/missions/${encodeURIComponent(m.id)}/execution`',
    'm.execution = e.execution || e;',
    '${missionExecutionHtml(m)}',
    'data-mission-transition="${esc(m.id)}"',
    'data-mission-replan="${esc(m.id)}"',
    'History (${m.history?.length ?? 0})',
  ]);
  assert.ok(!load.includes('startStep') && !load.includes('/start') && !load.includes('/verify'), 'loading missions must never auto-start or auto-verify');

  const auth = between('function openMissionAuthorizeModal(missionId)', 'function addMissionStepRow(item = {})');
  hasAll(auth, [
    'const limits = { maxSpendUsd: 0 };',
    "['mission-auth-max-steps', 'maxSteps', 1, 100]",
    "['mission-auth-max-active', 'maxActiveSteps', 1, 10]",
    "['mission-auth-max-corrections', 'maxCorrectionCycles', 0, 10]",
    'post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/authorize`, { note: note || null, limits, actor, projectId: state.projectId })',
    'const authId = r?.execution?.authorization?.id || r?.authorization?.id || \'\';',
    'Additional spend is fixed at <strong>$0</strong>',
    'Authorize $0 execution',
  ]);
  const queue = between('function openMissionQueueStepsModal(missionId)', 'function openMissionSubmitModal(missionId, stepKey, actor)');
  hasAll(queue, [
    'No automatic or LLM decomposition is performed.',
    'estimatedCostUsd: 0',
    '`/api/v1/missions/${encodeURIComponent(missionId)}/execution/steps`, { steps, actor, authorizationId: e.authorization.id, projectId: state.projectId }',
    "if (!key) throw new Error('Every non-empty row needs a step key.');",
    "if (!steps.length) throw new Error('Add at least one step row.');",
  ]);
  const stepRow = between('function addMissionStepRow(item = {})', 'function openMissionQueueStepsModal(missionId)');
  hasAll(stepRow, ['data-mission-step-field="key"', 'data-mission-step-field="dependsOn"', 'data-mission-step-remove']);
  const submit = between('function openMissionSubmitModal(missionId, stepKey, actor)', 'function openMissionVerifyModal(missionId, stepKey, actor)');
  hasAll(submit, [
    "if (!evidence) throw new Error('Submitting a step requires evidence.');",
    'actualCostUsd: 0',
    'actor, authorizationId: e.authorization.id, projectId: state.projectId',
    '/execution/steps/${encodeURIComponent(stepKey)}/submit',
  ]);
  const verify = between('function openMissionVerifyModal(missionId, stepKey, actor)', 'function openMissionStopModal(missionId, actor)');
  hasAll(verify, [
    "if (decision === 'accept' && !evidence) throw new Error('Accept requires independent evidence.');",
    "if (decision === 'reject' && !evidence && !note) throw new Error('Reject requires a note or evidence.');",
    '/execution/steps/${encodeURIComponent(stepKey)}/verify',
    '{ decision, evidence: evidence || null, note: note || null, actor, authorizationId: e.authorization.id, projectId: state.projectId }',
    'The assignee (${esc(step.assignee || \'—\')}) cannot verify this step.',
  ]);
  const stop = between('function openMissionStopModal(missionId, actor)', 'function openMissionEscalateModal(missionId, actor, presetStepKey = \'\')');
  hasAll(stop, [
    'terminal — no resume',
    "if (!condition) throw new Error('Stop condition is required.');",
    "if (!reason) throw new Error('Stop reason is required.');",
    '`/api/v1/missions/${encodeURIComponent(missionId)}/execution/stop`, { condition, reason, actor, projectId: state.projectId }',
  ]);
  const escalate = between('function openMissionEscalateModal(missionId, actor, presetStepKey = \'\')', 'function openMissionResolveModal(missionId, escalationId, actor)');
  hasAll(escalate, [
    "if (!reason) throw new Error('Escalation reason is required.');",
    '`/api/v1/missions/${encodeURIComponent(missionId)}/execution/escalations`, { condition, reason, stepKey, actor, authorizationId: e.authorization.id, projectId: state.projectId }',
    'Mission-level flag only (no step is blocked)',
  ]);
  const resolve = between('function openMissionResolveModal(missionId, escalationId, actor)', 'const REALITY_DIMENSIONS');
  hasAll(resolve, [
    "if (!resolution) throw new Error('Resolution is required.');",
    '/execution/escalations/${encodeURIComponent(escalationId)}/resolve`, { escalationId, resolution, actor, projectId: state.projectId }',
    'correction-cycle-limit block stays blocked',
  ]);
  const handlers = between("if (state.view === 'missions') {", 'if (state.view === \'objectives\') {');
  hasAll(handlers, [
    'if (t.dataset.missionAuthorize)',
    'if (t.dataset.missionAddSteps)',
    'if (t.dataset.missionAssign)',
    'if (t.dataset.missionStart)',
    'if (t.dataset.missionSubmit)',
    'if (t.dataset.missionVerify)',
    'if (t.dataset.missionStop)',
    'if (t.dataset.missionEscalate)',
    'if (t.dataset.missionEscalateMission)',
    'if (t.dataset.missionResolve)',
    'actor: missionActorFromCard(t)',
    '/execution/steps/${encodeURIComponent(stepKey)}/assign',
    '/execution/steps/${encodeURIComponent(stepKey)}/start',
  ]);
  assert.ok(client.includes("state.missionActors[t.dataset.missionActor] = t.value;"), 'actor label persistence handler exists');
  const create = between('function openMissionModal()', 'async function missionTransition(id, to)');
  hasAll(create, ['id="mission-workforce"', 'workforce: $(\'#mission-workforce\').value.split(\',\').map((s) => s.trim()).filter(Boolean),']);
});

test('Wave-2 UI: Personal Memory export/import uses dry-run preview, explicit mapping and honest dedupe copy', () => {
  hasAll(client, [
    'data-memory-import-open',
    'data-memory-export',
    'data-memory-search',
    'id="memory-export-scope"',
    'id="memory-export-deleted"',
    'id="memory-search-q"',
    'id="memory-search-limit"',
    'id="memory-search-result"',
    'id="memory-import-file"',
    'id="memory-import-preview"',
    'id="memory-import-result"',
    'id="memory-import-dry-run" disabled',
    'id="memory-import-confirm" disabled',
    'function renderMemoryRetrievalHtml(r)',
    'async function runMemorySearch()',
    'async function runMemoryExport()',
    'function renderMemoryImportResultHtml(r)',
    'function memoryImportSourceMapHtml(bundle)',
    'function openMemoryImportModal()',
    'async function runMemoryImport(dryRun)',
    'if (t.hasAttribute(\'data-memory-export\')) { runMemoryExport(); return; }',
    'if (t.hasAttribute(\'data-memory-import-open\')) { openMemoryImportModal(); return; }',
    'if (t.hasAttribute(\'data-memory-search\')) { runMemorySearch(); return; }',
    'Lexical only — no semantic/embedding search.',
    'include deleted tombstones',
    'is not an authenticity signature',
    'dry run — nothing written',
    'expired on import ${esc(c.expiredOnImport ?? 0)}',
    'Skipped — left unchanged (no overwrite or merge)',
    'No entries were skipped.',
    'No entries were imported in this pass.',
    'Preview import (dry run)',
    'Confirm import',
    'data-memory-map-source="${esc(id)}"',
    'Keep same id (must already exist in the destination)',
    'Imported entries',
  ]);
  const retrieval = between('function renderMemoryRetrievalHtml(r)', 'async function runMemorySearch()');
  hasAll(retrieval, ['mode ${esc(r?.mode || \'lexical\')}', 'semantic ${r?.semantic ? \'on\' : \'off\'}', 'match ${esc(r?.match || \'all\')}', 'esc(r.query)', 'esc(t)', 'esc(m.scope', 'esc(m.title', 'esc(m.content', 'score ${esc(m.score ?? 0)}']);
  assert.ok(!retrieval.includes('embedding score') && !retrieval.includes('semantic score'), 'must not imply semantic scoring');
  const search = between('async function runMemorySearch()', 'async function runMemoryExport()');
  hasAll(search, [
    'const qs = new URLSearchParams({ projectId: state.projectId, limit: String(limit) });',
    "if (q.trim()) qs.set('q', q.trim());",
    "await api('/api/v1/memory/retrieve?' + qs.toString())",
    'if (!Number.isInteger(limit) || limit < 1 || limit > 50)',
    'Search unavailable',
  ]);
  const exp = between('async function runMemoryExport()', 'function renderMemoryImportResultHtml(r)');
  hasAll(exp, [
    "q.set('projectId', state.projectId);",
    "q.set('includeDeleted', '1');",
    "api('/api/v1/memory/export' + (q.toString() ? '?' + q.toString() : ''))",
    "downloadBlobText(JSON.stringify(bundle, null, 2), 'application/json'",
    "safeDownloadName('shall-memory-export-' + (scope === 'project' ? state.projectId : 'all'), 'memory-export') + '.json'",
  ]);
  const imp = between('function openMemoryImportModal()', 'const SPEC_STATUSES');
  hasAll(imp, [
    'const file = $(\'#memory-import-file\')?.files?.[0];',
    'const text = await file.text();',
    'bundle = JSON.parse(text);',
    'state.memoryImportBundle = bundle;',
    'data-memory-map-source',
    'post(\'/api/v1/memory/import\', { bundle: state.memoryImportBundle, projectIdMap, dryRun: Boolean(dryRun) })',
    'if (confirmBtn) confirmBtn.disabled = !dryRun;',
    'if (!dryRun) await loadMemory();',
    'Import blocked',
    'Choose a JSON memory bundle first.',
  ]);
  assert.ok(imp.indexOf("$('#memory-import-dry-run').onclick = () => runMemoryImport(true);") > 0);
  assert.ok(imp.indexOf("$('#memory-import-confirm').onclick = () => runMemoryImport(false);") > 0);
  const result = between('function renderMemoryImportResultHtml(r)', 'function memoryImportSourceMapHtml(bundle)');
  hasAll(result, ['esc(s.reason', 'esc(s.id', 'esc(m.title', 'esc(c.imported', 'esc(c.skipped', 'esc(c.expiredOnImport', 'dry run rolled back its simulated inserts']);
});

test('Wave-2 UI: Product Intelligence snapshots, diff, price history, summary and backlog linkage are manual and escaped', () => {
  hasAll(client, [
    'data-market-snapshot-new',
    'data-market-snapshot-diff-run',
    'data-market-intel-filter',
    'if (t.hasAttribute(\'data-market-snapshot-new\')) { openMarketSnapshotModal(); return; }',
    'if (t.hasAttribute(\'data-market-snapshot-diff-run\')) { runMarketSnapshotDiff(); return; }',
    'if (t.hasAttribute(\'data-market-intel-filter\')) {',
    'function marketPriceText(amount, currency, period)',
    'function marketIntelFiltersHtml()',
    'function marketSnapshotsPanelHtml(res)',
    'function syncMarketDiffSelectors()',
    'function marketSnapshotReceiptHtml(r)',
    'function marketSnapshotDiffHtml(d)',
    'function marketPriceHistoryPanelHtml(res)',
    'function marketChangeSummaryHtml(res)',
    'function marketBacklogLinkageHtml(res)',
    'function addMarketSnapshotRow(item = {})',
    'async function loadMarketSnapshotSeed()',
    'function collectMarketSnapshotBody()',
    'async function runMarketSnapshotCapture()',
    'function openMarketSnapshotModal()',
    'async function runMarketSnapshotDiff()',
    'id="market-snapshot-source"',
    'id="market-snapshot-observed"',
    'id="market-snapshot-method"',
    'id="market-snapshot-collected-by"',
    'id="market-snapshot-rows"',
    'id="market-snapshot-result"',
    'id="market-snapshot-add-row"',
    'id="market-snapshot-save"',
    'id="market-diff-source"',
    'id="market-diff-from"',
    'id="market-diff-to"',
    'id="market-snapshot-diff-result"',
    'id="market-intel-track"',
    'id="market-intel-competitor"',
    'id="market-intel-from"',
    'id="market-intel-to"',
    'no URL is fetched, no network call is made and no scheduler runs',
    'Record manual snapshot',
    'Snapshot history &amp; changes',
    'Price history',
    'Change summary',
    'Backlog linkage',
    'Read-only explicit observation_id linkage. Reading this view never creates opportunities, work items or mandatory work; accepted or rejected owner decisions remain owner decisions only.',
    'No snapshots recorded yet.',
    'Snapshot history unavailable on this runtime:',
    'Price history unavailable on this runtime:',
    'Change summary unavailable on this runtime:',
    'Backlog linkage unavailable on this runtime:',
    'snapshot</span>',
    '<span class="badge neutral">manual</span>',
  ]);
  assert.ok(client.includes("if (!amount && amount !== 0)") === false);
  const priceText = between('function marketPriceText(amount, currency, period)', 'function marketFmtValue(value)');
  hasAll(priceText, ["if (amount === null || amount === undefined || amount === '') return 'no price recorded';", "return String(amount) + ' ' + String(currency || '') + (period ? ' / ' + String(period) : '');"]);

  const load = between('async function loadMarket()', 'function openMarketSourceModal()');
  hasAll(load, [
    "api('/api/v1/product-intelligence/snapshots?' + new URLSearchParams({ projectId: state.projectId }).toString()).catch((error) => ({ __error: error.message || 'unavailable' }))",
    "api('/api/v1/product-intelligence/price-history?' + historyQ.toString()).catch((error) => ({ __error: error.message || 'unavailable' }))",
    "api('/api/v1/product-intelligence/change-summary?' + historyQ.toString()).catch((error) => ({ __error: error.message || 'unavailable' }))",
    "api('/api/v1/product-intelligence/backlog-linkage?' + backlogQ.toString()).catch((error) => ({ __error: error.message || 'unavailable' }))",
    "for (const k of ['trackKey', 'competitor', 'from', 'to']) if (filters[k]) historyQ.set(k, filters[k]);",
    "if (filters.trackKey) backlogQ.set('trackKey', filters.trackKey);",
    '${marketIntelFiltersHtml()}',
    '${marketSnapshotsPanelHtml(snapshotsData)}',
    '${marketPriceHistoryPanelHtml(priceHistoryData)}',
    '${marketChangeSummaryHtml(changeSummaryData)}',
    '${marketBacklogLinkageHtml(backlogLinkageData)}',
    'syncMarketDiffSelectors();',
    'o.snapshotId ? `<span class="badge blue">snapshot</span>',
    'esc(o.snapshotId)',
    'esc(o.trackKey',
    'esc(o.observedAt',
    'data-market-snapshot-new>＋ Snapshot',
  ]);
  const modal = between('function openMarketSnapshotModal()', 'async function runMarketSnapshotDiff()');
  hasAll(modal, [
    'loadMarketSnapshotSeed();',
    '$(\'#market-snapshot-add-row\').onclick = () => addMarketSnapshotRow();',
    '$(\'#market-snapshot-save\').onclick = () => runMarketSnapshotCapture();',
  ]);
  const seed = between('async function loadMarketSnapshotSeed()', 'function collectMarketSnapshotBody()');
  hasAll(seed, [
    'const q = new URLSearchParams({ projectId: state.projectId, sourceId, includeItems: \'true\' });',
    "const data = await api('/api/v1/product-intelligence/snapshots?' + q.toString());",
    'const latest = snaps.length ? snaps[snaps.length - 1] : null;',
    'latest.items.forEach((it) => addMarketSnapshotRow(it));',
    'note.textContent =',
    'Latest snapshot unavailable (',
    'addMarketSnapshotRow();',
  ]);
  const collect = between('function collectMarketSnapshotBody()', 'async function runMarketSnapshotCapture()');
  hasAll(collect, [
    "if (!trackKey) throw new Error(`${label}: trackKey is required.`);",
    "if (!statement) throw new Error(`${label}: statement is required.`);",
    'if (priceRaw !== \'\') { priceAmount = Number(priceRaw); if (!Number.isFinite(priceAmount) || priceAmount < 0)',
    'const confidence = confidenceRaw === \'\' ? 0.5 : Number(confidenceRaw);',
    'const item = { trackKey, category: get(\'category\') || PI_CATEGORIES[0], statement, confidence };',
    'const body = { projectId: state.projectId, sourceId, method: $(\'#market-snapshot-method\')?.value || \'manual_check\', collectedBy: ($(\'#market-snapshot-collected-by\')?.value || \'\').trim() || \'owner\', observations };',
    'if (observedAt) body.observedAt = observedAt;',
    "if (!observations.length) throw new Error('Add at least one observation row.');",
  ]);
  const capture = between('async function runMarketSnapshotCapture()', 'function openMarketSnapshotModal()');
  hasAll(capture, [
    "const r = await post('/api/v1/product-intelligence/snapshots', body);",
    'marketSnapshotReceiptHtml(r)',
    'r.replay ? \'Snapshot already recorded — replay returned, nothing inserted.\'',
    'await loadMarket();',
    'Snapshot not recorded',
  ]);
  const diff = between('async function runMarketSnapshotDiff()', 'const DESIGN_TOKEN_TYPES');
  hasAll(diff, [
    "const q = new URLSearchParams({ projectId: state.projectId, sourceId });",
    "if (from) q.set('fromSnapshotId', from); if (to) q.set('toSnapshotId', to);",
    "await api('/api/v1/product-intelligence/snapshot-diff?' + q.toString())",
    'marketSnapshotDiffHtml(d)',
    'Snapshot diff unavailable',
  ]);

  const diffHtml = between('function marketSnapshotDiffHtml(d)', 'function marketPriceHistoryPanelHtml(res)');
  hasAll(diffHtml, [
    'esc(it.trackKey)',
    'esc(it.competitor',
    'esc(it.statement',
    'esc(marketPriceText(it.priceAmount, it.priceCurrency, it.pricePeriod))',
    'esc(c.trackKey)',
    'esc(marketFmtValue(c.before?.[f]))',
    'esc(marketFmtValue(c.after?.[f]))',
    'c.priceChange.amountDelta == null ? \'—\' : esc(c.priceChange.amountDelta)',
    'c.priceChange.percentChange == null ? \'—\' : esc(c.priceChange.percentChange)',
    'esc(marketPriceText(p.from?.amount',
    'esc(d.note)',
    'identical — no changes recorded',
    'No changes recorded between these snapshots.',
    'currency changed',
    'period changed',
  ]);
  const history = between('function marketPriceHistoryPanelHtml(res)', 'function marketChangeSummaryHtml(res)');
  hasAll(history, [
    'esc(marketPriceText(p.priceAmount, p.priceCurrency, p.pricePeriod))',
    'points ${esc(totals.points ?? 0)}',
    'increases ${esc(totals.priceIncreases ?? 0)}',
    'decreases ${esc(totals.priceDecreases ?? 0)}',
    'p.priceChange.amountDelta == null ? \'—\' : esc(p.priceChange.amountDelta)',
    'esc(t.trackKey)',
    'esc(t.sourceId)',
    'esc(res.note',
    'in this window',
  ]);
  const summary = between('function marketChangeSummaryHtml(res)', 'function marketBacklogLinkageHtml(res)');
  hasAll(summary, [
    'price changes ${esc(price.changes ?? 0)}',
    'increases ${esc(price.increases ?? 0)}',
    'decreases ${esc(price.decreases ?? 0)}',
    'esc(e.snapshotId)',
    'esc(e.sourceId)',
    'esc(x)',
    'esc(x.trackKey)',
    'baseline</span>',
    'No included snapshot events for these filters.',
    'esc(res.note',
  ]);
  const linkage = between('function marketBacklogLinkageHtml(res)', 'function addMarketSnapshotRow(item = {})');
  hasAll(linkage, [
    'esc(t.trackKey)',
    'esc(t.sourceId)',
    'esc(o.title || o.id',
    'esc(o.ownerDecision)',
    'esc(o.statement',
    'latestDecision.status',
    'decisionCounts',
    'Unlinked opportunities (${unlinked.length})',
    'Direct manual links (${direct.length})',
    'Tracked observations (${tracks.length})',
    'esc(res.note',
  ]);
  const row = between('function addMarketSnapshotRow(item = {})', 'async function loadMarketSnapshotSeed()');
  hasAll(row, ['data-market-snapshot-field="trackKey"', 'data-market-snapshot-field="category"', 'data-market-snapshot-field="priceAmount"', 'data-market-snapshot-field="confidence"', '${categoryOptions}']);
  assert.ok(!row.includes('${item.'), 'row seeding uses DOM value assignment, not HTML interpolation');
});

test('Wave-2 UI: earlier wave-1 markers and modal defaults remain intact', () => {
  hasAll(client, [
    'data-reality-evidence="${esc(cap.id)}"',
    'data-reality-revision="${esc(cap.id)}"',
    'data-reality-incident="${esc(cap.id)}"',
    'data-autopilot-analyze',
    'data-autopilot-gap-verify="${esc(g.id)}"',
    'data-autopilot-gap-dismiss="${esc(g.id)}"',
    'data-autopilot-plan="${esc(r.id)}"',
    'data-autopilot-stop="${esc(r.id)}"',
    'data-mission-transition="${esc(m.id)}"',
    'data-mission-replan="${esc(m.id)}"',
    'data-memory-new',
    'data-memory-approve="${esc(m.id)}"',
    'data-memory-pin="${esc(m.id)}"',
    'data-memory-delete="${esc(m.id)}"',
    'data-market-source-new',
    'data-market-observation-new',
    'data-market-opportunity-new',
    'data-market-review="${esc(o.id)}"',
    'data-market-decision="accepted"',
    'function openModal(html, { wide = false } = {})',
    'function openWideModal(html) { openModal(html, { wide: true }); }',
  ]);
  assert.ok(!client.includes('data-autopilot-execute-auto'), 'no auto-execute toggle');
  assert.ok(!client.includes('data-reality-run-command'), 'no reality command runner button');
});

test('Wave-2 UI: added renderers escape service-controlled fields', () => {
  const realityResult = between('function realityReceiptResultHtml(result)', 'function collectRealityReceiptBody()');
  hasAll(realityResult, ['esc(receipt.id', 'esc(receipt.kind', 'esc(receipt.exitCode', 'esc(receipt.evidenceId', 'esc(reason)', 'esc(cap.state', 'esc(cap.verifiedState']);
  const realityList = between('async function openRealityReceiptsModal(capId, filters = {})', 'async function loadAutopilot()');
  hasAll(realityList, ['esc(cap?.name', 'esc(r.kind)', 'esc(r.command)', 'esc(r.outputDigest)', 'esc(r.outputExcerpt', 'esc(r.sourceRevision', 'esc(r.environment', 'esc(r.incident.reason']);
  const autopilotResult = between('function renderAutopilotExecutionResultHtml(r)', 'function autopilotAuditHtml(run, audit)');
  hasAll(autopilotResult, ['esc(d.gapId', 'esc(d.reasonCode', 'esc(d.reason)', 'esc(d.error)', 'esc(d.gapType', 'esc(d.promptId', 'esc(r.executionId', 'esc(g)']);
  const autopilotAudit = between('function autopilotAuditHtml(run, audit)', 'async function openAutopilotQueueModal(runId)');
  hasAll(autopilotAudit, ['esc(e.status', 'esc(s.gapId', 'esc(s.promptId)', 'esc(s.reasonCode', 'esc(s.error)', 'esc(run.id)', 'esc(run.status)']);
  const modal = between('async function openAutopilotQueueModal(runId)', 'function collectAutopilotExecuteBody(dryRun)');
  hasAll(modal, ['esc(g.id)', 'esc(g.severity)', 'esc(g.description)', 'esc(g.evidence)', 'esc(g.correctivePromptId)', 'esc(run.id)']);
  const missionEvidence = between('function missionStepEvidenceHtml(step)', 'function missionStepActionsHtml(m, e, step)');
  hasAll(missionEvidence, ['esc(step.submission.evidence', 'esc(step.submission.submittedBy', 'esc(step.submission.summary', 'esc(step.verification.evidence', 'esc(step.verification.verifiedBy', 'esc(step.verification.note', 'esc(step.lastRejection.rejectedBy', 'esc(step.lastRejection.note']);
  const missionPanel = between('function missionExecutionHtml(m)', 'function openMissionAuthorizeModal(missionId)');
  hasAll(missionPanel, ['esc(m.id)', 'esc(auth.id)', 'esc(auth.authorizedBy', 'esc(auth.note)', 'esc(stop.condition', 'esc(stop.reason', 'esc(es.reason', 'esc(ev.summary)']);
  const memoryRetrieval = between('function renderMemoryRetrievalHtml(r)', 'async function runMemorySearch()');
  hasAll(memoryRetrieval, ['esc(r.query)', 'esc(m.title', 'esc(m.content', 'esc(m.scope', 'esc(t)']);
  const memoryImport = between('function renderMemoryImportResultHtml(r)', 'function memoryImportSourceMapHtml(bundle)');
  hasAll(memoryImport, ['esc(s.reason', 'esc(s.id', 'esc(m.title', 'esc(m.id']);
  const priceHistory = between('function marketPriceHistoryPanelHtml(res)', 'function marketChangeSummaryHtml(res)');
  hasAll(priceHistory, ['esc(t.trackKey)', 'esc(t.sourceId)', 'esc(t.latest?.competitor', 'esc(t.latest?.statement', 'esc(res.note']);
  const linkage = between('function marketBacklogLinkageHtml(res)', 'function addMarketSnapshotRow(item = {})');
  hasAll(linkage, ['esc(o.title || o.id', 'esc(o.ownerDecision)', 'esc(o.competitor', 'esc(o.statement', 'esc(res.note']);
  assert.ok(!client.includes('onerror='), 'no inline error handler is introduced');
});
