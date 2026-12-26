#!/usr/bin/env node
// W868 — P0 runtime-integration call-site audit (read-only static verification).
//
// Verifies, against the actual tracked source at HEAD 4ce0e86d, what the report
// docs/implementation/workstreams/w868-runtime-integration-audit.md claims:
//   * which new/pure modules are imported or called by real runtime code
//     (apps/local-runtime/src, apps/local-runtime/bin, real scripts) and which
//     are not reachable from any runtime call site;
//   * the exact prompt/goal/model execution path anchors in app.js,
//     goalPromptWorker.js, codingAgent.js and the scheduler;
//   * the wired safety/authorization call sites and default flags;
//   * the wired owner API routes (budget forecast, token accounting, storage
//     admission, Help review, merge-train mission view, global swarm admission);
//   * absence of automatic token-usage capture on the prompt/model path.
//
// LOCAL-ONLY audit: reads tracked files + the repo Help review store and R01
// manifest only. No product source edit, no DB, no network, no credentials,
// no Kiorly, no push/PR/fetch/gh. Exit 0 = every claim checked here holds at
// the expected HEAD. This script proves static wiring/call sites only; it is
// NOT runtime/E2E evidence that a model call was admitted or executed.
//
// Usage: node scripts/audit/w868-runtime-integration-audit.mjs
// Optional: W868_AUDIT_JSON=/abs/path.json writes a machine-readable summary.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const EXPECTED_HEAD = '4ce0e86d50a3b8c3c8ae279295007d140c31c6c3';
const APP = 'apps/local-runtime/src/app.js';
const SWARM_RT = 'apps/local-runtime/src/globalSwarmAdmissionRuntime.js';
const GOAL_WORKER = 'apps/local-runtime/src/goalPromptWorker.js';
const RESULTS = [];
let FAILED = 0;

function check(name, cond, detail = '') {
  const pass = Boolean(cond);
  RESULTS.push({ name, pass, detail });
  if (!pass) FAILED += 1;
  const mark = pass ? 'PASS' : 'FAIL';
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ''}`);
}

function read(rel) { return readFileSync(join(ROOT, rel), 'utf8'); }
function lineList(rel) { return read(rel).split('\n'); }
function lineOf(rel, needle, occurrence = 1) {
  let seen = 0;
  const ls = lineList(rel);
  for (let i = 0; i < ls.length; i += 1) {
    if (ls[i].includes(needle)) {
      seen += 1;
      if (seen === occurrence) return i + 1;
    }
  }
  return -1;
}
function lineNos(rel, needle) {
  const out = [];
  lineList(rel).forEach((line, i) => { if (line.includes(needle)) out.push(i + 1); });
  return out;
}
function count(rel, needle) {
  return read(rel).split(needle).length - 1;
}
function walk(relDir, exts, out = []) {
  const abs = join(ROOT, relDir);
  if (!existsSync(abs)) return out;
  for (const entry of readdirSync(abs)) {
    const rel = join(relDir, entry);
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) walk(rel, exts, out);
    else if (exts.some((ext) => entry.endsWith(ext))) out.push(rel.split('\\').join('/'));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 0) Exact HEAD and single scheduler / single prompt executor.
// ---------------------------------------------------------------------------
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
// The audit may be committed on top of the audited source commit. Accept either
// exactly 4ce0e86d or an audit-only descendant: every path that differs from
// 4ce0e86d must be one of this audit's new files (no product/pins/R01 edits).
const AUDIT_ONLY_PATHS = new Set([
  'docs/implementation/workstreams/w868-runtime-integration-audit.md',
  'scripts/audit/w868-runtime-integration-audit.mjs',
]);
const AUDIT_ONLY_PREFIXES = ['reports/evidence/runtime-integration-audit-r249/'];
const isAuditOnlyPath = (p) => AUDIT_ONLY_PATHS.has(p) || AUDIT_ONLY_PREFIXES.some((prefix) => p.startsWith(prefix));
let auditedTreeOk = head === EXPECTED_HEAD;
let changedSinceAudited = [];
if (!auditedTreeOk) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', EXPECTED_HEAD, head], { cwd: ROOT, stdio: 'ignore' });
    changedSinceAudited = execFileSync('git', ['diff', '--name-only', EXPECTED_HEAD, head], { cwd: ROOT, encoding: 'utf8' })
      .split('\n').map((s) => s.trim()).filter(Boolean);
    auditedTreeOk = changedSinceAudited.every(isAuditOnlyPath);
  } catch { auditedTreeOk = false; }
}
check('tree contains the audited source commit 4ce0e86d (HEAD equal or audit-only descendant)',
  auditedTreeOk, `head=${head.slice(0, 12)} audited=${EXPECTED_HEAD.slice(0, 12)} auditOnlyChanges=${changedSinceAudited.length}`);
check('app.js defines exactly one runPromptRun', count(APP, 'async function runPromptRun(') === 1, `line ${lineOf(APP, 'async function runPromptRun(')}`);
check('app.js constructs exactly one DurablePromptScheduler', count(APP, 'new DurablePromptScheduler(') === 1, `line ${lineOf(APP, 'new DurablePromptScheduler(')}`);

// ---------------------------------------------------------------------------
// 1) Pure/new modules with NO runtime import or call site.
// ---------------------------------------------------------------------------
const runtimeFiles = [
  ...walk('apps/local-runtime/src', ['.js', '.mjs']),
  ...walk('apps/local-runtime/bin', ['.js', '.mjs']),
];
const UNWIRED_IN_RUNTIME = [
  'localModelTaskRouter', 'localModelQualityLedger', 'localModelPoolController',
  'localModelWorkerBroker', 'localModelConcurrencyPolicy', 'localAIResourceScheduler',
  'contextCompressionPlanner', 'changeImpactPlanner', 'ciCachePolicy', 'worktreeOwnershipPlanner',
];
for (const token of UNWIRED_IN_RUNTIME) {
  const hits = runtimeFiles.filter((f) => read(f).includes(token));
  check(`runtime src/bin has no reference to ${token}`, hits.length === 0, hits.length ? hits.join(', ') : '0 files');
}

// Sibling-only imports among the pure local-model modules (no runtime consumer).
for (const [file, allowed] of [
  ['packages/shall-product/src/localModelTaskRouter.js', ['./localModelQualityLedger.js', './localModelConcurrencyPolicy.js']],
  ['packages/shall-product/src/localModelPoolController.js', ['./localModelConcurrencyPolicy.js', './localModelWorkerBroker.js']],
]) {
  const imports = [...read(file).matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  check(`${file} imports only pure siblings`, imports.length === allowed.length && imports.every((s) => allowed.includes(s)), imports.join(', '));
}
check('localAIResourceScheduler is referenced by siblings only as documentation/strings',
  read('packages/shall-product/src/localModelConcurrencyPolicy.js').includes('outerAdmissionPlanner: \'localAIResourceScheduler.planLocalAIAdmission\'')
  && !/import[^;]*localAIResourceScheduler/.test(read('packages/shall-product/src/localModelConcurrencyPolicy.js'))
  && !/import[^;]*localAIResourceScheduler/.test(read('packages/shall-product/src/ciWorkloadPlacement.js')));
check('qualify-local-model.mjs only mentions localAIResourceScheduler as an unwired string',
  lineOf('scripts/local/qualify-local-model.mjs', 'unwired') > 0 && !read('scripts/local/qualify-local-model.mjs').includes("from '../../packages/shall-product/src/localAIResourceScheduler.js'"),
  `line ${lineOf('scripts/local/qualify-local-model.mjs', 'schedulerConstraints:')}`);
check('packages/shall-product/src/index.js does not re-export the audited pure modules',
  !/localModelTaskRouter|localModelQualityLedger|localModelPoolController|localModelWorkerBroker|localModelConcurrencyPolicy|localAIResourceScheduler|contextCompressionPlanner|changeImpactPlanner|ciCachePolicy|ciWorkloadPlacement|worktreeOwnershipPlanner/.test(read('packages/shall-product/src/index.js')));

// ---------------------------------------------------------------------------
// 2) CI planners: only ciWorkloadPlacement is actually imported+invoked, and
//    only by the manual distributed-ci-runner script (not by runtime routes).
// ---------------------------------------------------------------------------
const RUNNER = 'scripts/local/distributed-ci-runner.mjs';
check('distributed-ci-runner imports planCIWorkloadPlacement', lineOf(RUNNER, "from '../../packages/shall-product/src/ciWorkloadPlacement.js'") > 0,
  `line ${lineOf(RUNNER, "from '../../packages/shall-product/src/ciWorkloadPlacement.js'")}`);
check('distributed-ci-runner invokes planCIWorkloadPlacement(placementInput)', lineOf(RUNNER, 'planCIWorkloadPlacement(placementInput)') === 1583,
  `line ${lineOf(RUNNER, 'planCIWorkloadPlacement(placementInput)')}`);
for (const [token, file] of [
  ['contextCompressionPlanner', 'contextCompressionPlanner.js'],
  ['changeImpactPlanner', 'changeImpactPlanner.js'],
  ['ciCachePolicy', 'ciCachePolicy.js'],
]) {
  const text = read(RUNNER);
  check(`distributed-ci-runner does not import ${token} (test-filename string only)`,
    !text.includes(`src/${file}'`) && text.includes(`test/${token}.test.js`),
    `mentions at lines ${lineNos(RUNNER, token).join(',')}`);
}
const runnerRefs = [...walk('apps/local-runtime/src', ['.js', '.mjs']), ...walk('scripts', ['.mjs', '.js'])]
  .filter((f) => !f.startsWith('scripts/audit/') && !/scripts\/local\/w\d+/.test(f) && f !== RUNNER && read(f).includes('distributed-ci-runner'));
check('no runtime source or other non-evidence script references distributed-ci-runner', runnerRefs.length === 0, runnerRefs.join(', ') || '0 files');
check('apps/local-runtime/src has no planCIWorkloadPlacement / planCICache / planChangeImpact / planContextCompression / planWorktreeOwnership call',
  !/planCIWorkloadPlacement\(|planCICache\(|planChangeImpact\(|planContextCompression\(|planWorktreeOwnership\(/.test(runtimeFiles.map((f) => read(f)).join('\n')));

// ---------------------------------------------------------------------------
// 3) Owner API surfaces that ARE wired (read-only / advisory / evidence).
// ---------------------------------------------------------------------------
const appText = read(APP);
check('app.js line 146 imports tokenAccountingApi, budgetForecastApi, helpReviewApi',
  (lineList(APP)[145] ?? '').includes("from './tokenAccountingApi.js'")
  && (lineList(APP)[145] ?? '').includes("from './budgetForecastApi.js'")
  && (lineList(APP)[145] ?? '').includes("from './helpReviewApi.js'"));
check('app.js line 14217 registers registerTokenAccountingRoute + registerBudgetForecastRoute',
  lineOf(APP, 'registerTokenAccountingRoute(app,') === 14217 && lineOf(APP, 'registerBudgetForecastRoute(app,') === 14217);
check('token accounting route constant + GET handler',
  lineOf('apps/local-runtime/src/tokenAccountingApi.js', "TOKEN_ACCOUNTING_ROUTE_PATH = '/api/v1/outcome-economics/token-accounting'") === 27
  && lineOf('apps/local-runtime/src/tokenAccountingApi.js', 'app.get(TOKEN_ACCOUNTING_ROUTE_PATH') === 424);
check('token accounting calls pure aggregateTokenUsage from the GET view builder',
  lineOf('apps/local-runtime/src/tokenAccountingApi.js', 'aggregateTokenUsage(normalized') === 364);
check('budget forecast route constant + GET handler + pure forecastBudget call',
  lineOf('apps/local-runtime/src/budgetForecastApi.js', "BUDGET_FORECAST_ROUTE_PATH = '/api/v1/v7/budget/forecast'") === 52
  && lineOf('apps/local-runtime/src/budgetForecastApi.js', 'app.get(BUDGET_FORECAST_ROUTE_PATH') === 1269
  && lineOf('apps/local-runtime/src/budgetForecastApi.js', 'report = forecastBudget({') === 1060);
check('storage admission GET-only route registered at app.js:7094',
  lineOf(APP, 'registerStorageAdmissionRoute(app,') === 7094
  && lineOf('apps/local-runtime/src/storageAdmissionApi.js', "STORAGE_ADMISSION_PATH = '/api/v1/v7/storage/admission'") === 69
  && lineOf('apps/local-runtime/src/storageAdmissionApi.js', 'app.get(STORAGE_ADMISSION_PATH') === 782);
check('storageBudget.js is imported only by the read-only storage admission/inventory modules; evaluateAdmission is called only inside storageAdmissionApi',
  JSON.stringify(runtimeFiles.filter((f) => read(f).includes('storageBudget.js')).sort())
    === JSON.stringify(['apps/local-runtime/src/storageAdmissionApi.js', 'apps/local-runtime/src/storageInventoryScanner.js'])
  && JSON.stringify(runtimeFiles.filter((f) => read(f).includes('evaluateAdmission(')))
    === JSON.stringify(['apps/local-runtime/src/storageAdmissionApi.js']),
  `importers ${runtimeFiles.filter((f) => read(f).includes('storageBudget.js')).join(',')}`);
check('storage admission api emits no non-GET route', count('apps/local-runtime/src/storageAdmissionApi.js', 'app.post(') === 0 && count('apps/local-runtime/src/storageAdmissionApi.js', 'app.delete(') === 0);
check('help review routes registered at app.js:2446 (GET 622 / POST decisions 659 / POST comments 697)',
  lineOf(APP, 'registerHelpReviewRoutes(app,') === 2446
  && lineOf('apps/local-runtime/src/helpReviewApi.js', 'app.get(HELP_REVIEW_BASE_PATH') === 622
  && lineOf('apps/local-runtime/src/helpReviewApi.js', 'app.post(HELP_REVIEW_DECISIONS_PATH') === 659
  && lineOf('apps/local-runtime/src/helpReviewApi.js', 'app.post(HELP_REVIEW_COMMENTS_PATH') === 697);
check('help-review-promote is CLI-only: not imported by any runtime source (v3-client.js only shows the manual command text)',
  runtimeFiles.every((f) => !/from '[^']*help-review-promote\.mjs'|import\([^)]*help-review-promote\.mjs/.test(read(f)))
  && count('apps/local-runtime/src/v3-client.js', 'node scripts/help-review-promote.mjs') === 1);
check('merge-train mission view: lifecycleIntegration imports + calls buildMergeTrainMissionView; GET route registered',
  lineOf('apps/local-runtime/src/lifecycleIntegration.js', "from '../../../packages/shall-product/src/mergeTrainMissionView.js'") === 86
  && lineOf('apps/local-runtime/src/lifecycleIntegration.js', 'const view = buildMergeTrainMissionView(') === 2074
  && lineOf('apps/local-runtime/src/mergeTrainProviderRoutes.js', "app.get('/api/v1/v7/local-ci/merge-train/mission-view'") === 123
  && lineOf(APP, 'registerMergeTrainMissionViewRoute(app,') === 8572,
  `lifecycle ${lineOf('apps/local-runtime/src/lifecycleIntegration.js', 'const view = buildMergeTrainMissionView(')}, route ${lineOf('apps/local-runtime/src/mergeTrainProviderRoutes.js', "app.get('/api/v1/v7/local-ci/merge-train/mission-view'")}`);

// ---------------------------------------------------------------------------
// 4) Global swarm admission — the ONE audited module wired into authoritative
//    prompt/goal dispatch (governed default).
// ---------------------------------------------------------------------------
check('globalSwarmAdmissionRuntime imports the pure globalSwarmAdmission module',
  lineOf(SWARM_RT, "from '../../../packages/shall-product/src/globalSwarmAdmission.js'") === 28);
check('global swarm admission default mode is governed',
  lineOf(SWARM_RT, "?? 'governed'") === 73 && lineNo(SWARM_RT, 'const baseDelayMs') > 0);
function lineNo(rel, needle) { return lineOf(rel, needle); }
check('app.js creates the governed admission runtime (1075-1082) and the prompt gate (5274-5290)',
  lineOf(APP, 'resolveGlobalSwarmAdmissionMode(globalSwarmAdmissionMode)') === 1075
  && lineOf(APP, 'createPromptSwarmAdmissionGate({') === 5275
  && lineOf(APP, "v7GlobalSwarmAdmissionMode === 'governed'") === 5274);
check('app.js injects swarmAdmission into createGoalPromptWorker and scheduler worker goes through goalAwarePromptWorker',
  lineOf(APP, 'swarmAdmission: v7SwarmAdmissionGate,') === 5354
  && lineOf(APP, 'goalPromptWorker = createGoalPromptWorker({') === 5346
  && lineOf(APP, 'db, worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),') === 5264);
check('goalPromptWorker acquires the swarm lease before innerWorker and releases in finally',
  lineOf(GOAL_WORKER, 'swarmDecision = swarmGate.admission.acquire(swarmRequest);') === 277
  && lineOf(GOAL_WORKER, 'outcome = await innerWorker({ ...restored }, ctx);') === 512
  && lineOf(GOAL_WORKER, 'releaseSwarmLease();') === 568
  && lineOf(GOAL_WORKER, 'const swarmGate = env.swarmAdmission ?? null;') === 234);
check('swarm admission routes registered at app.js:8581 and exposed owner-only',
  lineOf(APP, 'registerGlobalSwarmAdmissionRoutes(app, {') === 8581
  && lineOf(SWARM_RT, 'app.get(SWARM_ADMISSION_ROUTES.status') === 524
  && lineOf(SWARM_RT, 'app.post(SWARM_ADMISSION_ROUTES.revoke') === 542
  && read(SWARM_RT).includes("status: '/api/v1/v7/swarm/admission/status'")
  && read(SWARM_RT).includes("revoke: '/api/v1/v7/swarm/admission/leases/:leaseId/revoke'"));

// ---------------------------------------------------------------------------
// 5) Prompt/goal/model execution path anchors.
// ---------------------------------------------------------------------------
check('runPromptRun entry at app.js:4640', lineOf(APP, 'async function runPromptRun(run, workerCtx = {})') === 4640);
check('conversational branch starts at 4805; model candidates 4813; chatModelCall at 4836',
  lineOf(APP, "if (run.mode !== 'execute' && run.mode !== 'autonomous')") === 4805
  && lineOf(APP, 'const eligible = db.prepare(`SELECT m.id, m.identifier FROM models m LEFT JOIN model_scores') === 4813
  && lineOf(APP, 'const out = await chatModelCall({ model: candidate.identifier, messages, signal: runSignal, contextWindow: 16_384 });') === 4836);
check('defaultChatModel POSTs 127.0.0.1:11434/api/chat directly at app.js:4558 (no admission call)',
  lineOf(APP, "const res = await fetch('http://127.0.0.1:11434/api/chat'") === 4558);
check('role routing at app.js:4914 and explicit model override at 4916',
  lineOf(APP, 'let decision = routeForRole(db, wiId, selected.role, {});') === 4914
  && lineOf(APP, "const explicitModel = db.prepare(\"SELECT id, identifier, source, lifecycle FROM models WHERE id = ? AND source = 'ollama'") === 4916);
check('local coding: modelCall via ollamaCodingModel at 5026, new LocalCodingAgent 5058, agent.run 5069',
  lineOf(APP, 'const run = () => ollamaCodingModel({ model: modelId, ...args });') === 5026
  && lineOf(APP, 'const agent = codingAgentOverride ?? new LocalCodingAgent({') === 5058
  && lineOf(APP, 'const agentResult = await agent.run({') === 5069);
check('ollamaCodingModel POSTs /api/chat loopback-only at codingAgent.js:526/534',
  lineOf('packages/shall-execute/src/codingAgent.js', 'export async function ollamaCodingModel({') === 526
  && lineOf('packages/shall-execute/src/codingAgent.js', 'const res = await fetchImpl(url, {') === 534);
check('DurablePromptScheduler at 5263 with env concurrency defaults 2 / per-project 1 (5265-5266)',
  lineOf(APP, 'const scheduler = new DurablePromptScheduler({') === 5263
  && lineOf(APP, "concurrency: Number(process.env.SHALL_PROMPT_CONCURRENCY ?? 2),") === 5265
  && lineOf(APP, "perProjectConcurrency: Number(process.env.SHALL_PROJECT_CONCURRENCY ?? 1),") === 5266);
check('scheduler.start() at app.js:14629', lineOf(APP, 'scheduler.start();') === 14629);
check('v7PolicyFinalGate definition 4611 and its four call sites 4758/4828/4979/5053',
  lineOf(APP, 'const v7PolicyFinalGate = (run, destination) => {') === 4611
  && JSON.stringify(lineNos(APP, 'v7PolicyFinalGate(run, {')) === JSON.stringify([4758, 4828, 4979, 5053]),
  `calls ${lineNos(APP, 'v7PolicyFinalGate(run, {').join(',')}`);

// ---------------------------------------------------------------------------
// 6) Resource / safety defaults (source-level, at this HEAD).
// ---------------------------------------------------------------------------
check('resource-aware scheduler policy is opt-in SHALL_RESOURCE_AWARE=1',
  lineOf(APP, "const resourceAwareEnvPolicy = process.env.SHALL_RESOURCE_AWARE === '1' ? {") === 5169);
check('resource-profile scheduler gate is opt-in SHALL_RESOURCE_PROFILE_AWARE=1',
  lineOf(APP, "const resourceProfileFlag = process.env.SHALL_RESOURCE_PROFILE_AWARE === '1';") === 5189);
check('execution policy default-ON opt-out SHALL_V7_EXECUTION_POLICY (line 921) and facade default-ON (line 927)',
  lineOf(APP, 'v7ExecutionPolicy = ![') === 921 && lineOf(APP, 'v7BoundaryFacade = ![') === 927);
check('unified spending / egress / budget enforcement opt-in === 1',
  lineOf(APP, "v7UnifiedSpending = process.env.SHALL_V7_UNIFIED_SPENDING === '1'") === 842
  && lineOf(APP, "v7EgressEnforcement = process.env.SHALL_V7_EGRESS_ENFORCEMENT === '1'") === 911
  && lineOf(APP, "v7BudgetEnforcement = process.env.SHALL_V7_BUDGET_ENFORCEMENT === '1'") === 836);
check('egress wraps provider CLI executor and webhook fetch (1015, 1050-1052)',
  lineOf(APP, 'const executor = v7Egress.wrapExecutor(') === 1015
  && lineOf(APP, 'v7Boundary.wrapWebhookFetch(base)(url, init)') === 1051);
check('boundary sink gate wraps owner side-effect sinks (>= 60 v7SinkGate call sites)',
  lineNos(APP, 'v7SinkGate(').length >= 60, `${lineNos(APP, 'v7SinkGate(').length} occurrences`);
check('local coding sandbox: validateAllowedArgv 168, runAllowedCommand 201, limits 421-422',
  lineOf('packages/shall-execute/src/codingAgent.js', 'export function validateAllowedArgv(argv)') === 168
  && lineOf('packages/shall-execute/src/codingAgent.js', 'export function runAllowedCommand(argv,') === 201
  && lineOf('packages/shall-execute/src/codingAgent.js', 'const maxIterations = clampInt(limits.maxIterations, 8, 1, 32);') === 421
  && lineOf('packages/shall-execute/src/codingAgent.js', 'const maxToolCalls = clampInt(limits.maxToolCalls, 24, 1, 100);') === 422);

// ---------------------------------------------------------------------------
// 7) Audit gaps proven statically: token capture + Kiorly + disk enforcement.
// ---------------------------------------------------------------------------
const appLines = lineList(APP);
const promptPath = appLines.slice(4639, 5167).join('\n'); // lines 4640..5167
check('runPromptRun body (4640-5167) has no recordUsage/resource_usage/token-count capture',
  !/recordUsage|resource_usage|prompt_eval_count|eval_count|tokens_input/.test(promptPath));
check('app.js writes outcome-economics usage only from the explicit HTTP routes (14214/14226)',
  JSON.stringify(lineNos(APP, 'outcomeEconomics.recordUsage(')) === JSON.stringify([14214])
  && JSON.stringify(lineNos(APP, 'outcomeEconomics.captureUsageBatch(')) === JSON.stringify([14226]));
const captureGrepFiles = [
  APP, GOAL_WORKER, 'apps/local-runtime/src/v7Runtime.js', 'apps/local-runtime/src/spendingRuntime.js',
  'packages/shall-execute/src/codingAgent.js', 'packages/shall-execute/src/scheduler.js',
  ...walk('packages/shall-inference/src', ['.js']),
];
const captureHits = captureGrepFiles.filter((f) => /prompt_eval_count|eval_count|tokens_input|tokensOutput|tokens_input_tokens/.test(read(f)));
check('no prompt_eval_count / eval_count / tokens_input capture in the prompt/model/spending execution files',
  captureHits.length === 0, captureHits.join(', ') || `${captureGrepFiles.length} files scanned`);
check('Kiorly is not consulted by app.js or the swarm admission runtime (only pure planners + storage policy mention it)',
  !/kiorly/i.test(appText.replace(/kiorly-clinics/g, ''))
  && !/kiorly/i.test(read(SWARM_RT).replace(/Kiorly or filesystem/g, ''))
  && /defer_kiorly_priority/.test(read('packages/shall-product/src/localAIResourceScheduler.js')));
check('worktree create/release runtime calls (4097/4125) do not call planWorktreeOwnership',
  lineOf(APP, 'const row = await createIsolatedWorktree(db, {') === 4097
  && lineOf(APP, 'const updated = await releaseWorktree(db, worktreeId, {') === 4125
  && !appText.includes('planWorktreeOwnership'));

// ---------------------------------------------------------------------------
// 8) Committed evidence-store quick facts (repo-relative, deterministic).
// ---------------------------------------------------------------------------
const review = JSON.parse(read('docs/help/review/help-review-state.v1.json'));
const reviewDecisions = Object.values(review.articles ?? {}).filter((a) => a && a.decision != null && a.decision !== '').length;
const reviewComments = Object.values(review.articles ?? {}).reduce((sum, a) => sum + (Array.isArray(a?.comments) ? a.comments.length : 0), 0);
check('repo Help review store: 0 decisions, 0 comments, 0 events at HEAD',
  reviewDecisions === 0 && reviewComments === 0 && (review.events ?? []).length === 0,
  `articles=${Object.keys(review.articles ?? {}).length} decisions=${reviewDecisions} comments=${reviewComments} events=${(review.events ?? []).length}`);
const r01 = JSON.parse(read('reports/evidence/v10-r01-real-source-manifest-2026-12-23.json'));
check('R01 manifest at HEAD: digestValid=true, gateStatus=blocked, releaseReady=false, 0 artifacts',
  r01?.summary?.digestValid === true && r01?.summary?.gateStatus === 'blocked'
  && r01?.summary?.releaseReady === false && (r01?.manifest?.artifacts ?? []).length === 0,
  `repo.commit=${r01?.manifest?.repo?.commit?.slice(0, 12)} candidate=${r01?.manifest?.candidate?.id}`);
check('R01 manifest records a blocked release gate (valid=false)',
  r01?.validation?.valid === false && r01?.validation?.gateStatus === 'blocked');

// ---------------------------------------------------------------------------
// Output.
// ---------------------------------------------------------------------------
const passed = RESULTS.filter((r) => r.pass).length;
console.log(`W868-AUDIT ${FAILED === 0 ? 'ALL_PASS' : 'FAILED'} checks=${RESULTS.length} pass=${passed} fail=${FAILED} audited=${EXPECTED_HEAD.slice(0, 12)} head=${head.slice(0, 12)}`);
if (process.env.W868_AUDIT_JSON) {
  writeFileSync(process.env.W868_AUDIT_JSON, JSON.stringify({
    schema: 'w868.runtimeIntegrationAudit.staticChecks.v1',
    head, generatedAt: new Date().toISOString(),
    checks: RESULTS.length, pass: passed, fail: FAILED,
    results: RESULTS,
  }, null, 2) + '\n');
}
process.exit(FAILED === 0 ? 0 : 1);
