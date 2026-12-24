import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { classifyChangedPaths, isDocsOnlyPath } from '../../../scripts/ci/classify-changes.mjs';
import { classifyActiveRuns, isAllowedAuditRepository, workflowAllowed, ALLOWED_REPOSITORY } from '../../../scripts/ci/stale-run-audit.mjs';
import { parseBudget, budgetFrom } from '../../../scripts/ci/run-budgeted-tests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const ci = read('.github/workflows/ci.yml');
const security = read('.github/workflows/security.yml');
const release = read('.github/workflows/release.yml');
const hygiene = read('.github/workflows/ci-hygiene.yml');
const dependabot = read('.github/dependabot.yml');
const budget = JSON.parse(read('.github/ci-budget.json'));

test('CI workflow: local-first manual-only trigger, hard timeouts, dormant PR-only cancellation logic, single secret scan', () => {
  assert.match(ci, /^on:\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(ci, /^ {2}(?:push|pull_request|pull_request_target|schedule|repository_dispatch|workflow_call):/m);
  assert.match(ci, /concurrency:\s*\n\s+group: ci-\$\{\{ github\.event_name == 'pull_request' && format\('pr-\{0\}', github\.event\.pull_request\.number\) \|\| format\('run-\{0\}', github\.run_id\) \}\}\s*\n\s+cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(ci, /name: classify-changes[\s\S]*?timeout-minutes: 5/);
  assert.match(ci, /name: secret-scan[\s\S]*?timeout-minutes: 5/);
  assert.match(ci, /name: test[\s\S]*?needs: admission[\s\S]*?if: needs\.admission\.outputs\.admitted == 'true'[\s\S]*?timeout-minutes: 25/);
  assert.equal((ci.match(/run: node scripts\/secret-scan\.mjs/g) || []).length, 1);
  assert.doesNotMatch(security, /pull_request:/);
  assert.doesNotMatch(security, /branches: \[main\]/);
  assert.match(security, /^on:\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(security, /^ {2}schedule:/m);
  assert.doesNotMatch(security, /^\s*(?:-\s*)?cron:/m);
  assert.match(security, /timeout-minutes: 5/);
});

test('CI workflow: Linux chrome, budgeted suite, dependency/browser caches, full history for git tests', () => {
  assert.match(ci, /fetch-depth: 0/);
  assert.match(ci, /cache: npm/);
  assert.match(ci, /cache-dependency-path: package-lock\.json/);
  assert.match(ci, /actions\/cache@v4/);
  assert.match(ci, /playwright-core\/cli\.js install --with-deps chromium/);
  assert.match(ci, /SHALL_CHROME_PATH=/);
  assert.match(ci, /CHROME_PATH=/);
  assert.match(ci, /run-budgeted-tests\.mjs -- node --test --test-concurrency=2 --test-timeout=120000 apps\/local-runtime\/test\/\*\.test\.js packages\/\*\/test\/\*\.test\.js/);
  assert.equal(budget.schema, 'shall.ci-budget.v1');
  assert.ok(budget.maxTestWallSeconds <= budget.maxTestJobMinutes * 60);
  assert.equal(budget.testConcurrency, 2);
});

test('release/hygiene workflows: releases never cancelled; stuck-run audit stays dormant, manual-only, narrow and hard-limited', () => {
  assert.doesNotMatch(release, /^\s+tags:\s/m);
  assert.match(release, /^on:\n {2}workflow_dispatch:\n/m);
  assert.match(release, /^\s+if: \$\{\{ inputs\.approval == 'APPROVED-FROZEN-RELEASE-QUALIFICATION' \}\}$/m);
  assert.match(release, /concurrency:\s*\n\s+group: release-\$\{\{ github\.ref \}\}\s*\n\s+cancel-in-progress: false/);
  assert.match(release, /timeout-minutes: 30/);
  assert.match(release, /actions\/upload-artifact@v7/);
  assert.match(release, /actions\/checkout@v7/);
  assert.match(release, /actions\/setup-node@v7/);
  assert.match(release, /run-budgeted-tests\.mjs/);
  assert.doesNotMatch(hygiene, /^\s*schedule:/m);
  assert.doesNotMatch(hygiene, /^\s*(?:-\s*)?cron:/m);
  assert.match(hygiene, /^on:\n {2}workflow_dispatch:\n/m);
  assert.match(hygiene, /permissions:\s*\n\s+actions: write\s*\n\s+contents: read/);
  assert.match(hygiene, /timeout-minutes: 5/);
  assert.match(hygiene, /stale-run-audit\.mjs/);
  assert.match(hygiene, /STALE_RUN_APPLY: 'true'/);
  assert.equal(Promise.resolve(ALLOWED_REPOSITORY) && ALLOWED_REPOSITORY, 'mshall/shall-control-center');
  assert.equal(isAllowedAuditRepository('mshall/shall-control-center'), true);
  assert.equal(isAllowedAuditRepository('mshall/Kiorly'), false);
  assert.equal(isAllowedAuditRepository('mshall/shall-control-center-fork'), false);
  assert.equal(workflowAllowed({ workflowName: 'release-candidate' }), false);
  assert.equal(workflowAllowed({ workflowName: 'ci', path: '.github/workflows/ci.yml' }), true);
  assert.equal(workflowAllowed({ workflowName: 'security', path: '.github/workflows/security.yml' }), true);
});

test('Dependabot groups npm minor/patch and GitHub Actions updates into bounded PRs', () => {
  assert.match(dependabot, /package-ecosystem: npm/);
  assert.match(dependabot, /package-ecosystem: github-actions/);
  assert.match(dependabot, /npm-minor-patch:\s*\n\s+patterns: \["\*"\]\s*\n\s+update-types: \["minor", "patch"\]/);
  assert.match(dependabot, /github-actions-minor-patch:\s*\n\s+patterns: \["\*"\]\s*\n\s+update-types: \["minor", "patch"\]/);
  assert.match(dependabot, /open-pull-requests-limit: 5/);
  assert.match(dependabot, /open-pull-requests-limit: 3/);
});

test('change-aware classifier is conservative: docs markdown may skip tests; everything else runs them', () => {
  assert.equal(isDocsOnlyPath('README.md'), true);
  assert.equal(isDocsOnlyPath('docs/implementation/NOTE.md'), true);
  assert.equal(isDocsOnlyPath('docs/help/shall-help.v1.json'), false);
  assert.equal(isDocsOnlyPath('docs/help/article.md'), false);
  assert.equal(isDocsOnlyPath('apps/local-runtime/src/app.js'), false);
  assert.equal(isDocsOnlyPath('.github/workflows/ci.yml'), false);
  assert.equal(classifyChangedPaths(['README.md', 'docs/implementation/NOTE.md']).code, false);
  assert.equal(classifyChangedPaths(['README.md', 'docs/implementation/NOTE.md']).docs_only, true);
  assert.equal(classifyChangedPaths(['README.md', 'apps/local-runtime/src/app.js']).code, true);
  assert.equal(classifyChangedPaths([]).code, true);
  assert.equal(classifyChangedPaths(['README.md'], { forceFull: true }).code, true);
  assert.equal(classifyChangedPaths(['docs/help/shall-help.v1.json']).code, true);
});

test('stale-run audit classifies only Shall ci/security active runs; releases and other workflows are never selected', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const at = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
  const runs = [
    { id: 1, workflowName: 'ci', status: 'queued', head_branch: 'main', event: 'push', created_at: at(10), path: '.github/workflows/ci.yml' },
    { id: 2, workflowName: 'ci', status: 'in_progress', head_branch: 'main', event: 'push', created_at: at(8), path: '.github/workflows/ci.yml' },
    { id: 3, workflowName: 'security', status: 'queued', head_branch: 'feature/old', event: 'push', created_at: at(60), path: '.github/workflows/security.yml' },
    { id: 4, workflowName: 'security', status: 'in_progress', head_branch: 'main', event: 'push', created_at: at(50), path: '.github/workflows/security.yml' },
    { id: 5, workflowName: 'release-candidate', status: 'in_progress', head_branch: 'main', event: 'push', created_at: at(500), path: '.github/workflows/release.yml' },
    { id: 6, workflowName: 'ci', status: 'in_progress', head_branch: 'feature/x', event: 'pull_request', created_at: at(10), path: '.github/workflows/ci.yml' },
    { id: 7, workflowName: 'ci', status: 'completed', conclusion: 'success', head_branch: 'main', event: 'push', created_at: at(3), path: '.github/workflows/ci.yml' },
  ];
  const plan = classifyActiveRuns(runs, { now, excludeRunId: 7 });
  const cancel = Object.fromEntries(plan.cancel.map((c) => [c.id, c.reason]));
  assert.equal(cancel[1], 'superseded-by-run-2');
  assert.equal(cancel[2], undefined);
  assert.match(cancel[3], /^stale-queued-/);
  assert.match(cancel[4], /^stale-in-progress-/);
  assert.equal(cancel[5], undefined);
  assert.equal(cancel[6], undefined);
  assert.deepEqual(plan.keep.map((k) => k.id).sort((a, b) => a - b), [2, 6]);
  assert.equal(plan.cancel.some((c) => c.workflowName === 'release-candidate'), false);
  assert.equal(classifyActiveRuns(runs, { now, excludeRunId: 2 }).cancel.some((c) => c.id === 2), false);
});

test('budget parser defaults to safe values and accepts only an explicit -- command', () => {
  assert.deepEqual(parseBudget(JSON.stringify({ maxTestWallSeconds: 12, testConcurrency: 3 })), { maxTestWallSeconds: 12, testConcurrency: 3 });
  assert.deepEqual(parseBudget('not json'), { maxTestWallSeconds: 900, testConcurrency: 2 });
  const spec = budgetFrom(['--', 'node', '--test', 'x.test.js'], { CI_TEST_BUDGET_SECONDS: '5', CI_BUDGET_FILE: path.join(ROOT, '.github/ci-budget.json') });
  assert.equal(spec.command, 'node');
  assert.deepEqual(spec.args, ['--test', 'x.test.js']);
  assert.equal(spec.maxSeconds, 5);
  assert.equal(budgetFrom(['node'], {}).error !== undefined, true);
});
