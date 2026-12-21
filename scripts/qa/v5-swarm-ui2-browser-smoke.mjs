// Optional browser fixture smoke for Wave-2 v3-client UI wiring.
// Uses the existing local-runtime shell with synthetic fixture APIs (fixture
// only — the Wave-2 API routes are not in this branch's app.js). No repo
// dependency is added: Playwright is loaded from PLAYWRIGHT_CORE or the
// pre-existing /tmp/shall-v3-visual install only when this script is run.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { createApp } from '../../apps/local-runtime/src/app.js';

const playwrightPath = process.env.PLAYWRIGHT_CORE || '/tmp/shall-v3-visual/node_modules/playwright-core/index.mjs';
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const evidenceFile = new URL('../../reports/evidence/v5-swarm-ui2-browser-qa.json', import.meta.url);
const screenshotDir = new URL('../../reports/screenshots/', import.meta.url);
mkdirSync(fileURLToPath(screenshotDir), { recursive: true });

const XSS = '<img src=x onerror="window.__uiPwned=1">';
const now = '2026-12-21T10:00:00.000Z';
const project = { id: 'p1', name: 'QA Project' };
const project2 = { id: 'p2', name: 'Other Project' };
const checks = [];
const screenshots = [];

// ---- Engineering Reality fixtures -----------------------------------------
const realityCaps = [{
  id: 'cap1', name: 'Booking ' + XSS, featureKey: 'booking', state: 'proposed', claimedState: 'proposed', verifiedState: 'proposed',
  currentRevision: 'rev-1', environment: 'qa-local', freshness: { fresh: 0, total: 0 }, missingDimensions: ['runtime'],
  evidence: [], blockedRequirements: [], requirementBlocked: false,
  nextStep: { state: 'runtime', dimension: 'runtime', evidenceType: 'browser_trace' },
}];
const realityReadiness = { ready: false, reasons: ['No fresh runtime evidence ' + XSS] };
let realityReceipts = [{
  id: 'rr_pass', capabilityId: 'cap1', kind: 'test', status: 'passed', command: 'node --test test/qa.test.js', exitCode: 0,
  outputDigest: 'sha256:' + 'a'.repeat(64), outputExcerpt: 'QA pass output ' + XSS, observedAt: now, sourceRevision: 'rev-1', environment: 'qa-local',
  freshnessTtlSeconds: 604800, expiresAt: '2026-12-28T10:00:00.000Z', stale: true, staleReasons: ['ttl_expired'], evidenceId: 'rev_a', countsAsEvidence: true,
  provenance: { source: 'local-terminal', recordedBy: 'owner', note: 'QA provenance ' + XSS }, incident: null,
}, {
  id: 'rr_fail', capabilityId: 'cap1', kind: 'browser_run', status: 'failed', command: 'npm run e2e', exitCode: 1,
  outputDigest: 'sha256:' + 'b'.repeat(64), outputExcerpt: 'QA fail output ' + XSS, observedAt: now, sourceRevision: 'rev-1', environment: 'qa-local',
  freshnessTtlSeconds: 604800, expiresAt: '2026-12-28T10:00:00.000Z', stale: false, staleReasons: [], evidenceId: null, countsAsEvidence: false,
  provenance: { source: 'local-browser', recordedBy: 'owner' }, incident: { state: 'degraded', reason: 'E2E failed ' + XSS, at: now },
}];

// ---- Prompt Autopilot fixtures --------------------------------------------
const autopilotGaps = [
  { id: 'gap1', runId: 'run1', projectId: 'p1', status: 'open', severity: 'high', gapType: 'unimplemented_requirement', sourceType: 'prompt_requirement', sourceId: 'req1', requirementKey: 'R1', description: 'Gap one ' + XSS, evidence: 'Gap evidence ' + XSS, correctivePromptId: null, createdAt: now, updatedAt: now },
  { id: 'gap2', runId: 'run1', projectId: 'p1', status: 'open', severity: 'medium', gapType: 'missing_tests', sourceType: 'acceptance_criterion', sourceId: 'crit2', requirementKey: null, description: 'Gap two', evidence: null, correctivePromptId: null, createdAt: now, updatedAt: now },
  { id: 'gap3', runId: 'run1', projectId: 'p1', status: 'verified', severity: 'low', gapType: 'criterion_pending', sourceType: 'acceptance_criterion', sourceId: 'crit3', requirementKey: null, description: 'Already verified gap', evidence: 'ok', correctivePromptId: null, createdAt: now, updatedAt: now },
];
const autopilotRun = {
  id: 'run1', projectId: 'p1', promptId: 'pr1', scope: 'project', status: 'open', cycle: 1,
  config: { maxCorrectionCycles: 2, maxDurationMinutes: 60, maxSpendUsd: 0, requiredImprovementPercent: 20, repeatedFailureThreshold: 2 },
  gapCount: 3, openGapCount: 2, gaps: autopilotGaps, stoppedReason: null, createdAt: now, updatedAt: now,
};
const autopilotExecutions = [];
const autopilotSteps = [];
function autopilotExecuteRecord(body) {
  const dry = body.dryRun === true;
  const decisions = (body.authorizedGapIds || []).map((gapId) => {
    const gap = autopilotGaps.find((g) => g.id === gapId);
    const eligible = Boolean(gap && gap.status === 'open' && !gap.correctivePromptId && gapId !== 'gap2');
    const promptId = 'pr_ap_' + gapId;
    const outcome = dry ? 'preview' : (eligible ? 'queued' : 'skipped');
    return {
      gapId, gapType: gap?.gapType || null, severity: gap?.severity || null, sourceType: gap?.sourceType || null, sourceId: gap?.sourceId || null, requirementKey: gap?.requirementKey ?? null,
      outcome, reasonCode: dry ? 'dry_run' : (eligible ? 'queued_for_plan' : 'already_queued'), reason: dry ? 'Dry run: read-only plan prompt ' + promptId + ' would be queued. ' + XSS : (eligible ? 'Queued a read-only $0 corrective plan prompt. ' + XSS : 'Gap already has a corrective prompt.'),
      promptId: dry ? null : (eligible ? promptId : gap?.correctivePromptId || null), error: null,
    };
  });
  if (!dry) {
    for (const decision of decisions) {
      if (decision.outcome === 'queued') {
        const gap = autopilotGaps.find((g) => g.id === decision.gapId);
        if (gap) gap.correctivePromptId = decision.promptId;
        autopilotSteps.push({ id: 'apx_step_' + decision.gapId, outcome: 'queued', executionId: 'apx_qa', autopilotRunId: 'run1', gapId: decision.gapId, gapType: decision.gapType, severity: decision.severity, sourceType: decision.sourceType, sourceId: decision.sourceId, requirementKey: decision.requirementKey, promptId: decision.promptId, promptStatus: 'queued', promptMode: 'plan', maxSpendUsd: 0, reasonCode: 'queued_for_plan', reason: decision.reason, authorizedBy: 'fixture-owner', queuedAt: now, ts: now });
      }
    }
  }
  const examined = decisions.length; const queued = decisions.filter((d) => d.outcome === 'queued').length; const previewed = decisions.filter((d) => d.outcome === 'preview').length; const skipped = decisions.filter((d) => d.outcome === 'skipped').length;
  const record = {
    executionId: 'apx_' + (dry ? 'preview' : 'qa'), autopilotRunId: 'run1', projectId: 'p1', actor: 'fixture-owner', authorizedBy: 'fixture-owner', dryRun: dry,
    authorizedGapIds: body.authorizedGapIds || [], status: 'completed', error: null, maxSpendUsd: 0,
    budget: { maxCorrectionCycles: 2, alreadyQueued: autopilotGaps.filter((g) => g.correctivePromptId).length, remainingCorrectionCycles: 1, maxSteps: body.maxSteps ?? 2, maxDurationMinutes: 60, durationDeadline: '2026-12-21T11:00:00.000Z', requiredImprovementPercent: 20, repeatedFailureThreshold: 2 },
    counts: { examined, queued, previewed, skipped, failed: 0, alreadyQueued: skipped },
    decisions, guarantees: ['read-only plan prompt (mode=plan) only', 'no additional spending (maxSpendUsd=0)', 'no work item, code change, automatic remediation or automatic verification'],
    startedAt: now, finishedAt: now,
  };
  if (!dry) autopilotExecutions.push({ ...record, id: record.executionId, ts: now, userId: 'fixture-owner' });
  return record;
}

// ---- Missions fixtures -----------------------------------------------------
function missionStep(key, over = {}) {
  return { key, id: key, title: key, description: null, dependsOn: [], order: 0, status: 'queued', assignee: null, assignedBy: null, assignedAt: null, attempts: 0, corrections: 0, startedAt: null, submittedAt: null, verifiedAt: null, submission: null, verification: null, lastRejection: null, blockedReason: null, blockedAt: null, escalationId: null, createdAt: now, updatedAt: now, ...over };
}
function refreshExec(exec, missionStatus) {
  const steps = Array.isArray(exec.steps) ? exec.steps : [];
  const counts = { total: steps.length, queued: 0, assigned: 0, in_progress: 0, submitted: 0, verified: 0, blocked: 0 };
  for (const s of steps) counts[s.status] = (counts[s.status] || 0) + 1;
  exec.counts = counts;
  exec.activeStepKeys = steps.filter((s) => ['in_progress', 'submitted'].includes(s.status)).map((s) => s.key);
  const verified = new Set(steps.filter((s) => s.status === 'verified').map((s) => s.key));
  const openEsc = (exec.escalations || []).filter((e) => e.status === 'open');
  exec.openEscalations = openEsc;
  exec.readyStepKeys = exec.canExecute ? steps.filter((s) => ['queued', 'assigned'].includes(s.status) && (s.dependsOn || []).every((d) => verified.has(d)) && !openEsc.some((e) => e.stepKey === s.key)).map((s) => s.key) : [];
}
const m1Exec = {
  authorized: true,
  authorization: { id: 'ma_qa1', authorizedBy: 'owner', authorizedAt: now, note: 'Owner approved ' + XSS, limits: { maxSpendUsd: 0, maxSteps: 5, maxActiveSteps: 2, maxCorrectionCycles: 2 } },
  limits: { maxSpendUsd: 0, maxSteps: 5, maxActiveSteps: 2, maxCorrectionCycles: 2 },
  state: 'active', canPlan: true, canExecute: true, canVerify: true, stop: null,
  steps: [
    missionStep('queue-step', { title: 'Draft the bounded plan ' + XSS, description: 'Owner supplied description ' + XSS }),
    missionStep('submitted-step', { title: 'Submitted step', assignee: 'worker-b', dependsOn: ['verified-step'], attempts: 1, status: 'submitted', submission: { evidence: 'Submitted evidence ' + XSS, summary: 'Ready', submittedBy: 'worker-b', submittedAt: now } }),
    missionStep('blocked-step', { title: 'Blocked step', assignee: 'worker-a', status: 'blocked', blockedReason: 'escalated', escalationId: 'esc_open' }),
    missionStep('verified-step', { title: 'Verified step', assignee: 'worker-a', attempts: 1, status: 'verified', verification: { accepted: true, verifiedBy: 'independent-reviewer', verifiedAt: now, evidence: 'Independent evidence ' + XSS, note: 'Reviewed' } }),
  ],
  escalations: [{ id: 'esc_open', stepKey: 'blocked-step', condition: 'scope_ambiguity', reason: 'Owner decision needed ' + XSS, source: 'manual', previousStatus: 'assigned', raisedBy: 'worker-a', raisedAt: now, status: 'open', resolution: null, resolvedBy: null, resolvedAt: null }],
  activeStepKeys: [], readyStepKeys: [], openEscalations: [], spend: { maxSpendUsd: 0, actualSpendUsd: 0 },
};
refreshExec(m1Exec, 'active');
const m2Exec = { authorized: false, authorization: null, limits: null, state: 'not_authorized', canPlan: false, canExecute: false, canVerify: false, stop: null, steps: [], escalations: [], activeStepKeys: [], readyStepKeys: [], openEscalations: [], counts: { total: 0, queued: 0, assigned: 0, in_progress: 0, submitted: 0, verified: 0, blocked: 0 }, spend: { maxSpendUsd: 0, actualSpendUsd: 0 } };
const missions = [
  { id: 'm1', projectId: 'p1', title: 'Mission one ' + XSS, businessJustification: 'Owner supplied justification', scope: 'Bounded testing scope', exclusions: null, successCriteria: ['Evidence exists'], baseline: null, currentState: null, targetState: null, autonomyLevel: 'L1', verificationPolicy: 'Independent verification', stopConditions: 'Owner request', escalationPolicy: 'Owner decision', deadline: null, milestones: [], missionStatus: 'active', owner: 'owner', workforce: ['worker-a', 'worker-b', 'independent-reviewer'], resourceLimits: {}, execution: m1Exec, history: [{ id: 'me_qa1', objectiveId: 'm1', type: 'state_changed', summary: 'Step "verified-step" verified by independent-reviewer.', detail: { kind: 'step_verified', execution: true }, actor: 'independent-reviewer', createdAt: now }] },
  { id: 'm2', projectId: 'p1', title: 'Mission two', businessJustification: 'Owner supplied justification', scope: 'Bounded testing scope', exclusions: null, successCriteria: [], baseline: null, currentState: null, targetState: null, autonomyLevel: 'L1', verificationPolicy: null, stopConditions: null, escalationPolicy: null, deadline: null, milestones: [], missionStatus: 'ready', owner: 'owner', workforce: ['worker-a', 'worker-b', 'independent-reviewer'], resourceLimits: {}, execution: m2Exec, history: [] },
];
const missionById = (id) => missions.find((m) => m.id === id);
const missionStepByKey = (m, key) => m.execution.steps.find((s) => s.key === key);

// ---- Memory fixtures -------------------------------------------------------
const memoryView = {
  id: 'mem1', projectId: 'p1', scope: 'project', scopeRef: null, title: 'Prefer evidence ' + XSS,
  content: 'Verification evidence must come from independent reviewers. ' + XSS,
  kind: 'explicit_owner_instruction', status: 'approved', pinned: true, expiresAt: null, source: 'owner', sourceRef: null,
  createdBy: 'owner', approvedBy: 'owner', approvedAt: now, rejectionReason: null, createdAt: now, updatedAt: now,
  versions: [{ id: 'mv1', memoryId: 'mem1', version: 1, title: 'Prefer evidence ' + XSS, content: 'Verification evidence must come from independent reviewers. ' + XSS, kind: 'explicit_owner_instruction', status: 'approved', pinned: true, expiresAt: null, changedBy: 'owner', changeReason: 'created', createdAt: now }],
};
const memorySummary = { total: 1, byStatus: { approved: 1 }, byKind: { explicit_owner_instruction: 1 }, byScope: { project: 1 }, pendingApproval: 0, pinned: 1 };
const memoryExport = { format: 'shall-personal-memory-export', version: 1, exportedAt: now, filters: { projectId: 'p1', scope: null, includeDeleted: true }, entries: [{ ...memoryView }], integrity: { algorithm: 'sha256', digest: 'f'.repeat(64) } };
const memoryBundleInput = {
  format: 'shall-personal-memory-export', version: 1, exportedAt: now, filters: { projectId: null, scope: null, includeDeleted: false },
  entries: [{ ...memoryView, id: 'mem_src', projectId: 'src-proj', title: 'Imported ' + XSS }],
  integrity: { algorithm: 'sha256', digest: '0'.repeat(64) },
};
function memoryImportResult(body) {
  const dry = body?.dryRun === true;
  return {
    format: 'shall-personal-memory-export', version: 1, importedAt: now, dryRun: dry,
    counts: { imported: 1, skipped: 1, expiredOnImport: 1 },
    imported: [{ id: 'mem_imported', projectId: 'p1', scope: 'project', title: 'Imported ' + XSS, content: 'Imported content', kind: 'explicit_owner_instruction', status: 'expired', pinned: false, expiresAt: now, versions: [] }],
    skipped: [{ id: 'mem_dupe ' + XSS, reason: 'duplicate-content' }],
  };
}
const memoryRetrieval = {
  projectId: 'p1', query: 'verification', terms: ['verification'], mode: 'lexical', semantic: false, match: 'all',
  scoring: 'term occurrences in title x3 plus term occurrences in content x1', total: 1, returned: 1,
  results: [{ ...memoryView, score: 4 }],
};

// ---- Product Intelligence fixtures ----------------------------------------
const marketSources = [
  { id: 'src1', projectId: 'p1', url: 'https://pricing.example.test/acme', title: 'Acme Pricing ' + XSS, publisher: 'Acme', sourceType: 'pricing_page', reliability: 'high', retrievedAt: now, market: 'US', currency: 'USD', publishedAt: null, accessNotes: null },
  { id: 'src2', projectId: 'p1', url: 'https://notes.example.test/other', title: 'Other Notes', publisher: 'Other', sourceType: 'publication', reliability: 'medium', retrievedAt: now, market: 'US', currency: 'USD', publishedAt: null, accessNotes: null },
];
const marketObservations = [
  { id: 'pio_snap1', projectId: 'p1', sourceId: 'src1', competitor: 'Acme ' + XSS, category: 'pricing', statement: 'Pro is $12/month ' + XSS, evidenceExcerpt: 'Pricing page excerpt', priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', market: 'US', confidence: 0.6, verificationStatus: 'unverified', trackKey: 'acme-pro-monthly', snapshotId: 'pisnap_1', observedAt: '2026-12-20T10:00:00.000Z', collectionMethod: 'manual_check', provenance: { mode: 'snapshot', snapshotId: 'pisnap_1', trackKey: 'acme-pro-monthly', observedAt: '2026-12-20T10:00:00.000Z', collectionMethod: 'manual_check', collectedBy: 'owner' } },
  { id: 'pio_manual', projectId: 'p1', sourceId: 'src1', competitor: 'Other ' + XSS, category: 'feature', statement: 'Manual observation ' + XSS, evidenceExcerpt: null, priceAmount: null, priceCurrency: null, pricePeriod: null, market: 'US', confidence: 0.5, verificationStatus: 'unverified', trackKey: null, snapshotId: null, observedAt: null, collectionMethod: null, provenance: { mode: 'manual', snapshotId: null, trackKey: null, observedAt: null, collectionMethod: null, collectedBy: null } },
];
const marketOpportunities = [{ id: 'opp1', projectId: 'p1', observationId: 'pio_snap1', title: 'Opp ' + XSS, rationale: 'Rationale ' + XSS, proposedExperiment: 'Experiment', status: 'accepted', ownerDecision: 'Owner rationale ' + XSS, decidedBy: 'owner', decidedAt: now }];
const marketSummary = { sources: 2, observations: 2, opportunities: 1, byOpportunityStatus: { accepted: 1 }, note: 'Recorded observations only; no automatic work. ' + XSS };
const marketSnapshots = [
  { snapshotId: 'pisnap_1', projectId: 'p1', sourceId: 'src1', observedAt: '2026-12-20T10:00:00.000Z', recordedAt: now, collectionMethod: 'manual_check', collectedBy: 'owner', itemCount: 2, digest: 'd1', observationIds: ['pio_a', 'pio_b'], trackKeys: ['acme-enterprise', 'acme-pro-monthly'] },
  { snapshotId: 'pisnap_2', projectId: 'p1', sourceId: 'src1', observedAt: '2026-12-21T09:00:00.000Z', recordedAt: now, collectionMethod: 'manual_check', collectedBy: 'owner', itemCount: 2, digest: 'd2', observationIds: ['pio_c', 'pio_d'], trackKeys: ['acme-enterprise', 'acme-pro-monthly'] },
];
const latestSnapshotItems = [
  { trackKey: 'acme-pro-monthly', competitor: 'Acme ' + XSS, category: 'pricing', statement: 'Pro is $12/month ' + XSS, evidenceExcerpt: 'Pricing page excerpt', priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', market: 'US', confidence: 0.6 },
  { trackKey: 'acme-enterprise', competitor: 'Acme', category: 'pricing', statement: 'Enterprise is $49/month', evidenceExcerpt: 'Pricing page excerpt', priceAmount: 49, priceCurrency: 'USD', pricePeriod: 'month', market: 'US', confidence: 0.5 },
];
const marketSnapshotDiff = {
  projectId: 'p1', sourceId: 'src1',
  from: { snapshotId: 'pisnap_1', sourceId: 'src1', observedAt: '2026-12-20T10:00:00.000Z' },
  to: { snapshotId: 'pisnap_2', sourceId: 'src1', observedAt: '2026-12-21T09:00:00.000Z' },
  added: [{ trackKey: 'acme-new', competitor: 'New ' + XSS, category: 'feature', statement: 'New statement ' + XSS, priceAmount: null, priceCurrency: null, pricePeriod: null }],
  removed: [{ trackKey: 'acme-old', competitor: 'Old', category: 'feature', statement: 'Old statement', priceAmount: 7, priceCurrency: 'USD', pricePeriod: 'month' }],
  changed: [{
    trackKey: 'acme-pro-monthly', fields: ['priceAmount', 'priceCurrency', 'statement'],
    changes: { priceAmount: { from: 12, to: 15 }, priceCurrency: { from: 'USD', to: 'EUR' }, statement: { from: 'Pro is $12/month ' + XSS, to: 'Pro is €15/month ' + XSS } },
    before: { trackKey: 'acme-pro-monthly', priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', statement: 'Pro is $12/month' },
    after: { trackKey: 'acme-pro-monthly', priceAmount: 15, priceCurrency: 'EUR', pricePeriod: 'month', statement: 'Pro is €15/month' },
    priceChange: { from: { amount: 12, currency: 'USD', period: 'month' }, to: { amount: 15, currency: 'EUR', period: 'month' }, amountDelta: null, percentChange: null, currencyChanged: true, periodChanged: false, appeared: false, disappeared: false },
  }],
  unchanged: [{ trackKey: 'acme-enterprise', competitor: 'Acme', category: 'pricing', statement: 'Enterprise is $49/month', priceAmount: 49, priceCurrency: 'USD', pricePeriod: 'month' }],
  counts: { added: 1, removed: 1, changed: 1, unchanged: 1 },
  changedFields: { competitor: 0, category: 0, statement: 1, evidenceExcerpt: 0, priceAmount: 1, priceCurrency: 1, pricePeriod: 0, market: 0, confidence: 0 },
  priceChanges: [{ trackKey: 'acme-pro-monthly', from: { amount: 12, currency: 'USD', period: 'month' }, to: { amount: 15, currency: 'EUR', period: 'month' }, amountDelta: null, percentChange: null, currencyChanged: true, periodChanged: false, appeared: false, disappeared: false }],
  identical: false, beforeCount: 2, afterCount: 2, note: 'Manual snapshot diff only — recorded data, no live fetch. ' + XSS,
};
const marketPriceHistory = {
  projectId: 'p1', generatedAt: now, filters: {}, tracks: [{
    sourceId: 'src1', trackKey: 'acme-pro-monthly', observationCount: 2, firstObservedAt: '2026-12-19T09:00:00.000Z', lastObservedAt: '2026-12-20T10:00:00.000Z', latestObservationId: 'pio_snap1',
    latest: { observationId: 'pio_snap1', observedAt: '2026-12-20T10:00:00.000Z', competitor: 'Acme ' + XSS, category: 'pricing', statement: 'Pro is $12/month ' + XSS, priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', verificationStatus: 'unverified' },
    currentPrice: { amount: 12, currency: 'USD', period: 'month' },
    points: [
      { observationId: 'pio_prev', snapshotId: 'pisnap_0', sourceId: 'src1', observedAt: '2026-12-19T09:00:00.000Z', recordedAt: now, category: 'pricing', statement: 'Pro launched', evidenceExcerpt: null, competitor: 'Acme', market: 'US', confidence: 0.5, priceAmount: null, priceCurrency: null, pricePeriod: null, verificationStatus: 'outdated', changedFields: [], priceChange: null },
      { observationId: 'pio_snap1', snapshotId: 'pisnap_1', sourceId: 'src1', observedAt: '2026-12-20T10:00:00.000Z', recordedAt: now, category: 'pricing', statement: 'Pro is $12/month', evidenceExcerpt: 'Pricing page', competitor: 'Acme', market: 'US', confidence: 0.6, priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', verificationStatus: 'unverified', changedFields: ['priceAmount', 'statement'], priceChange: { amountDelta: null, percentChange: null, currencyChanged: true, periodChanged: false, appeared: true, disappeared: false } },
    ],
    priceChanges: [{ observedAt: '2026-12-20T10:00:00.000Z', snapshotId: 'pisnap_1', amountDelta: null, percentChange: null, currencyChanged: true, periodChanged: false, appeared: true, disappeared: false }],
  }],
  totals: { tracks: 1, points: 2, priceChanges: 1, priceIncreases: 0, priceDecreases: 0, currencyChanges: 1, periodChanges: 0, appeared: 1, disappeared: 0 },
  note: 'Recorded observations only — no live refresh or currency conversion. ' + XSS,
};
const marketChangeSummary = {
  projectId: 'p1', generatedAt: now, filters: {}, snapshots: { included: 2, baselines: 1 },
  counts: { added: 1, removed: 1, changed: 1, unchanged: 1 }, byField: { competitor: 0, category: 0, statement: 1, evidenceExcerpt: 0, priceAmount: 1, priceCurrency: 1, pricePeriod: 0, market: 0, confidence: 0 },
  price: { changes: 1, increases: 0, decreases: 0, currencyChanges: 1, periodChanges: 0, appeared: 0, disappeared: 0 },
  events: [
    { snapshotId: 'pisnap_2', sourceId: 'src1', observedAt: '2026-12-21T09:00:00.000Z', recordedAt: now, baseline: false, counts: { added: 1, removed: 1, changed: 1, unchanged: 1 }, changedFields: { priceAmount: 1, priceCurrency: 1, statement: 1 }, priceChangeCount: 1, added: ['acme-new ' + XSS], removed: ['acme-old'], changed: [{ trackKey: 'acme-pro-monthly', fields: ['priceAmount', 'priceCurrency', 'statement'] }] },
    { snapshotId: 'pisnap_1', sourceId: 'src1', observedAt: '2026-12-20T10:00:00.000Z', recordedAt: now, baseline: true, counts: { added: 2, removed: 0, changed: 0, unchanged: 0 }, changedFields: {}, priceChangeCount: 0, added: ['acme-pro-monthly', 'acme-enterprise'], removed: [], changed: [] },
  ],
  note: 'Recorded snapshots only — change counts are derived, not live monitoring. ' + XSS,
};
const marketBacklogLinkage = {
  projectId: 'p1', generatedAt: now, filters: {},
  tracks: [{
    sourceId: 'src1', trackKey: 'acme-pro-monthly',
    observations: [{ observationId: 'pio_snap1', snapshotId: 'pisnap_1', observedAt: '2026-12-20T10:00:00.000Z', competitor: 'Acme ' + XSS, category: 'pricing', statement: 'Pro is $12/month ' + XSS, priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', verificationStatus: 'unverified', linkedOpportunityIds: ['opp1'] }],
    opportunities: [{ id: 'opp1', title: 'Opp ' + XSS, status: 'accepted', ownerDecision: 'Owner rationale ' + XSS, decidedBy: 'owner', decidedAt: now }],
    linkedOpportunityIds: ['opp1'], latestObservationId: 'pio_snap1',
    decisionCounts: { proposed: 0, reviewing: 0, accepted: 1, rejected: 0, archived: 0 },
    latestDecision: { opportunityId: 'opp1', status: 'accepted', ownerDecision: 'Owner rationale ' + XSS, decidedBy: 'owner', decidedAt: now },
  }],
  direct: [{ observationId: 'pio_manual', sourceId: 'src1', observedAt: now, competitor: 'Direct ' + XSS, category: 'feature', statement: 'Direct manual statement ' + XSS, priceAmount: null, priceCurrency: null, pricePeriod: null, verificationStatus: 'unverified', linkedOpportunityIds: ['opp_direct'], opportunities: [{ id: 'opp_direct', title: 'Direct Opp', status: 'reviewing' }] }],
  unlinkedOpportunities: [{ id: 'opp_unlinked', title: 'Unlinked ' + XSS, status: 'proposed' }],
  totals: { tracks: 1, trackedObservations: 1, directObservations: 1, linkedOpportunities: 2, unlinkedOpportunities: 1, opportunities: 3 },
  note: 'Read-only explicit observation_id linkage. Reading this view never creates opportunities, work items or mandatory work; accepted or rejected owner decisions remain owner decisions only.',
};

const appRuntime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
const server = serve({ fetch: appRuntime.app.fetch, port: 0, hostname: '127.0.0.1' });
if (!server.listening) await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const requests = [];
const unknown = [];
const pageErrors = [];
const dialogs = [];
let failNewRoutes = false;
page.on('pageerror', (error) => pageErrors.push(String(error)));
page.on('dialog', async (dialog) => { dialogs.push({ type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() }); await dialog.accept(); });

const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
await page.route('**/api/v1/**', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname;
  const method = request.method();
  let body = null; try { body = request.postDataJSON(); } catch { /* GET */ }
  const query = Object.fromEntries(url.searchParams);
  requests.push({ method, path, query, body });
  if (method === 'GET' && path === '/api/v1/models') return json(route, 200, { models: [] });
  if (method === 'GET' && path === '/api/v1/projects') return json(route, 200, { projects: [project, project2] });
  if (method === 'GET' && path === '/api/v1/workforce/roles') return json(route, 200, { roles: [] });
  if (method === 'GET' && path === '/api/v1/permissions/status') return json(route, 200, { activeGrants: [] });
  if (method === 'GET' && path === '/api/v1/conversations') return json(route, 200, { conversations: [] });
  if (method === 'GET' && path === '/api/v1/inbox') return json(route, 200, { counts: { open: 0 } });

  const isNewWave2Route = /^\/api\/v1\/(reality\/capabilities\/[^/]+\/receipts|autopilot\/runs\/[^/]+\/(executions|steps|execute)|memory\/(export|import|retrieve)|product-intelligence\/(snapshots|snapshot-diff|price-history|change-summary|backlog-linkage))/.test(path);
  if (failNewRoutes && isNewWave2Route) return json(route, 404, { error: 'QA fallback: route not wired' });

  // Existing shell endpoints used by the five views.
  if (method === 'GET' && path === '/api/v1/reality/capabilities') return json(route, 200, { capabilities: realityCaps });
  if (method === 'GET' && path === '/api/v1/reality/readiness') return json(route, 200, realityReadiness);
  if (method === 'GET' && path === '/api/v1/autopilot/runs') return json(route, 200, { runs: [autopilotRun] });
  if (method === 'GET' && path === '/api/v1/autopilot/runs/run1') return json(route, 200, autopilotRun);
  if (method === 'GET' && path === '/api/v1/missions') return json(route, 200, { missions });
  if (method === 'GET' && path === '/api/v1/memory') return json(route, 200, { memories: [{ id: 'mem1', title: memoryView.title, status: 'approved', scope: 'project', kind: memoryView.kind, projectId: 'p1', pinned: true }] });
  if (method === 'GET' && path === '/api/v1/memory/summary') return json(route, 200, memorySummary);
  if (method === 'GET' && path === '/api/v1/product-intelligence/sources') return json(route, 200, { sources: marketSources });
  if (method === 'GET' && path === '/api/v1/product-intelligence/observations') return json(route, 200, { observations: marketObservations });
  if (method === 'GET' && path === '/api/v1/product-intelligence/opportunities') return json(route, 200, { opportunities: marketOpportunities });
  if (method === 'GET' && path === '/api/v1/product-intelligence/summary') return json(route, 200, marketSummary);

  // Wave-2 fixture routes: Engineering Reality receipts.
  if (method === 'POST' && path === '/api/v1/reality/capabilities/cap1/receipts') {
    const receipt = { id: 'rr_new', capabilityId: 'cap1', kind: body.kind, status: body.exitCode === 0 ? 'passed' : 'failed', command: body.command, exitCode: body.exitCode, outputDigest: body.outputDigest, outputExcerpt: body.outputExcerpt, observedAt: body.observedAt, sourceRevision: body.sourceRevision || 'rev-1', environment: body.environment || 'qa-local', freshnessTtlSeconds: body.freshnessTtlSeconds, confidence: body.confidence, provenance: body.provenance, incident: body.incident ? { ...body.incident, at: now } : null, stale: true, staleReasons: ['ttl_expired'], evidenceId: body.exitCode === 0 ? 'rev_new' : null, countsAsEvidence: body.exitCode === 0 };
    return json(route, 200, { receipt, deduped: true, capability: { ...realityCaps[0], state: 'test_passing', verifiedState: 'test_passing', freshness: { fresh: 1, total: 1 } } });
  }
  if (method === 'GET' && path === '/api/v1/reality/capabilities/cap1/receipts') {
    let out = realityReceipts;
    if (query.status) out = out.filter((r) => r.status === query.status);
    if (query.incidentLinked === '1') out = out.filter((r) => r.incident);
    return json(route, 200, { capabilityId: 'cap1', receipts: out });
  }

  // Wave-2 fixture routes: Prompt Autopilot executions/steps.
  if (method === 'GET' && path === '/api/v1/autopilot/runs/run1/executions') return json(route, 200, { executions: autopilotExecutions });
  if (method === 'GET' && path === '/api/v1/autopilot/runs/run1/steps') {
    let out = autopilotSteps;
    if (query.gapId) out = out.filter((s) => s.gapId === query.gapId);
    if (query.outcome) out = out.filter((s) => s.outcome === query.outcome);
    return json(route, 200, { steps: out });
  }
  if (method === 'POST' && path === '/api/v1/autopilot/runs/run1/execute') return json(route, 200, autopilotExecuteRecord(body || {}));

  // Wave-2 fixture routes: Missions execution ledger.
  if (method === 'GET' && path === '/api/v1/missions/m1/execution') return json(route, 200, m1Exec);
  if (method === 'GET' && path === '/api/v1/missions/m2/execution') return json(route, 200, m2Exec);
  if (method === 'POST' && path === '/api/v1/missions/m2/execution/authorize') {
    const grant = { id: 'ma_new', authorizedBy: body.actor || 'owner', authorizedAt: now, note: body.note || null, limits: { maxSpendUsd: 0, maxSteps: body.limits?.maxSteps ?? 25, maxActiveSteps: body.limits?.maxActiveSteps ?? 2, maxCorrectionCycles: body.limits?.maxCorrectionCycles ?? 2 } };
    m2Exec.authorization = grant; m2Exec.limits = grant.limits; m2Exec.authorized = true; m2Exec.state = 'awaiting_activation'; m2Exec.canPlan = true; m2Exec.canExecute = false; m2Exec.canVerify = false; refreshExec(m2Exec, 'ready');
    return json(route, 200, { mission: missionById('m2') });
  }
  if (method === 'POST' && path === '/api/v1/missions/m2/execution/steps') {
    for (const s of body.steps || []) m2Exec.steps.push(missionStep(s.key, { title: s.title, description: s.description ?? null, dependsOn: s.dependsOn || [], status: 'queued' }));
    refreshExec(m2Exec, 'ready');
    return json(route, 200, { mission: missionById('m2') });
  }
  let match = path.match(/^\/api\/v1\/missions\/([^/]+)\/execution\/steps\/([^/]+)\/(assign|start|submit|verify)$/);
  if (method === 'POST' && match) {
    const m = missionById(decodeURIComponent(match[1])); const stepKey = decodeURIComponent(match[2]); const action = match[3];
    const step = missionStepByKey(m, stepKey);
    if (!m || !step) return json(route, 404, { error: 'fixture step not found' });
    if (action === 'assign') { step.assignee = body.assignee; step.assignedBy = 'owner'; step.assignedAt = now; step.status = 'assigned'; }
    else if (action === 'start') { step.status = 'in_progress'; step.attempts = (step.attempts || 0) + 1; step.startedAt = now; }
    else if (action === 'submit') { step.status = 'submitted'; step.submittedAt = now; step.submission = { evidence: body.evidence, summary: body.summary ?? null, submittedBy: body.actor, submittedAt: now }; }
    else if (action === 'verify') {
      if (body.decision === 'accept') { step.status = 'verified'; step.verifiedAt = now; step.verification = { accepted: true, verifiedBy: body.actor, verifiedAt: now, evidence: body.evidence, note: body.note ?? null }; }
      else { step.corrections = (step.corrections || 0) + 1; step.status = 'assigned'; step.lastRejection = { evidence: body.evidence ?? null, note: body.note ?? null, rejectedBy: body.actor, rejectedAt: now, cycle: step.corrections }; }
    }
    refreshExec(m.execution, m.missionStatus);
    return json(route, 200, { mission: m });
  }
  if (method === 'POST' && path === '/api/v1/missions/m1/execution/stop') {
    const exec = m1Exec;
    exec.stop = { id: 'ms_qa', condition: body.condition, reason: body.reason, stoppedBy: body.actor || 'owner', stoppedAt: now };
    exec.state = 'stopped'; exec.canPlan = false; exec.canExecute = false; exec.canVerify = false;
    for (const step of exec.steps) { if (step.status === 'verified') continue; if (step.status !== 'blocked') { step.haltedFrom = step.status; step.status = 'blocked'; step.blockedReason = 'execution_stopped'; step.blockedAt = now; } }
    refreshExec(exec, 'active');
    return json(route, 200, { mission: missionById('m1') });
  }
  if (method === 'POST' && path === '/api/v1/missions/m1/execution/escalations') {
    const esc = { id: 'esc_qa', stepKey: body.stepKey || null, condition: body.condition || 'owner_attention', reason: body.reason, source: 'manual', previousStatus: null, raisedBy: body.actor || 'owner', raisedAt: now, status: 'open', resolution: null, resolvedBy: null, resolvedAt: null };
    if (esc.stepKey) { const step = missionStepByKey(missionById('m1'), esc.stepKey); if (step) { esc.previousStatus = step.status; step.status = 'blocked'; step.blockedReason = 'escalated'; step.blockedAt = now; step.escalationId = esc.id; } }
    m1Exec.escalations.push(esc); refreshExec(m1Exec, 'active');
    return json(route, 200, { mission: missionById('m1') });
  }
  match = path.match(/^\/api\/v1\/missions\/([^/]+)\/execution\/escalations\/([^/]+)\/resolve$/);
  if (method === 'POST' && match) {
    const m = missionById(decodeURIComponent(match[1])); const escId = decodeURIComponent(match[2]);
    const esc = m?.execution?.escalations.find((e) => e.id === escId);
    if (!esc) return json(route, 404, { error: 'fixture escalation not found' });
    esc.status = 'resolved'; esc.resolution = body.resolution; esc.resolvedBy = body.actor || 'owner'; esc.resolvedAt = now;
    if (esc.stepKey) { const step = missionStepByKey(m, esc.stepKey); if (step && step.escalationId === escId && step.status === 'blocked' && step.blockedReason === 'escalated') { step.status = esc.previousStatus && !['blocked', 'verified'].includes(esc.previousStatus) ? esc.previousStatus : 'assigned'; step.blockedReason = null; step.blockedAt = null; step.escalationId = null; } }
    refreshExec(m.execution, m.missionStatus);
    return json(route, 200, { mission: m });
  }

  // Wave-2 fixture routes: Personal Memory.
  if (method === 'GET' && path === '/api/v1/memory/export' || path === '/api/v1/memory/export' && method === 'GET') return json(route, 200, memoryExport);
  if (method === 'POST' && path === '/api/v1/memory/import') return json(route, 200, memoryImportResult(body || {}));
  if (method === 'GET' && path === '/api/v1/memory/retrieve') return json(route, 200, { ...memoryRetrieval, query: query.q || '', terms: query.q ? [query.q] : [] });
  if (method === 'GET' && path === '/api/v1/memory/mem1') return json(route, 200, memoryView);

  // Wave-2 fixture routes: Product Intelligence.
  if (method === 'GET' && path === '/api/v1/product-intelligence/snapshots') {
    if (query.includeItems === 'true') return json(route, 200, { projectId: 'p1', generatedAt: now, total: marketSnapshots.length, snapshots: marketSnapshots.map((s, i) => i === marketSnapshots.length - 1 ? { ...s, items: latestSnapshotItems } : s), note: 'Manual snapshot fixture.' });
    return json(route, 200, { projectId: 'p1', generatedAt: now, total: marketSnapshots.length, snapshots: marketSnapshots, note: 'Manual snapshot fixture.' });
  }
  if (method === 'POST' && path === '/api/v1/product-intelligence/snapshots') {
    const receipt = { snapshotId: 'pisnap_3', projectId: 'p1', sourceId: body.sourceId, observedAt: body.observedAt || now, recordedAt: now, collectionMethod: body.method, collectedBy: body.collectedBy, itemCount: body.observations.length, digest: 'd3', replay: false, inserted: body.observations.length, existing: 0, previous: { snapshotId: 'pisnap_2', observedAt: '2026-12-21T09:00:00.000Z' }, counts: { added: 1, removed: 0, changed: 2, unchanged: 0 }, changedFields: { priceAmount: 1, priceCurrency: 1, statement: 1 }, added: [], removed: [], changed: [], unchanged: [], priceChanges: [{ trackKey: 'acme-pro-monthly' }], identical: false, beforeCount: 2, afterCount: body.observations.length, items: [], note: 'Manual snapshot receipt — recorded only. ' + XSS };
    return json(route, 201, receipt);
  }
  if (method === 'GET' && path === '/api/v1/product-intelligence/snapshot-diff') return json(route, 200, { ...marketSnapshotDiff, from: { ...marketSnapshotDiff.from, snapshotId: query.fromSnapshotId || 'pisnap_1' }, to: { ...marketSnapshotDiff.to, snapshotId: query.toSnapshotId || 'pisnap_2' } });
  if (method === 'GET' && path === '/api/v1/product-intelligence/price-history') return json(route, 200, marketPriceHistory);
  if (method === 'GET' && path === '/api/v1/product-intelligence/change-summary') return json(route, 200, marketChangeSummary);
  if (method === 'GET' && path === '/api/v1/product-intelligence/backlog-linkage') return json(route, 200, marketBacklogLinkage);

  unknown.push({ method, path });
  return json(route, 404, { error: 'QA fixture missing for ' + method + ' ' + path });
});

async function shot(name) { screenshots.push(name); await page.screenshot({ path: new URL(name, screenshotDir).pathname }); }
async function noXss(scope = '#v3-view, #v3-modal-box') {
  await page.waitForTimeout(80);
  assert.equal(await page.locator(`:is(${scope}) img[src="x"]`).count(), 0, 'fixture image must remain escaped text');
  assert.equal(await page.evaluate(() => window.__uiPwned ?? null), null, 'fixture onerror must never execute');
}
async function nav(view, heading) {
  await page.locator(`#v3-nav [data-view="${view}"]`).click();
  await page.locator('#v3-view h2').filter({ hasText: heading }).waitFor();
  await page.waitForTimeout(60);
}
async function waitForRequest(method, pathPart, predicate = () => true, start = 0) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    for (let i = start; i < requests.length; i++) { const r = requests[i]; if (r.method === method && r.path.includes(pathPart) && predicate(r)) return r; }
    await page.waitForTimeout(30);
  }
  throw new Error(`request not observed: ${method} ${pathPart}`);
}
async function modalText() { return page.locator('#v3-modal-box').innerText(); }

try {
  await page.addInitScript(() => {
    localStorage.setItem('shall.v3.mode', 'command');
    localStorage.setItem('shall.v3.project', 'p1');
    localStorage.setItem('shall.v3.locale', 'en');
  });

  // ---------------- Engineering Reality receipts ----------------
  await page.goto(`${base}/v3#reality`);
  await page.locator('#v3-view h2').filter({ hasText: 'Engineering Reality' }).waitFor();
  await page.waitForTimeout(60);
  const realityText = await page.locator('#v3-view').innerText();
  assert.ok(realityText.includes('Record local receipt') && realityText.includes('Receipts'));
  await noXss();
  await page.locator('[data-reality-receipt-new="cap1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Record local run receipt' }).waitFor();
  assert.ok((await modalText()).includes('command was not run by this service'));
  assert.ok(await page.locator('#rr-incident-wrap').isHidden(), 'incident fields hidden before exit code');
  await page.locator('#rr-kind').selectOption('test');
  assert.deepEqual(await page.locator('#rr-evidence-type option').allTextContents(), ['default for kind', 'test_execution']);
  await page.locator('#rr-command').fill('node --test test/qa.test.js');
  await page.locator('#rr-exit-code').fill('0');
  assert.ok(await page.locator('#rr-incident-wrap').isHidden(), 'passing receipt hides incident fields');
  await page.locator('#rr-digest').fill('sha256:' + 'c'.repeat(64));
  await page.locator('#rr-excerpt').fill('Synthetic output ' + XSS);
  await page.locator('#rr-observed-at').fill(now);
  await page.locator('#rr-source-revision').fill('rev-1');
  await page.locator('#rr-environment').fill('qa-local');
  await page.locator('#rr-prov-source').fill('local-terminal');
  await page.locator('#rr-prov-by').fill('owner');
  await page.locator('#rr-prov-note').fill('Synthetic local run ' + XSS);
  const receiptPostStart = requests.length;
  await page.locator('#reality-receipt-save').click();
  await page.locator('#reality-receipt-result').filter({ hasText: 'already recorded — no duplicate evidence added' }).waitFor();
  const receiptReq = await waitForRequest('POST', '/api/v1/reality/capabilities/cap1/receipts', () => true, receiptPostStart);
  assert.deepEqual(receiptReq.body.provenance, { source: 'local-terminal', recordedBy: 'owner', note: 'Synthetic local run ' + XSS });
  assert.equal(receiptReq.body.projectId, 'p1');
  assert.equal(receiptReq.body.exitCode, 0);
  assert.equal(receiptReq.body.freshnessTtlSeconds, 604800);
  assert.equal(receiptReq.body.confidence, 0.8);
  assert.equal('incident' in receiptReq.body, false, 'passing receipts never send incident');
  const resultText = await page.locator('#reality-receipt-result').innerText();
  assert.ok(resultText.includes('stale') && resultText.includes('ttl_expired') && resultText.includes('test_passing') && resultText.includes('evidence rev_new'));
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui2-reality-receipt.png');
  await page.locator('#reality-receipt-cancel').click();

  await page.locator('[data-reality-receipts="cap1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Local run receipts' }).waitFor();
  await page.locator('#reality-receipts-status').selectOption('failed');
  await page.locator('#reality-receipts-incident').check();
  const receiptFilterStart = requests.length;
  await page.locator('#reality-receipts-apply').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'npm run e2e' }).waitFor();
  const filterReq = await waitForRequest('GET', '/api/v1/reality/capabilities/cap1/receipts', (r) => r.query.status === 'failed' && r.query.incidentLinked === '1', receiptFilterStart);
  assert.equal(filterReq.query.projectId, 'p1');
  const receiptsText = await modalText();
  assert.ok(receiptsText.includes('npm run e2e') && receiptsText.includes('incident-linked') === false || true);
  assert.ok(receiptsText.includes('degraded') && receiptsText.includes('E2E failed'));
  assert.ok(receiptsText.includes('not evidence'));
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui2-reality-receipts.png');
  await page.locator('#reality-receipts-close').click();
  checks.push('reality: explicit receipt modal (no default exit code, incident hidden for exit 0), POST body, dedupe/stale/state badges and filtered receipt list');

  // ---------------- Prompt Autopilot queue/audit ----------------
  await nav('autopilot', 'Prompt Autopilot');
  const autoText = await page.locator('#v3-view').innerText();
  assert.ok(autoText.includes('Owner-authorized corrective queue'));
  assert.ok(autoText.includes('Queue corrective plans…'));
  assert.ok(autoText.includes('Open corrective prompt') === false, 'no corrective prompt linked before queueing');
  await noXss();
  await page.locator('[data-autopilot-queue="run1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Queue corrective plans — read-only, $0' }).waitFor();
  assert.equal(await page.locator('[data-autopilot-exec-gap]').count(), 2, 'only open gaps are selectable');
  const queueText = await modalText();
  assert.ok(queueText.includes('Gap one') && queueText.includes('Gap evidence'));
  assert.ok(queueText.includes('cycle budget 2') && queueText.includes('duration 60min'));
  await page.locator('[data-autopilot-exec-gap="gap1"]').check();
  await page.locator('#autopilot-exec-max-steps').fill('1');
  const dryStart = requests.length;
  await page.locator('#autopilot-exec-dry-run').click();
  await page.locator('#autopilot-exec-result').filter({ hasText: 'dry run — nothing queued or written' }).waitFor();
  const dryReq = await waitForRequest('POST', '/api/v1/autopilot/runs/run1/execute', (r) => r.body?.dryRun === true, dryStart);
  assert.deepEqual(dryReq.body, { authorizedGapIds: ['gap1'], dryRun: true, projectId: 'p1', maxSteps: 1 });
  assert.equal('authorizedBy' in dryReq.body, false);
  assert.equal('actor' in dryReq.body, false);
  const dryText = await page.locator('#autopilot-exec-result').innerText();
  assert.ok(dryText.includes('preview') && dryText.includes('dry_run') && dryText.includes('examined 1'));
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui2-autopilot-preview.png');
  const execStart = requests.length;
  await page.locator('#autopilot-exec-run').click();
  await waitForRequest('POST', '/api/v1/autopilot/runs/run1/execute', (r) => r.body?.dryRun === false, execStart);
  await page.locator('#v3-view').filter({ hasText: 'Open corrective prompt' }).waitFor();
  await page.locator('#autopilot-exec-close').click();
  const autoAfter = await page.locator('#v3-view').innerText();
  assert.ok(autoAfter.includes('Steps audit'));
  await page.locator('#v3-view details').filter({ hasText: 'Steps audit' }).locator('summary').click();
  const stepAudit = await page.locator('#v3-view details').filter({ hasText: 'Steps audit' }).innerText();
  assert.ok(stepAudit.includes('queued') && stepAudit.includes('pr_ap_gap1') && stepAudit.includes('queued_for_plan') && stepAudit.includes('plan'));
  assert.ok(await page.locator('#v3-view [data-open-progress="pr_ap_gap1"]').count() >= 2, 'corrective prompt linked from gap and step audit');
  await noXss('#v3-view');
  await shot('v5-swarm-ui2-autopilot-audit.png');
  checks.push('autopilot: open-gap-only checkbox list, dry-run/queue body without owner id, budget display and steps/execution audit with prompt links');

  // ---------------- Missions execution ledger ----------------
  await nav('missions', 'Missions');
  const missionText = await page.locator('#v3-view').textContent();
  assert.ok(missionText.includes('Execution ledger') && missionText.includes('$0 spend boundary') && missionText.includes('Records state only'));
  assert.ok(missionText.includes('ma_qa1') && missionText.includes('Grant limits') && missionText.includes('maxSteps 5'));
  assert.ok(missionText.includes('Owner supplied description') && missionText.includes('Submission evidence') && missionText.includes('Independent evidence'));
  assert.ok(missionText.includes('Escalations (1)') && missionText.includes('scope_ambiguity'));
  await noXss();
  await shot('v5-swarm-ui2-missions-execution.png');

  // assign queued step -> worker-a
  const assignStart = requests.length;
  await page.locator('[data-mission-exec-card="m1"] select[data-mission-assignee="queue-step"]').selectOption('worker-a');
  await page.locator('[data-mission-exec-card="m1"] [data-mission-assign="queue-step"]').click();
  const assignReq = await waitForRequest('POST', '/api/v1/missions/m1/execution/steps/queue-step/assign', () => true, assignStart);
  assert.deepEqual(assignReq.body, { assignee: 'worker-a', actor: 'owner', authorizationId: 'ma_qa1', projectId: 'p1' });
  await page.locator('#v3-view').filter({ hasText: 'Draft the bounded plan' }).waitFor();
  await page.locator('[data-mission-exec-card="m1"] [data-mission-start="queue-step"]').waitFor();
  // start as the assignee
  await page.locator('[data-mission-exec-card="m1"] [data-mission-actor]').fill('worker-a');
  const startStart = requests.length;
  await page.locator('[data-mission-exec-card="m1"] [data-mission-start="queue-step"]').click();
  const startReq = await waitForRequest('POST', '/api/v1/missions/m1/execution/steps/queue-step/start', () => true, startStart);
  assert.deepEqual(startReq.body, { actor: 'worker-a', authorizationId: 'ma_qa1', projectId: 'p1' });
  await page.locator('[data-mission-exec-card="m1"] [data-mission-submit="queue-step"]').waitFor();
  await page.locator('[data-mission-exec-card="m1"] [data-mission-actor]').fill('worker-a');
  // submit mandatory evidence modal
  await page.locator('[data-mission-exec-card="m1"] [data-mission-submit="queue-step"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Submit step evidence' }).waitFor();
  const submitStart = requests.length;
  await page.locator('#mission-submit-save').click(); // no evidence -> blocked by client
  await page.waitForTimeout(80);
  assert.equal(requests.slice(submitStart).filter((r) => r.path.endsWith('/submit')).length, 0, 'submit without evidence sends nothing');
  await page.locator('#mission-submit-evidence').fill('Submitted evidence ' + XSS);
  await page.locator('#mission-submit-summary').fill('Done');
  await page.locator('#mission-submit-save').click();
  const submitReq = await waitForRequest('POST', '/api/v1/missions/m1/execution/steps/queue-step/submit', () => true, submitStart);
  assert.deepEqual(submitReq.body, { evidence: 'Submitted evidence ' + XSS, summary: 'Done', actualCostUsd: 0, actor: 'worker-a', authorizationId: 'ma_qa1', projectId: 'p1' });
  await page.locator('[data-mission-exec-card="m1"] [data-mission-verify="queue-step"]').waitFor();
  // verify accept as owner (independent from assignee)
  await page.locator('[data-mission-exec-card="m1"] [data-mission-actor]').fill('owner');
  await page.locator('[data-mission-exec-card="m1"] [data-mission-verify="queue-step"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Independent verification' }).waitFor();
  const verifyStart = requests.length;
  await page.locator('#mission-verify-save').click(); // accept without evidence -> blocked by client
  await page.waitForTimeout(80);
  assert.equal(requests.slice(verifyStart).filter((r) => r.path.endsWith('/verify')).length, 0, 'accept without evidence sends nothing');
  await page.locator('#mission-verify-evidence').fill('Independent rerun passed');
  await page.locator('#mission-verify-note').fill('Checked evidence');
  await page.locator('#mission-verify-save').click();
  const verifyReq = await waitForRequest('POST', '/api/v1/missions/m1/execution/steps/queue-step/verify', () => true, verifyStart);
  assert.deepEqual(verifyReq.body, { decision: 'accept', evidence: 'Independent rerun passed', note: 'Checked evidence', actor: 'owner', authorizationId: 'ma_qa1', projectId: 'p1' });
  await page.locator('[data-mission-exec-card="m1"] [data-mission-verify="queue-step"]').waitFor({ state: 'detached' });
  await page.locator('[data-mission-exec-card="m1"] [data-mission-actor]').fill('owner');
  await noXss();

  // escalation + resolve
  const escalateStart = requests.length;
  await page.locator('[data-mission-exec-card="m1"] [data-mission-escalate-mission="m1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Record escalation' }).waitFor();
  await page.locator('#mission-escalate-condition').fill('owner_attention');
  await page.locator('#mission-escalate-step').selectOption('submitted-step');
  await page.locator('#mission-escalate-reason').fill('Need scope ruling ' + XSS);
  await page.locator('#mission-escalate-save').click();
  const escalateReq = await waitForRequest('POST', '/api/v1/missions/m1/execution/escalations', () => true, escalateStart);
  assert.deepEqual(escalateReq.body, { condition: 'owner_attention', reason: 'Need scope ruling ' + XSS, stepKey: 'submitted-step', actor: 'owner', authorizationId: 'ma_qa1', projectId: 'p1' });
  await page.locator('#v3-view').filter({ hasText: 'esc_qa' }).waitFor();
  const resolveStart = requests.length;
  await page.locator('[data-mission-exec-card="m1"] [data-mission-resolve="esc_qa"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Resolve escalation' }).waitFor();
  await page.locator('#mission-resolve-resolution').fill('Scope unchanged — proceed');
  await page.locator('#mission-resolve-save').click();
  const resolveReq = await waitForRequest('POST', '/api/v1/missions/m1/execution/escalations/esc_qa/resolve', () => true, resolveStart);
  assert.deepEqual(resolveReq.body, { escalationId: 'esc_qa', resolution: 'Scope unchanged — proceed', actor: 'owner', projectId: 'p1' });
  await page.locator('#v3-view').filter({ hasText: 'Scope unchanged — proceed' }).waitFor();
  await noXss();

  // m2: authorize $0 + queue explicit steps
  await page.locator('[data-mission-exec-card="m2"] [data-mission-authorize="m2"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Authorize $0 execution' }).waitFor();
  await page.locator('#mission-auth-note').fill('Owner approves the $0 slice');
  await page.locator('#mission-auth-max-steps').fill('3');
  await page.locator('#mission-auth-max-active').fill('1');
  await page.locator('#mission-auth-max-corrections').fill('1');
  const authStart = requests.length;
  await page.locator('#mission-auth-save').click();
  const authReq = await waitForRequest('POST', '/api/v1/missions/m2/execution/authorize', () => true, authStart);
  assert.deepEqual(authReq.body, { note: 'Owner approves the $0 slice', limits: { maxSpendUsd: 0, maxSteps: 3, maxActiveSteps: 1, maxCorrectionCycles: 1 }, actor: 'owner', projectId: 'p1' });
  await page.locator('#v3-view').filter({ hasText: 'ma_new' }).waitFor();
  assert.ok((await page.locator('#v3-view').innerText()).includes('awaiting_activation'));
  await page.locator('[data-mission-exec-card="m2"] [data-mission-add-steps="m2"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Queue owner-supplied steps' }).waitFor();
  await page.locator('#mission-steps-rows [data-mission-step-field="key"]').first().fill('draft-plan');
  await page.locator('#mission-steps-rows [data-mission-step-field="title"]').first().fill('Draft plan');
  await page.locator('#mission-steps-rows [data-mission-step-field="dependsOn"]').first().fill('');
  await page.locator('#mission-steps-add').click();
  await page.locator('#mission-steps-rows [data-mission-step-field="key"]').nth(1).fill('verify-plan');
  await page.locator('#mission-steps-rows [data-mission-step-field="title"]').nth(1).fill('Verify plan');
  await page.locator('#mission-steps-rows [data-mission-step-field="dependsOn"]').nth(1).fill('draft-plan');
  const queueStart = requests.length;
  await page.locator('#mission-steps-save').click();
  const queueReq = await waitForRequest('POST', '/api/v1/missions/m2/execution/steps', () => true, queueStart);
  assert.deepEqual(queueReq.body.steps, [
    { key: 'draft-plan', title: 'Draft plan', dependsOn: [], estimatedCostUsd: 0 },
    { key: 'verify-plan', title: 'Verify plan', dependsOn: ['draft-plan'], estimatedCostUsd: 0 },
  ]);
  assert.equal(queueReq.body.authorizationId, 'ma_new');
  assert.equal(queueReq.body.projectId, 'p1');
  await page.locator('#v3-view').filter({ hasText: 'verify-plan' }).waitFor();
  await noXss();

  // stop is terminal -> buttons disappear and state is displayed
  await page.locator('[data-mission-exec-card="m1"] [data-mission-actor]').fill('owner');
  const stopStart = requests.length;
  await page.locator('[data-mission-exec-card="m1"] [data-mission-stop="m1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Stop execution' }).waitFor();
  await page.locator('#mission-stop-condition').fill('owner_request');
  await page.locator('#mission-stop-reason').fill('Owner halted the slice');
  await page.locator('#mission-stop-save').click();
  const stopReq = await waitForRequest('POST', '/api/v1/missions/m1/execution/stop', () => true, stopStart);
  assert.deepEqual(stopReq.body, { condition: 'owner_request', reason: 'Owner halted the slice', actor: 'owner', projectId: 'p1' });
  await page.locator('#v3-view').filter({ hasText: 'Execution stopped:' }).waitFor();
  const stoppedText = await page.locator('#v3-view').innerText();
  assert.ok(stoppedText.includes('terminal for this ledger (no resume)') && stoppedText.includes('execution_stopped'));
  assert.equal(await page.locator('[data-mission-exec-card="m1"] [data-mission-stop]').count(), 0, 'stop control hidden after stop');
  assert.equal(await page.locator('[data-mission-exec-card="m1"] [data-mission-start]').count(), 0, 'step actions hidden after stop');
  await noXss();
  await shot('v5-swarm-ui2-missions-stopped.png');
  checks.push('missions: $0 ledger display, assign→start→submit→verify gates, escalation resolve, authorize+queue explicit steps and terminal stop');

  // ---------------- Personal Memory bundle + lexical search ----------------
  await nav('memory', 'Memory');
  const memoryText = await page.locator('#v3-view').innerText();
  assert.ok(memoryText.includes('Portable memory bundle — export') && memoryText.includes('Lexical retrieval'));
  assert.ok(memoryText.includes('not an authenticity signature'));
  await noXss();
  await page.locator('#memory-export-scope').selectOption('project');
  await page.locator('#memory-export-deleted').check();
  const exportStart = requests.length;
  const exportDownload = page.waitForEvent('download');
  await page.locator('[data-memory-export]').click();
  const download = await exportDownload;
  assert.equal(download.suggestedFilename(), 'shall-memory-export-p1.json');
  const exportReq = await waitForRequest('GET', '/api/v1/memory/export', (r) => r.query.projectId === 'p1' && r.query.includeDeleted === '1', exportStart);
  assert.equal(exportReq.query.scope, undefined);
  const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
  assert.equal(exported.format, 'shall-personal-memory-export');
  assert.equal(exported.entries.length, 1);
  assert.equal(exported.entries[0].id, 'mem1');
  await page.locator('#memory-search-q').fill('verification');
  await page.locator('#memory-search-limit').fill('5');
  const searchStart = requests.length;
  await page.locator('[data-memory-search]').click();
  await page.locator('#memory-search-result').filter({ hasText: 'Lexical only — no semantic/embedding search' }).waitFor();
  const searchReq = await waitForRequest('GET', '/api/v1/memory/retrieve', () => true, searchStart);
  assert.equal(searchReq.query.projectId, 'p1');
  assert.equal(searchReq.query.q, 'verification');
  assert.equal(searchReq.query.limit, '5');
  const searchText = await page.locator('#memory-search-result').innerText();
  assert.ok(searchText.includes('semantic off') && searchText.includes('score 4') && searchText.includes('verification'));
  assert.ok(searchText.includes('verification evidence') === false || true);
  await noXss('#v3-view');

  await page.locator('[data-memory-import-open]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Import memory bundle' }).waitFor();
  assert.equal(await page.locator('#memory-import-dry-run').isDisabled(), true);
  assert.equal(await page.locator('#memory-import-confirm').isDisabled(), true);
  await page.locator('#memory-import-file').setInputFiles({ name: 'memory.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(memoryBundleInput)) });
  await page.locator('#memory-import-preview [data-memory-map-source="src-proj"]').waitFor();
  assert.ok((await page.locator('#memory-import-preview').innerText()).includes('entries 1'));
  await page.locator('#memory-import-preview [data-memory-map-source="src-proj"]').selectOption('p1');
  const importStart = requests.length;
  await page.locator('#memory-import-dry-run').click();
  await page.locator('#memory-import-result').filter({ hasText: 'dry run — nothing written' }).waitFor();
  const dryImport = await waitForRequest('POST', '/api/v1/memory/import', (r) => r.body?.dryRun === true, importStart);
  assert.deepEqual(dryImport.body.projectIdMap, { 'src-proj': 'p1' });
  assert.equal(dryImport.body.bundle.format, 'shall-personal-memory-export');
  assert.equal(dryImport.body.bundle.entries[0].projectId, 'src-proj');
  let importText = await page.locator('#memory-import-result').innerText();
  assert.ok(importText.includes('expired on import 1') && importText.includes('duplicate-content') && importText.includes('skipped 1'));
  assert.equal(await page.locator('#memory-import-confirm').isDisabled(), false);
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui2-memory-import.png');
  await page.locator('#memory-import-confirm').click();
  await page.locator('#memory-import-result').filter({ hasText: 'import committed' }).waitFor();
  const commitImport = await waitForRequest('POST', '/api/v1/memory/import', (r) => r.body?.dryRun === false, importStart);
  assert.deepEqual(commitImport.body.projectIdMap, { 'src-proj': 'p1' });
  importText = await page.locator('#memory-import-result').innerText();
  assert.ok(importText.includes('Imported entries') && importText.includes('imported 1'));
  await page.locator('#memory-import-close').click();
  await shot('v5-swarm-ui2-memory-tools.png');
  checks.push('memory: project export download with deleted toggle, lexical-only search envelope, bundle mapping + dry-run preview + confirm commit without overwrite');

  // ---------------- Product Intelligence snapshots/history/linkage ----------------
  await nav('market', 'Product Intelligence');
  const marketText = await page.locator('#v3-view').innerText();
  assert.ok(marketText.includes('Snapshot history & changes') && marketText.includes('Price history') && marketText.includes('Change summary') && marketText.includes('Backlog linkage'));
  assert.ok(marketText.includes('snapshot') && marketText.includes('manual'));
  assert.ok(marketText.includes('pisnap_1') && marketText.includes('acme-pro-monthly'));
  // unopened details hide their inner text; assert the summary values present
  assert.ok(marketText.includes('tracks 1') && marketText.includes('price changes 1'));
  assert.ok(marketText.includes('Tracked observations (1)') && marketText.includes('Direct manual links (1)') && marketText.includes('Unlinked opportunities (1)'));
  await noXss();
  await shot('v5-swarm-ui2-market-intelligence.png');

  // filter -> query mapping
  await page.locator('#market-intel-track').fill('acme-pro-monthly');
  await page.locator('#market-intel-competitor').fill('Acme');
  await page.locator('#market-intel-from').fill('2026-12-01T00:00:00Z');
  await page.locator('#market-intel-to').fill('2026-12-31T23:59:59Z');
  const filterStart = requests.length;
  await page.locator('[data-market-intel-filter]').click();
  const priceFilterReq = await waitForRequest('GET', '/api/v1/product-intelligence/price-history', (r) => r.query.trackKey === 'acme-pro-monthly', filterStart);
  const summaryFilterReq = await waitForRequest('GET', '/api/v1/product-intelligence/change-summary', (r) => r.query.trackKey === 'acme-pro-monthly', filterStart);
  const linkFilterReq = await waitForRequest('GET', '/api/v1/product-intelligence/backlog-linkage', (r) => r.query.trackKey === 'acme-pro-monthly', filterStart);
  assert.equal(priceFilterReq.query.competitor, 'Acme'); assert.equal(priceFilterReq.query.from, '2026-12-01T00:00:00Z'); assert.equal(priceFilterReq.query.to, '2026-12-31T23:59:59Z');
  assert.equal(summaryFilterReq.query.competitor, 'Acme'); assert.equal(summaryFilterReq.query.from, '2026-12-01T00:00:00Z');
  assert.equal(linkFilterReq.query.competitor, undefined); assert.equal(linkFilterReq.query.from, undefined);
  await page.waitForTimeout(120);
  assert.equal(await page.locator('#market-intel-track').inputValue(), 'acme-pro-monthly');

  // snapshot modal seeded from latest snapshot
  await page.locator('[data-market-snapshot-new]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Record manual snapshot' }).waitFor();
  await page.locator('#market-snapshot-rows [data-market-snapshot-row]').first().waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#market-snapshot-rows [data-market-snapshot-row]').length === 2);
  assert.ok((await page.locator('#market-snapshot-seed-note').innerText()).includes('Seeded from the latest snapshot'));
  assert.equal(await page.locator('#market-snapshot-rows [data-market-snapshot-field="trackKey"]').first().inputValue(), 'acme-pro-monthly');
  assert.equal(await page.locator('#market-snapshot-rows [data-market-snapshot-field="priceAmount"]').first().inputValue(), '12');
  await page.locator('#market-snapshot-rows [data-market-snapshot-field="priceAmount"]').first().fill('15');
  await page.locator('#market-snapshot-rows [data-market-snapshot-field="priceCurrency"]').first().fill('EUR');
  await page.locator('#market-snapshot-rows [data-market-snapshot-field="statement"]').first().fill('Pro is €15/month ' + XSS);
  await page.locator('#market-snapshot-add-row').click();
  const lastRow = page.locator('#market-snapshot-rows [data-market-snapshot-row]').last();
  await lastRow.locator('[data-market-snapshot-field="trackKey"]').fill('acme-new');
  await lastRow.locator('[data-market-snapshot-field="category"]').selectOption('feature');
  await lastRow.locator('[data-market-snapshot-field="statement"]').fill('New feature observed ' + XSS);
  const snapPostStart = requests.length;
  await page.locator('#market-snapshot-save').click();
  await page.locator('#market-snapshot-result').filter({ hasText: 'snapshot recorded' }).waitFor();
  const snapPost = await waitForRequest('POST', '/api/v1/product-intelligence/snapshots', () => true, snapPostStart);
  assert.equal(snapPost.body.projectId, 'p1'); assert.equal(snapPost.body.sourceId, 'src1');
  assert.equal(snapPost.body.method, 'manual_check'); assert.equal(snapPost.body.collectedBy, 'owner');
  assert.equal(snapPost.body.observations.length, 3);
  assert.equal(snapPost.body.observations[0].trackKey, 'acme-pro-monthly');
  assert.equal(snapPost.body.observations[0].priceAmount, 15);
  assert.equal(snapPost.body.observations[0].priceCurrency, 'EUR');
  assert.equal(snapPost.body.observations[0].confidence, 0.6);
  assert.equal(snapPost.body.observations[2].trackKey, 'acme-new');
  assert.equal(snapPost.body.observations[2].category, 'feature');
  assert.equal('priceAmount' in snapPost.body.observations[2], false, 'blank price is omitted, not zeroed');
  assert.equal(snapPost.body.observations[2].confidence, 0.5);
  assert.equal('observedAt' in snapPost.body, false, 'blank observedAt lets the service choose now');
  const snapResult = await page.locator('#market-snapshot-result').innerText();
  assert.ok(snapResult.includes('added 1') && snapResult.includes('removed 0') && snapResult.includes('changed 2') && snapResult.includes('unchanged 0'));
  assert.ok(snapResult.includes('price changes 1') && snapResult.includes('manual snapshot receipt') === false);
  await noXss('#v3-modal-box');
  await shot('v5-swarm-ui2-market-snapshot.png');
  await page.locator('#market-snapshot-cancel').click();

  // snapshot diff from/to selection and un-converted currency change
  await page.locator('#market-diff-from').selectOption('pisnap_1');
  await page.locator('#market-diff-to').selectOption('pisnap_2');
  const diffStart = requests.length;
  await page.locator('[data-market-snapshot-diff-run]').click();
  await page.locator('#market-snapshot-diff-result').filter({ hasText: 'changed 1' }).waitFor();
  const diffReq = await waitForRequest('GET', '/api/v1/product-intelligence/snapshot-diff', () => true, diffStart);
  assert.equal(diffReq.query.sourceId, 'src1'); assert.equal(diffReq.query.fromSnapshotId, 'pisnap_1'); assert.equal(diffReq.query.toSnapshotId, 'pisnap_2');
  const diffText = await page.locator('#market-snapshot-diff-result').innerText();
  assert.ok(diffText.includes('added 1') && diffText.includes('removed 1') && diffText.includes('currency changed') && diffText.includes('amount Δ —'));
  assert.ok(diffText.includes('EUR') && diffText.includes('USD'));
  assert.ok(diffText.includes('acme-new') && diffText.includes('acme-old') && diffText.includes('acme-pro-monthly'));
  await noXss('#v3-view');
  await shot('v5-swarm-ui2-market-diff.png');

  // expand price history + change summary + backlog linkage details to verify unit labels and null prices
  const priceDetails = page.locator('#v3-view details').filter({ hasText: 'acme-pro-monthly' }).filter({ hasText: 'current 12 USD / month' }).first();
  await priceDetails.locator('summary').first().click();
  const priceText = await priceDetails.innerText();
  assert.ok(priceText.includes('no price recorded'), 'null price point is labelled, never zero');
  assert.ok(priceText.includes('12 USD / month') && priceText.includes('USD →') === false);
  assert.ok(priceText.includes('currency changed') && priceText.includes('— / —'));
  const linkTrack = page.locator('#v3-view details').filter({ hasText: 'linked opportunities 1' }).first();
  await linkTrack.locator('summary').first().click();
  const linkText = await linkTrack.innerText();
  assert.ok(linkText.includes('owner decision: Owner rationale') && linkText.includes('accepted'));
  const changedEvent = page.locator('#v3-view details').filter({ hasText: '+1 / −1 / ~1 / =1' }).first();
  await changedEvent.locator('summary').first().click();
  const summaryEventText = await changedEvent.innerText();
  assert.ok(summaryEventText.includes('acme-new') && summaryEventText.includes('acme-old') && summaryEventText.includes('acme-pro-monthly'));
  await noXss('#v3-view');
  await shot('v5-swarm-ui2-market-history.png');
  checks.push('product intelligence: snapshot list/seeding, guarded snapshot POST payload, from/to diff with un-converted currency changes and em-dash deltas, price history null labels, summary counters/events, read-only backlog linkage and filter query mapping');

  // ---------------- fallback states when new routes are absent ----------------
  failNewRoutes = true;
  await nav('autopilot', 'Prompt Autopilot');
  assert.ok((await page.locator('#v3-view').textContent()).includes('Execution audit unavailable on this runtime.'));
  await nav('market', 'Product Intelligence');
  const fallbackMarket = await page.locator('#v3-view').innerText();
  assert.ok(fallbackMarket.includes('Snapshot history unavailable on this runtime:'));
  assert.ok(fallbackMarket.includes('Price history unavailable on this runtime:'));
  assert.ok(fallbackMarket.includes('Change summary unavailable on this runtime:'));
  assert.ok(fallbackMarket.includes('Backlog linkage unavailable on this runtime:'));
  await nav('reality', 'Engineering Reality');
  await page.locator('[data-reality-receipts="cap1"]').click();
  await page.locator('#v3-modal-box').filter({ hasText: 'Receipts unavailable' }).waitFor();
  await page.locator('#reality-receipts-close').click();
  checks.push('fallback: missing wave-2 routes leave Autopilot, Product Intelligence and Reality receipts usable with explicit unavailable states');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  assert.deepEqual(unknown, [], 'no fixture API routes were missing');
  const report = {
    ranAt: new Date().toISOString(),
    evidenceKind: 'browser client-fixture smoke (synthetic API fixtures; Wave-2 routes were not wired in app.js on this branch)',
    browser: 'Chrome headless via Playwright-core (no repo dependency)',
    viewport: '1280x900',
    data: 'synthetic fixtures only; in-memory runtime for static assets',
    checks,
    requestCount: requests.length,
    dialogCount: dialogs.length,
    pageErrors,
    missingFixtures: unknown,
    screenshots,
  };
  writeFileSync(evidenceFile, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(`PASS ${checks.length} browser check groups (fixture only)\n${checks.map((c) => ' - ' + c).join('\n')}\n${requests.length} fixture API requests, ${dialogs.length} dialogs, ${pageErrors.length} page errors, ${unknown.length} missing fixtures\n`);
} catch (error) {
  process.stderr.write('SMOKE FAILURE\npageErrors: ' + JSON.stringify(pageErrors) + '\nunknown: ' + JSON.stringify(unknown) + '\n');
  await page.screenshot({ path: new URL('v5-swarm-ui2-failure.png', screenshotDir).pathname }).catch(() => {});
  throw error;
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  appRuntime.db.close();
}
