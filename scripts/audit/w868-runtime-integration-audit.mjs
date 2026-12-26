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
//   * W872 UPDATE (G3 wired): the historical absence of automatic token-usage
//     capture on the prompt/model path is replaced by positive checks that the
//     default local Ollama chat + coding paths now capture provider-returned
//     counts into resource_usage through the capture-aware shall-inference
//     adapters. The historical audit report is unchanged.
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
// W872 UPDATE (G3 wired): the audit's historical tip was 4ce0e86d. The current
// tip is WIRED_TIP = 70d31fb4 (Round 249: w869 storage enforcement + w870/w871
// evidence merged; 4ce0e86d is its ancestor), and W872 wired actual local
// token capture on top of it. A tree is accepted when:
//   * 4ce0e86d is an ancestor of WIRED_TIP and WIRED_TIP is an ancestor of HEAD;
//   * every path different between WIRED_TIP and HEAD is a W872 G3 wiring file
//     (no pins/R01/other product files may differ).
const WIRED_TIP = '70d31fb43d8909693f831cd2e58f088146cbe538';
const W872_WIRING_PATHS = new Set([
  'apps/local-runtime/src/app.js',
  'apps/local-runtime/test/w872-local-token-cost-runtime.test.js',
  'packages/shall-inference/src/index.js',
  'packages/shall-inference/src/localUsage.js',
  'packages/shall-inference/test/localUsage.test.js',
  'packages/shall-product/src/outcomeEconomics.js',
  'packages/shall-product/test/outcomeEconomics.test.js',
  'scripts/audit/w868-runtime-integration-audit.mjs',
  'scripts/local/w872-local-token-capture-evidence.mjs',
  'docs/implementation/workstreams/w872-local-token-cost-runtime.md',
]);
const W872_WIRING_PREFIXES = ['reports/evidence/w872-local-token-cost-runtime/'];
const isW872WiringPath = (p) => W872_WIRING_PATHS.has(p) || W872_WIRING_PREFIXES.some((prefix) => p.startsWith(prefix));
let auditedTreeOk = false;
let changedSinceWiredTip = [];
let ancestorChainOk = false;
try {
  execFileSync('git', ['merge-base', '--is-ancestor', EXPECTED_HEAD, WIRED_TIP], { cwd: ROOT, stdio: 'ignore' });
  execFileSync('git', ['merge-base', '--is-ancestor', WIRED_TIP, head], { cwd: ROOT, stdio: 'ignore' });
  ancestorChainOk = true;
  changedSinceWiredTip = execFileSync('git', ['diff', '--name-only', WIRED_TIP, head], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter(Boolean);
  auditedTreeOk = changedSinceWiredTip.every(isW872WiringPath);
} catch { auditedTreeOk = false; }
check('tree builds on Round-249 tip 70d31fb4 (descendant of audited 4ce0e86d); changes since the tip are only W872 G3 wiring files',
  ancestorChainOk && auditedTreeOk,
  `head=${head.slice(0, 12)} wiredTip=${WIRED_TIP.slice(0, 12)} audited=${EXPECTED_HEAD.slice(0, 12)} changedSinceTip=${changedSinceWiredTip.length} notW872=[${changedSinceWiredTip.filter((p) => !isW872WiringPath(p)).join(',')}]`);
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
check('app.js line 14262 registers registerTokenAccountingRoute + registerBudgetForecastRoute',
  lineOf(APP, 'registerTokenAccountingRoute(app,') === 14262 && lineOf(APP, 'registerBudgetForecastRoute(app,') === 14262);
check('token accounting route constant + GET handler',
  lineOf('apps/local-runtime/src/tokenAccountingApi.js', "TOKEN_ACCOUNTING_ROUTE_PATH = '/api/v1/outcome-economics/token-accounting'") === 27
  && lineOf('apps/local-runtime/src/tokenAccountingApi.js', 'app.get(TOKEN_ACCOUNTING_ROUTE_PATH') === 424);
check('token accounting calls pure aggregateTokenUsage from the GET view builder',
  lineOf('apps/local-runtime/src/tokenAccountingApi.js', 'aggregateTokenUsage(normalized') === 364);
check('budget forecast route constant + GET handler + pure forecastBudget call',
  lineOf('apps/local-runtime/src/budgetForecastApi.js', "BUDGET_FORECAST_ROUTE_PATH = '/api/v1/v7/budget/forecast'") === 52
  && lineOf('apps/local-runtime/src/budgetForecastApi.js', 'app.get(BUDGET_FORECAST_ROUTE_PATH') === 1269
  && lineOf('apps/local-runtime/src/budgetForecastApi.js', 'report = forecastBudget({') === 1060);
check('storage admission GET-only route registered at app.js:7139',
  lineOf(APP, 'registerStorageAdmissionRoute(app,') === 7139
  && lineOf('apps/local-runtime/src/storageAdmissionApi.js', "STORAGE_ADMISSION_PATH = '/api/v1/v7/storage/admission'") === 69
  && lineOf('apps/local-runtime/src/storageAdmissionApi.js', 'app.get(STORAGE_ADMISSION_PATH') === 782);
// W872 UPDATE: w869 (merged in Round 249, before the WIRED_TIP) legitimately
// added the default-on storage enforcement module storageRuntimeAdmission.js.
check('storageBudget.js is imported only by the storage admission/inventory/enforcement modules; evaluateAdmission is called only inside storageAdmissionApi and storageRuntimeAdmission',
  JSON.stringify(runtimeFiles.filter((f) => read(f).includes('storageBudget.js')).sort())
    === JSON.stringify(['apps/local-runtime/src/storageAdmissionApi.js', 'apps/local-runtime/src/storageInventoryScanner.js', 'apps/local-runtime/src/storageRuntimeAdmission.js'])
  && JSON.stringify(runtimeFiles.filter((f) => read(f).includes('evaluateAdmission(')))
    === JSON.stringify(['apps/local-runtime/src/storageAdmissionApi.js', 'apps/local-runtime/src/storageRuntimeAdmission.js']),
  `importers ${runtimeFiles.filter((f) => read(f).includes('storageBudget.js')).join(',')}`);
check('storage admission api emits no non-GET route', count('apps/local-runtime/src/storageAdmissionApi.js', 'app.post(') === 0 && count('apps/local-runtime/src/storageAdmissionApi.js', 'app.delete(') === 0);
check('help review routes registered at app.js:2451 (GET 622 / POST decisions 659 / POST comments 697)',
  lineOf(APP, 'registerHelpReviewRoutes(app,') === 2451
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
  && lineOf(APP, 'registerMergeTrainMissionViewRoute(app,') === 8617,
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
  && lineOf(APP, 'createPromptSwarmAdmissionGate({') === 5320
  && lineOf(APP, "v7GlobalSwarmAdmissionMode === 'governed'") === 5319);
check('app.js injects swarmAdmission into createGoalPromptWorker and scheduler worker goes through goalAwarePromptWorker',
  lineOf(APP, 'swarmAdmission: v7SwarmAdmissionGate,') === 5399
  && lineOf(APP, 'goalPromptWorker = createGoalPromptWorker({') === 5391
  && lineOf(APP, 'db, worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),') === 5309);
check('goalPromptWorker acquires the swarm lease before innerWorker and releases in finally',
  lineOf(GOAL_WORKER, 'swarmDecision = swarmGate.admission.acquire(swarmRequest);') === 277
  && lineOf(GOAL_WORKER, 'outcome = await innerWorker({ ...restored }, ctx);') === 512
  && lineOf(GOAL_WORKER, 'releaseSwarmLease();') === 568
  && lineOf(GOAL_WORKER, 'const swarmGate = env.swarmAdmission ?? null;') === 234);
check('swarm admission routes registered at app.js:8581 and exposed owner-only',
  lineOf(APP, 'registerGlobalSwarmAdmissionRoutes(app, {') === 8626
  && lineOf(SWARM_RT, 'app.get(SWARM_ADMISSION_ROUTES.status') === 524
  && lineOf(SWARM_RT, 'app.post(SWARM_ADMISSION_ROUTES.revoke') === 542
  && read(SWARM_RT).includes("status: '/api/v1/v7/swarm/admission/status'")
  && read(SWARM_RT).includes("revoke: '/api/v1/v7/swarm/admission/leases/:leaseId/revoke'"));

// ---------------------------------------------------------------------------
// 5) Prompt/goal/model execution path anchors.
// ---------------------------------------------------------------------------
// W872 UPDATE: anchors below are shifted only by the G3 wiring lines added in
// app.js (capture-aware adapters + ledger call sites); semantics are unchanged.
check('runPromptRun entry at app.js:4656', lineOf(APP, 'async function runPromptRun(run, workerCtx = {})') === 4656);
check('conversational branch starts at 4821; model candidates 4829; chatModelCall at 4853',
  lineOf(APP, "if (run.mode !== 'execute' && run.mode !== 'autonomous')") === 4821
  && lineOf(APP, 'const eligible = db.prepare(`SELECT m.id, m.identifier FROM models m LEFT JOIN model_scores') === 4829
  && lineOf(APP, 'const out = await chatModelCall({ model: candidate.identifier, messages, signal: runSignal, contextWindow: 16_384 });') === 4853);
// W872 UPDATE (G3 wired): defaultChatModel no longer POSTs inline; it calls the
// capture-aware loopback adapter ollamaChatModelWithUsage from shall-inference.
check('defaultChatModel delegates to capture-aware ollamaChatModelWithUsage at app.js:4564 (loopback-only in localUsage.js)',
  lineOf(APP, 'const run = () => ollamaChatModelWithUsage({ model, messages, signal, contextWindow });') === 4564
  && !/fetch\('http:\/\/127\.0\.0\.1:11434\/api\/chat'/.test(APP));
check('role routing at app.js:4944 and explicit model override at 4946',
  lineOf(APP, 'let decision = routeForRole(db, wiId, selected.role, {});') === 4944
  && lineOf(APP, "const explicitModel = db.prepare(\"SELECT id, identifier, source, lifecycle FROM models WHERE id = ? AND source = 'ollama'") === 4946);
// W872 UPDATE (G3 wired): the coding modelCall now uses the capture-aware
// adapter; LocalCodingAgent/agent.run positions shift by the wiring lines.
check('local coding: modelCall via capture-aware ollamaCodingModelWithUsage at 5060, new LocalCodingAgent 5103, agent.run 5114',
  lineOf(APP, 'const invoke = () => ollamaCodingModelWithUsage({ model: modelId, ...args });') === 5060
  && lineOf(APP, 'const agent = codingAgentOverride ?? new LocalCodingAgent({') === 5103
  && lineOf(APP, 'const agentResult = await agent.run({') === 5114);
check('legacy ollamaCodingModel export stays untouched at codingAgent.js:526/534 (app.js no longer calls it)',
  lineOf('packages/shall-execute/src/codingAgent.js', 'export async function ollamaCodingModel({') === 526
  && lineOf('packages/shall-execute/src/codingAgent.js', 'const res = await fetchImpl(url, {') === 534);
check('DurablePromptScheduler at 5308 with env concurrency defaults 2 / per-project 1 (5310-5311)',
  lineOf(APP, 'const scheduler = new DurablePromptScheduler({') === 5308
  && lineOf(APP, "concurrency: Number(process.env.SHALL_PROMPT_CONCURRENCY ?? 2),") === 5310
  && lineOf(APP, "perProjectConcurrency: Number(process.env.SHALL_PROJECT_CONCURRENCY ?? 1),") === 5311);
check('scheduler.start() at app.js:14674', lineOf(APP, 'scheduler.start();') === 14674);
check('v7PolicyFinalGate definition 4627 and its four call sites 4774/4844/5009/5098',
  lineOf(APP, 'const v7PolicyFinalGate = (run, destination) => {') === 4627
  && JSON.stringify(lineNos(APP, 'v7PolicyFinalGate(run, {')) === JSON.stringify([4774, 4844, 5009, 5098]),
  `calls ${lineNos(APP, 'v7PolicyFinalGate(run, {').join(',')}`);

// ---------------------------------------------------------------------------
// 6) Resource / safety defaults (source-level, at this HEAD).
// ---------------------------------------------------------------------------
check('resource-aware scheduler policy is opt-in SHALL_RESOURCE_AWARE=1',
  lineOf(APP, "const resourceAwareEnvPolicy = process.env.SHALL_RESOURCE_AWARE === '1' ? {") === 5214);
check('resource-profile scheduler gate is opt-in SHALL_RESOURCE_PROFILE_AWARE=1',
  lineOf(APP, "const resourceProfileFlag = process.env.SHALL_RESOURCE_PROFILE_AWARE === '1';") === 5234);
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
const promptStart = lineOf(APP, 'async function runPromptRun(run, workerCtx = {})');
const promptEnd = lineOf(APP, "const resourceAwareEnvPolicy = process.env.SHALL_RESOURCE_AWARE === '1' ? {");
const promptPath = appLines.slice(promptStart - 1, promptEnd - 1).join('\n');
// W872 UPDATE (G3 wired): at the audited commit 4ce0e86d runPromptRun had no
// usage capture. At this tip the default local Ollama chat + coding paths call
// recordLocalModelUsage(...) once per actual completed inference; the ledger
// row is written through OutcomeEconomicsService.recordUsage. The historical
// "no capture" assertion is replaced by positive wiring anchors.
const localUsagePath = 'packages/shall-inference/src/localUsage.js';
const localUsageText = existsSync(join(ROOT, localUsagePath)) ? read(localUsagePath) : '';
check('W872/G3: runPromptRun body calls recordLocalModelUsage once in the chat branch and once in the coding branch',
  promptStart > 0 && promptEnd > promptStart
  && lineNos(APP, 'recordLocalModelUsage({').length === 2
  && promptPath.includes('recordLocalModelUsage({')
  && /branch: 'chat'/.test(promptPath) && /branch: 'coding'/.test(promptPath)
  && !/recordUsage|resource_usage|prompt_eval_count|eval_count|tokens_input/.test(promptPath),
  `recordLocalModelUsage call sites ${lineNos(APP, 'recordLocalModelUsage({').join(',')}; no direct ledger/token parsing in runPromptRun`);
check('W872/G3: capture-aware Ollama adapters live in packages/shall-inference and are imported by app.js',
  appText.includes('createLocalUsageLedger, ollamaChatModelWithUsage, ollamaCodingModelWithUsage')
  && (lineList(APP)[103] ?? '').includes("from '@shall/shall-inference'")
  && lineOf(APP, 'const run = () => ollamaChatModelWithUsage({ model, messages, signal, contextWindow });') > 0
  && lineOf(APP, 'const invoke = () => ollamaCodingModelWithUsage({ model: modelId, ...args });') > 0
  && !/await ollamaCodingModel\(/.test(appText),
  `chat adapter line ${lineOf(APP, 'ollamaChatModelWithUsage({')} / coding adapter line ${lineOf(APP, 'ollamaCodingModelWithUsage({ model: modelId')}`);
check('W872/G3: app.js writes outcome-economics usage only through recordUsage (explicit routes 14259 + single runtime ledger 1111) and captureUsageBatch (14271)',
  JSON.stringify(lineNos(APP, 'outcomeEconomics.recordUsage(')) === JSON.stringify([1111, 14259])
  && JSON.stringify(lineNos(APP, 'outcomeEconomics.captureUsageBatch(')) === JSON.stringify([14271])
  && /const localUsageLedger = createLocalUsageLedger\(\{ recordUsage: \(input\) => outcomeEconomics\.recordUsage\(input\) \}\);/.test(appText)
  && !/INSERT INTO resource_usage/i.test(appText));
const captureGrepFiles = [
  APP, GOAL_WORKER, 'apps/local-runtime/src/v7Runtime.js', 'apps/local-runtime/src/spendingRuntime.js',
  'packages/shall-execute/src/codingAgent.js', 'packages/shall-execute/src/scheduler.js',
  ...walk('packages/shall-inference/src', ['.js']),
];
const captureHits = captureGrepFiles.filter((f) => /prompt_eval_count|eval_count|tokens_input|tokensOutput|tokens_input_tokens/.test(read(f)));
// W872 UPDATE (G3 wired): token-count parsing now exists only in the dedicated
// capture-aware adapter module packages/shall-inference/src/localUsage.js.
// app.js/goalPromptWorker/spending/v7Runtime/codingAgent/scheduler stay free of
// direct count parsing; the standalone ollamaCodingModel export is untouched.
check('W872/G3: prompt_eval_count / eval_count parsing exists only in the dedicated shall-inference localUsage adapter module',
  JSON.stringify(captureHits) === JSON.stringify([localUsagePath])
  && /export function extractOllamaUsage\(/.test(localUsageText)
  && /body\.prompt_eval_count/.test(localUsageText) && /body\.eval_count/.test(localUsageText)
  && !/prompt_eval_count|eval_count/.test(appText),
  captureHits.join(', ') || `${captureGrepFiles.length} files scanned`);
check('W872/G3: capture adapters are loopback-only, stream:false and keep the existing request shapes',
  /LOOPBACK_HOSTS = Object\.freeze\(\['127\.0\.0\.1', 'localhost', '::1', '\[::1\]'\]\)/.test(localUsageText)
  && /export async function ollamaChatModelWithUsage\(/.test(localUsageText)
  && /export async function ollamaCodingModelWithUsage\(/.test(localUsageText)
  && count(localUsagePath, 'stream: false') === 2
  && /num_ctx: contextWindow, temperature \}/.test(localUsageText)
  && /num_ctx: contextWindow, temperature: 0\.1, num_predict: 2048/.test(localUsageText)
  && localUsageText.includes('if (!res.ok) throw new Error(`local chat HTTP ${res.status}`)')
  && localUsageText.includes('if (!res.ok) throw new Error(`Ollama chat HTTP ${res.status}`)'));
const outcomeSource = read('packages/shall-product/src/outcomeEconomics.js');
check('W872/G3: recordUsage supports optional idempotencyKey (deterministic project-scoped id; legacy behavior when absent)',
  outcomeSource.includes('idempotencyKey = null')
  && outcomeSource.includes('shall-outcome-record-usage-v1')
  && outcomeSource.includes('usage already recorded with different values for this idempotency key'));
check('Kiorly is not consulted by app.js or the swarm admission runtime (only pure planners + storage policy mention it)',
  !/kiorly/i.test(appText.replace(/kiorly-clinics/g, ''))
  && !/kiorly/i.test(read(SWARM_RT).replace(/Kiorly or filesystem/g, ''))
  && /defer_kiorly_priority/.test(read('packages/shall-product/src/localAIResourceScheduler.js')));
check('worktree create/release runtime calls (4102/4130) do not call planWorktreeOwnership',
  lineOf(APP, 'const row = await createIsolatedWorktree(db, {') === 4102
  && lineOf(APP, 'const updated = await releaseWorktree(db, worktreeId, {') === 4130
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
