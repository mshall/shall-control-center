// Focused, keychain-free tests for scripts/local/pipeline.mjs and security-scan.mjs.
// Every fixture is a tiny synthetic git repository in a temp directory: no repository
// full suite, Docker/VM work, Keychain, network, live devices or providers are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  L4_CHECKOUT_BRANCH,
  L4_DEFAULT_BUDGET_SECONDS,
  L4_MAX_BUDGET_SECONDS,
  L4_MIN_BUDGET_SECONDS,
  l4CleanCheckoutLines,
  resolveL4BudgetSeconds,
} from '../../../scripts/local/pipeline.mjs';
import { ALLOWLIST_SCHEMA } from '../../../scripts/branding/check-legacy-branding.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const PIPELINE = path.join(ROOT, 'scripts/local/pipeline.mjs');
const SECURITY = path.join(ROOT, 'scripts/local/security-scan.mjs');
const SECRET_SCAN = path.join(ROOT, 'scripts/secret-scan.mjs');
const PRIVACY_SCAN = path.join(ROOT, 'scripts/privacy-scan.mjs');
const BRAND_GUARD = path.join(ROOT, 'scripts/branding/check-legacy-branding.mjs');

function runNode(args, { cwd = ROOT, env = {}, timeout = 60000 } = {}) {
  const childEnv = { ...process.env };
  // A host L4_BUDGET_SECONDS must never make the local pipeline tests flaky.
  delete childEnv.L4_BUDGET_SECONDS;
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...childEnv, ...env },
  });
  return { status: result.status, signal: result.signal, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function runPipeline(level, args = [], options = {}) {
  return runNode([PIPELINE, level, ...args], options);
}

function parseJson(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function gitOk(cwd, args) {
  const result = git(cwd, args);
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function commitAll(repo, message) {
  gitOk(repo, ['add', '-A']);
  gitOk(repo, ['-c', 'user.name=w658 fixture', '-c', 'user.email=fixture@local', 'commit', '-q', '-m', message]);
}

function write(file, contents) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function passTestSource(name) {
  return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `test('${name} passes', () => { assert.equal(1 + 1, 2); });`,
    '',
  ].join('\n');
}

function failTestSource() {
  return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('deliberate failure', () => { assert.equal(1, 2); });",
    '',
  ].join('\n');
}

function isolationTestSource() {
  return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('throwaway HOME/data env is isolated and keychain-free', () => {",
    "  assert.equal(process.env.SHALL_KEYCHAIN_VAULT_TEST, '0');",
    "  assert.equal(process.env.SHALL_LOCAL_PIPELINE_ISOLATION, '1');",
    "  assert.ok(process.env.SHALL_DATA_DIR && process.env.SHALL_DATA_DIR.includes('shall-local-pipeline-'));",
    "  assert.ok(process.env.HOME && process.env.HOME.includes('shall-local-pipeline-'));",
    "  if (process.env.W658_ORIGINAL_HOME) assert.notEqual(process.env.HOME, process.env.W658_ORIGINAL_HOME);",
    '});',
    '',
  ].join('\n');
}

function browserEnvTestSource() {
  return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('browser step exports chromium and playwright paths', () => {",
    '  assert.ok(process.env.SHALL_CHROME_PATH);',
    '  assert.ok(process.env.CHROME_PATH);',
    '  assert.ok(process.env.SHALL_PLAYWRIGHT_CORE_PATH);',
    '  assert.equal(process.env.SHALL_CHROME_PATH, process.env.CHROME_PATH);',
    '});',
    '',
  ].join('\n');
}

function fakeMigrateSource() {
  return [
    "import { writeFileSync } from 'node:fs';",
    "export function openStore(dbPath) { writeFileSync(dbPath, 'fixture-temp-db'); return { close() {} }; }",
    "export function migrate() { return ['0001-fixture', '0002-fixture']; }",
    '',
  ].join('\n');
}

function makeFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'w658-local-pipeline-'));
  const repo = path.join(dir, 'repo');
  write(path.join(repo, 'package.json'), `${JSON.stringify({
    name: 'w658-fixture',
    version: '0.0.0',
    private: true,
    type: 'module',
    engines: { node: '>=22.5' },
    scripts: {},
  }, null, 2)}\n`);
  write(path.join(repo, 'package-lock.json'), `${JSON.stringify({
    name: 'w658-fixture',
    version: '0.0.0',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: 'w658-fixture', version: '0.0.0' } },
  }, null, 2)}\n`);
  write(path.join(repo, 'README.md'), '# w658 fixture\n');
  write(path.join(repo, 'test/sample.test.js'), passTestSource('sample'));
  write(path.join(repo, 'test/iso.test.js'), isolationTestSource());
  mkdirSync(path.join(repo, 'scripts/local'), { recursive: true });
  cpSync(SECRET_SCAN, path.join(repo, 'scripts/secret-scan.mjs'));
  cpSync(PRIVACY_SCAN, path.join(repo, 'scripts/privacy-scan.mjs'));
  cpSync(SECURITY, path.join(repo, 'scripts/local/security-scan.mjs'));
  gitOk(repo, ['init', '-q', '-b', 'fixture-base']);
  commitAll(repo, 'fixture init');
  return {
    dir,
    repo,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('help and --list describe all five levels without running any check', () => {
  const help = runNode([PIPELINE, '--help']);
  assert.equal(help.status, 0);
  for (const level of ['L0', 'L1', 'L2', 'L3', 'L4']) assert.match(help.stdout, new RegExp(level));
  assert.match(help.stdout, /Keychain/);
  assert.match(help.stdout, /--test-files/);

  const list = runNode([PIPELINE, '--list']);
  assert.equal(list.status, 0);
  for (const level of ['L0', 'L1', 'L2', 'L3', 'L4']) assert.match(list.stdout, new RegExp(`^${level}  `, 'm'));

  const listJson = runNode([PIPELINE, '--list', '--json']);
  assert.equal(listJson.status, 0);
  assert.equal(parseJson(listJson).levels.length, 5);

  const levelHelp = runNode([PIPELINE, 'L1', '--help']);
  assert.equal(levelHelp.status, 0);
  assert.match(levelHelp.stdout, /^L1:/m);

  const securityHelp = runNode([SECURITY, '--help']);
  assert.equal(securityHelp.status, 0);
  assert.match(securityHelp.stdout, /shall\.local-security-scan\.v1/);

  const unknown = runNode([PIPELINE, 'L9']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown level/);
});

test('L0 fails closed when the workflow validator is absent, then passes when it exists (JSON fields intact)', () => {
  const fx = makeFixture();
  try {
    const absent = runPipeline('L0', ['--json', '--no-privacy'], { cwd: fx.repo });
    assert.equal(absent.status, 3, absent.stderr);
    const r = parseJson(absent);
    assert.ok(r, 'L0 must print JSON with --json');
    for (const key of ['level', 'commands', 'durationMs', 'exitCode', 'failures', 'missingPrerequisites', 'skips']) {
      assert.ok(key in r, `missing JSON field: ${key}`);
    }
    assert.equal(r.level, 'L0');
    assert.equal(r.status, 'not-verified');
    assert.equal(r.exitCode, 3);
    assert.equal(r.verified, false);
    assert.ok(Array.isArray(r.commands) && r.commands.length > 0);
    assert.deepEqual(r.failures, []);
    assert.ok(r.missingPrerequisites.some((item) => item.id === 'workflow-trigger-validator' && item.blocking === true));
    assert.ok(r.skips.some((item) => item.id === 'workflow-triggers' && item.blocking === true));
    assert.ok(r.commands.some((item) => item.id === 'secret-scan' && item.exitCode === 0));
    assert.ok(r.commands.filter((item) => item.argv?.includes('--check')).length >= 1);
    assert.equal(r.verifiedChecks.includes('workflow-triggers'), false, 'a skip is never verified');
    assert.ok(r.notApplicable.some((item) => item.id === 'lint'));
    assert.ok(r.notApplicable.some((item) => item.id === 'types'));

    write(path.join(fx.repo, 'scripts/ci/verify-workflow-triggers.mjs'), "console.log('fixture trigger validator ok');\n");
    const present = runPipeline('L0', ['--json'], { cwd: fx.repo });
    assert.equal(present.status, 0, present.stderr);
    const r2 = parseJson(present);
    assert.equal(r2.status, 'passed');
    assert.equal(r2.verified, true);
    assert.equal(r2.exitCode, 0);
    assert.deepEqual(r2.failures, []);
    assert.ok(r2.verifiedChecks.includes('workflow-triggers'));
    assert.ok(r2.commands.some((item) => item.id === 'workflow-triggers' && item.exitCode === 0));
    assert.equal(r2.missingPrerequisites.some((item) => item.blocking === true), false);
    // The fixture ships the privacy scanner: it is advisory and never verified clean.
    assert.ok(r2.steps.some((item) => item.id === 'privacy-scan' && item.advisory === true));
    assert.equal(r2.verifiedChecks.includes('privacy-scan'), false);
  } finally {
    fx.cleanup();
  }
});

test('L0 returns exit 1 with structured failure JSON when a JS syntax check fails', () => {
  const fx = makeFixture();
  try {
    write(path.join(fx.repo, 'scripts/ci/verify-workflow-triggers.mjs'), 'process.exit(0);\n');
    write(path.join(fx.repo, 'scripts/broken.mjs'), 'export const = ;\n');
    const result = runPipeline('L0', ['--json', '--no-privacy'], { cwd: fx.repo });
    assert.equal(result.status, 1);
    const r = parseJson(result);
    assert.ok(r);
    assert.equal(r.status, 'failed');
    assert.equal(r.exitCode, 1);
    assert.equal(r.verified, false);
    assert.ok(r.failures.some((item) => item.stepId === 'syntax:scripts/broken.mjs'));
    assert.ok(r.commands.some((item) => item.id === 'syntax:scripts/broken.mjs' && item.exitCode !== 0));
    assert.equal(typeof r.durationMs, 'number');
  } finally {
    fx.cleanup();
  }
});

const REVIEWED_FIXTURE_ENTRY = {
  id: 'BG-901',
  path: 'docs/legacy-note.md',
  category: 'migration',
  reason: 'Temp fixture migration note that names the retired identity for this pipeline integration test.',
  owner: 'brand-migration fixture owner',
  risk: 'Fixture documentation only; no runtime product identity.',
  migrationStrategy: 'Fixture only; the real repository keeps its own reviewed allowlist.',
  reviewCondition: 'Re-review when this pipeline test or the allowlist schema changes.',
};

function seedLegacyBrandFixture(fx, allowlist = { schema: ALLOWLIST_SCHEMA, entries: [] }) {
  mkdirSync(path.join(fx.repo, 'scripts/branding'), { recursive: true });
  cpSync(BRAND_GUARD, path.join(fx.repo, 'scripts/branding/check-legacy-branding.mjs'));
  write(path.join(fx.repo, 'scripts/branding/allowlist.json'), `${JSON.stringify(allowlist, null, 2)}\n`);
  write(path.join(fx.repo, 'docs/legacy-note.md'), `The former name ${['Shall', 'Control', 'Center'].join(' ')} is recorded here.\n`);
  gitOk(fx.repo, ['add', '-A']);
}

test('L0 blocks on legacy-brand guard findings and passes only on guard exit 0 with a reviewed allowlist', () => {
  const fx = makeFixture();
  try {
    write(path.join(fx.repo, 'scripts/ci/verify-workflow-triggers.mjs'), 'process.exit(0);\n');
    seedLegacyBrandFixture(fx);

    const withFindings = runPipeline('L0', ['--json', '--no-privacy'], { cwd: fx.repo });
    assert.equal(withFindings.status, 1, `guard findings must fail L0: ${withFindings.stderr}`);
    const r = parseJson(withFindings);
    assert.equal(r.status, 'failed');
    assert.equal(r.exitCode, 1);
    assert.equal(r.verified, false);
    assert.ok(r.failures.some((item) => item.stepId === 'branding-guard' && item.exitCode === 1));
    assert.ok(r.verifiedChecks.includes('secret-scan'), 'unrelated passing gates stay verified');
    assert.equal(r.verifiedChecks.includes('branding-guard'), false);
    assert.equal(r.advisory.includes('branding-guard'), false);
    assert.equal(r.brandGuard.blocking, true);
    assert.equal(r.brandGuard.advisory, undefined);
    assert.equal(r.brandGuard.status, 'findings');
    assert.equal(r.brandGuard.exitCode, 1);
    assert.equal(r.brandGuard.findings, 1);
    assert.equal(r.brandGuard.unallowed, 1);
    assert.equal(r.brandGuard.allowlisted, 0);
    assert.equal(r.brandGuard.allowlistEntries, 0);
    assert.equal(r.brandGuard.allowlistErrors, 0);
    const step = r.steps.find((item) => item.id === 'branding-guard');
    assert.ok(step);
    assert.equal(step.status, 'failed');
    assert.equal(step.advisory, undefined);
    assert.equal(step.blocking, true);
    assert.equal(step.unallowed, 1);
    assert.match(step.message, /unallowed legacy-brand finding/);
    assert.ok(r.commands.some((item) => item.id === 'branding-guard' && item.advisory === false && item.exitCode === 1));

    write(path.join(fx.repo, 'scripts/branding/allowlist.json'), `${JSON.stringify({
      schema: ALLOWLIST_SCHEMA,
      entries: [REVIEWED_FIXTURE_ENTRY],
    }, null, 2)}\n`);
    gitOk(fx.repo, ['add', '-A']);

    const clean = runPipeline('L0', ['--json', '--no-privacy'], { cwd: fx.repo });
    assert.equal(clean.status, 0, clean.stderr);
    const rc = parseJson(clean);
    assert.equal(rc.status, 'passed');
    assert.equal(rc.verified, true);
    assert.deepEqual(rc.failures, []);
    assert.ok(rc.verifiedChecks.includes('branding-guard'), 'a passing guard is a verified blocking gate');
    assert.equal(rc.advisory.includes('branding-guard'), false);
    assert.equal(rc.brandGuard.blocking, true);
    assert.equal(rc.brandGuard.status, 'clean');
    assert.equal(rc.brandGuard.findings, 1);
    assert.equal(rc.brandGuard.allowlisted, 1);
    assert.equal(rc.brandGuard.unallowed, 0);
    assert.equal(rc.brandGuard.allowlistEntries, 1);
    assert.equal(rc.brandGuard.allowlistErrors, 0);
    const cleanStep = rc.steps.find((item) => item.id === 'branding-guard');
    assert.equal(cleanStep.status, 'passed');
    assert.equal(cleanStep.advisory, undefined);
    assert.equal(cleanStep.blocking, true);
    assert.ok(rc.commands.some((item) => item.id === 'branding-guard' && item.advisory === false && item.exitCode === 0));
  } finally {
    fx.cleanup();
  }
});

test('L0 blocks when the legacy-brand guard allowlist is invalid or expired (guard exit 2)', () => {
  const fx = makeFixture();
  try {
    write(path.join(fx.repo, 'scripts/ci/verify-workflow-triggers.mjs'), 'process.exit(0);\n');
    seedLegacyBrandFixture(fx, {
      schema: ALLOWLIST_SCHEMA,
      entries: [{ ...REVIEWED_FIXTURE_ENTRY, expires: '2000-01-01' }],
    });

    const expired = runPipeline('L0', ['--json', '--no-privacy'], { cwd: fx.repo });
    assert.equal(expired.status, 1, `expired allowlist must fail L0: ${expired.stderr}`);
    const r = parseJson(expired);
    assert.equal(r.status, 'failed');
    assert.equal(r.exitCode, 1);
    assert.equal(r.verified, false);
    assert.ok(r.failures.some((item) => item.stepId === 'branding-guard' && item.exitCode === 2));
    assert.equal(r.verifiedChecks.includes('branding-guard'), false);
    assert.equal(r.advisory.includes('branding-guard'), false);
    assert.equal(r.brandGuard.blocking, true);
    assert.equal(r.brandGuard.status, 'error');
    assert.equal(r.brandGuard.exitCode, 2);
    assert.equal(r.brandGuard.expiredEntries, 1);
    assert.ok(r.brandGuard.allowlistErrors >= 1);
    const step = r.steps.find((item) => item.id === 'branding-guard');
    assert.equal(step.status, 'failed');
    assert.equal(step.advisory, undefined);
    assert.match(step.message, /invalid or expired/);

    write(path.join(fx.repo, 'scripts/branding/allowlist.json'), '{ not-json\n');
    gitOk(fx.repo, ['add', '-A']);
    const malformed = runPipeline('L0', ['--json', '--no-privacy'], { cwd: fx.repo });
    assert.equal(malformed.status, 1);
    const rm = parseJson(malformed);
    assert.equal(rm.status, 'failed');
    assert.equal(rm.brandGuard.status, 'error');
    assert.equal(rm.brandGuard.exitCode, 2);
    assert.equal(rm.brandGuard.allowlistErrors, 1);
    assert.ok(rm.failures.some((item) => item.stepId === 'branding-guard' && item.exitCode === 2));
  } finally {
    fx.cleanup();
  }
});

test('L0 keeps a missing legacy-brand guard as a non-blocking, never-verified skip for minimal fixtures', () => {
  const fx = makeFixture();
  try {
    write(path.join(fx.repo, 'scripts/ci/verify-workflow-triggers.mjs'), 'process.exit(0);\n');
    const result = runPipeline('L0', ['--json', '--no-privacy'], { cwd: fx.repo });
    assert.equal(result.status, 0, result.stderr);
    const r = parseJson(result);
    assert.equal(r.status, 'passed');
    assert.equal(r.verified, true);
    assert.equal(r.brandGuard.blocking, false);
    assert.equal(r.brandGuard.status, 'skipped');
    assert.ok(r.skips.some((item) => item.id === 'branding-guard' && item.blocking === false));
    assert.equal(r.failures.some((item) => item.stepId === 'branding-guard'), false);
    assert.equal(r.verifiedChecks.includes('branding-guard'), false);
    assert.equal(r.advisory.includes('branding-guard'), false);
    assert.equal(r.steps.some((item) => item.id === 'branding-guard'), false);
    assert.ok(r.verifiedChecks.includes('secret-scan'));
  } finally {
    fx.cleanup();
  }
});

test('L1 refuses no selection, globs without opt-in, directories and non-test files (never runs a suite)', () => {
  const fx = makeFixture();
  try {
    const cases = [
      [],
      ['--json'],
      ['--test-files', 'test/*.test.js', '--json'],
      ['--files', 'scripts/secret-scan.mjs', '--json'],
      ['--files', 'test', '--json'],
      ['--files', 'test/missing.test.js', '--json'],
      ['--files', '../escape.test.js', '--json'],
      ['--since', 'not-a-sha', '--json'],
    ];
    for (const args of cases) {
      const result = runPipeline('L1', args, { cwd: fx.repo });
      assert.equal(result.status, 2, `expected usage exit 2 for ${JSON.stringify(args)}: ${result.stderr}`);
      if (args.includes('--json')) {
        const r = parseJson(result);
        assert.ok(r, `usage error must still emit JSON for ${JSON.stringify(args)}`);
        assert.equal(r.status, 'usage-error');
        assert.equal(r.exitCode, 2);
        assert.deepEqual(r.commands, []);
      }
      assert.equal(/--test-timeout=120000/.test(result.stdout), false, 'no test command may run for an invalid selection');
    }

    // Explicit glob opt-in is the only way to expand a glob; it still runs only matched tests.
    const explicitGlob = runPipeline('L1', ['--test-files', 'test/*.test.js', '--allow-glob', '--json'], { cwd: fx.repo });
    assert.equal(explicitGlob.status, 0, explicitGlob.stderr);
    const expanded = parseJson(explicitGlob);
    assert.deepEqual(expanded.selectedTestFiles, ['test/iso.test.js', 'test/sample.test.js']);
  } finally {
    fx.cleanup();
  }
});

test('L1 runs only the explicit test, uses keychain-free temp isolation, and leaves the source tree untouched', () => {
  const fx = makeFixture();
  try {
    const beforeStatus = gitOk(fx.repo, ['status', '--porcelain']);
    const beforeSample = readFileSync(path.join(fx.repo, 'test/sample.test.js'), 'utf8');
    const beforePackage = readFileSync(path.join(fx.repo, 'package.json'), 'utf8');

    const result = runPipeline('L1', ['--test-files', 'test/sample.test.js', '--json'], {
      cwd: fx.repo,
      env: { W658_ORIGINAL_HOME: process.env.HOME ?? '' },
    });
    assert.equal(result.status, 0, result.stderr);
    const r = parseJson(result);
    assert.equal(r.status, 'passed');
    assert.equal(r.verified, true);
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.selectedTestFiles, ['test/sample.test.js']);
    assert.equal(r.commands.length, 1);
    const command = r.commands[0];
    assert.equal(command.id, 'tests');
    assert.equal(command.exitCode, 0);
    assert.ok(command.argv.includes('--test'));
    assert.ok(command.argv.includes('--test-concurrency=1'));
    assert.ok(command.argv.includes('--test-timeout=120000'));
    assert.ok(command.argv.includes('test/sample.test.js'));
    assert.equal(command.argv.includes('test/iso.test.js'), false, 'unselected tests must not run');
    assert.equal(r.isolation.keychainDisabled, true);
    assert.equal(existsSync(r.isolation.root), false, 'throwaway isolation dir is cleaned');

    // A selected fixture test asserts the throwaway HOME/SHALL_DATA_DIR and keychain-disabled env.
    const isoRun = runPipeline('L1', ['--test-files', 'test/iso.test.js', '--json'], {
      cwd: fx.repo,
      env: { W658_ORIGINAL_HOME: process.env.HOME ?? '' },
    });
    assert.equal(isoRun.status, 0, isoRun.stderr);

    // Nothing in the source tree changed and no untracked files appeared.
    assert.equal(readFileSync(path.join(fx.repo, 'test/sample.test.js'), 'utf8'), beforeSample);
    assert.equal(readFileSync(path.join(fx.repo, 'package.json'), 'utf8'), beforePackage);
    assert.equal(gitOk(fx.repo, ['status', '--porcelain']), beforeStatus);
  } finally {
    fx.cleanup();
  }
});

test('L1 returns exit 1 with failure details and bounded output tails when a selected test fails', () => {
  const fx = makeFixture();
  try {
    write(path.join(fx.repo, 'test/fail.test.js'), failTestSource());
    const result = runPipeline('L1', ['--test-files', 'test/fail.test.js', '--json'], { cwd: fx.repo });
    assert.equal(result.status, 1);
    const r = parseJson(result);
    assert.equal(r.status, 'failed');
    assert.equal(r.exitCode, 1);
    assert.equal(r.verified, false);
    assert.equal(r.commands[0].status, 'failed');
    assert.notEqual(r.commands[0].exitCode, 0);
    assert.ok(r.failures.some((item) => item.stepId === 'tests'));
    assert.equal(typeof r.commands[0].stderrTail, 'string');
    assert.ok(r.commands[0].stderrTail.length <= 3000);
  } finally {
    fx.cleanup();
  }
});

test('L1 --since selects changed and untracked test files only', () => {
  const fx = makeFixture();
  try {
    const base = gitOk(fx.repo, ['rev-parse', 'HEAD']);
    write(path.join(fx.repo, 'test/changed.test.js'), passTestSource('changed'));
    commitAll(fx.repo, 'add changed test');

    const result = runPipeline('L1', ['--since', base, '--json'], { cwd: fx.repo });
    assert.equal(result.status, 0, result.stderr);
    const r = parseJson(result);
    assert.deepEqual(r.selectedTestFiles, ['test/changed.test.js']);
    assert.ok(r.commands[0].argv.includes('test/changed.test.js'));
    assert.equal(r.commands[0].argv.includes('test/sample.test.js'), false);

    write(path.join(fx.repo, 'test/untracked.test.js'), passTestSource('untracked'));
    const second = runPipeline('L1', ['--since', base, '--json'], { cwd: fx.repo });
    assert.equal(second.status, 0, second.stderr);
    const r2 = parseJson(second);
    assert.deepEqual(r2.selectedTestFiles, ['test/changed.test.js', 'test/untracked.test.js']);
  } finally {
    fx.cleanup();
  }
});

test('L2 refuses the main checkout and runs only inside a linked worker worktree with temp isolation', () => {
  const fx = makeFixture();
  try {
    const mainRefused = runPipeline('L2', ['--test-files', 'test/iso.test.js', '--json'], { cwd: fx.repo });
    assert.equal(mainRefused.status, 2);
    const refused = parseJson(mainRefused);
    assert.ok(refused);
    assert.equal(refused.status, 'usage-error');
    assert.deepEqual(refused.commands, []);
    assert.match(mainRefused.stderr, /main checkout|linked worktree/i);

    const worktree = path.join(fx.dir, 'worker-wt');
    gitOk(fx.repo, ['worktree', 'add', '-q', '-b', 'worker/fixture', worktree, 'HEAD']);
    const before = gitOk(fx.repo, ['status', '--porcelain']);
    const env = { W658_ORIGINAL_HOME: process.env.HOME ?? '' };
    const ok = runPipeline('L2', ['--test-files', 'test/iso.test.js', '--json'], { cwd: worktree, env });
    assert.equal(ok.status, 0, ok.stderr);
    const r = parseJson(ok);
    assert.equal(r.level, 'L2');
    assert.equal(r.status, 'passed');
    assert.equal(r.verified, true);
    assert.equal(r.worktree, realpathSync(worktree));
    assert.equal(r.isLinkedWorktree, true);
    assert.equal(r.isolation.keychainDisabled, true);
    assert.ok(r.commands[0].argv.includes('--test-concurrency=1'));
    assert.equal(existsSync(r.isolation.root), false, 'throwaway isolation dir is cleaned');
    assert.equal(gitOk(fx.repo, ['status', '--porcelain']), before, 'main checkout is untouched');

    const viaFlag = runPipeline('L2', ['--worktree', worktree, '--test-files', 'test/iso.test.js', '--json'], { cwd: fx.repo, env });
    assert.equal(viaFlag.status, 0, viaFlag.stderr);
    assert.equal(parseJson(viaFlag).worktree, realpathSync(worktree));
  } finally {
    fx.cleanup();
  }
});

test('L3 runs security, targeted tests and temp-DB migrations against the integrated SHA without touching repo data', () => {
  const fx = makeFixture();
  try {
    write(path.join(fx.repo, 'packages/shall-store/src/migrate.js'), fakeMigrateSource());
    commitAll(fx.repo, 'add fixture migrate module');
    const head = gitOk(fx.repo, ['rev-parse', 'HEAD']);

    const result = runPipeline('L3', [
      '--sha', head,
      '--steps', 'security,tests,migrations',
      '--test-files', 'test/sample.test.js',
      '--json',
    ], { cwd: fx.repo });
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout.slice(0, 2000)}`);
    const r = parseJson(result);
    assert.equal(r.level, 'L3');
    assert.equal(r.status, 'passed');
    assert.equal(r.verified, true);
    assert.equal(r.exitCode, 0);
    assert.equal(r.sha, head);
    assert.equal(r.requestedSha, head);
    assert.deepEqual(r.requestedSteps, ['security', 'tests', 'migrations']);
    assert.deepEqual(r.notRequestedSteps, ['build', 'browser']);
    const ids = r.commands.map((item) => item.id);
    assert.ok(ids.includes('security'));
    assert.ok(ids.includes('tests'));
    assert.ok(ids.includes('migrations'));

    const tests = r.commands.find((item) => item.id === 'tests');
    assert.ok(tests.argv.includes('--test-concurrency=2'));
    assert.ok(tests.argv.includes('--test-timeout=120000'));
    assert.ok(tests.argv.includes('test/sample.test.js'));
    assert.equal(tests.argv[0], process.execPath, 'fixture lacks the CI budget wrapper, so node --test runs directly');

    assert.equal(r.security.secretScan.status, 'passed');
    assert.equal(r.security.networkUsed, false);
    assert.ok(r.security.counts.secretScan.scannedFiles >= 1);
    assert.ok(r.security.privacy.history.commitsScanned >= 1);
    assert.ok(Array.isArray(r.security.missingPrerequisites));
    assert.ok(r.security.missingPrerequisites.some((item) => item.id === 'npm-audit' && item.blocking === false));

    const migrationStep = r.steps.find((item) => item.id === 'migrations');
    assert.equal(migrationStep.status, 'passed');
    assert.equal(migrationStep.applied, 2);
    assert.equal(migrationStep.insideRepo, false);
    assert.ok(migrationStep.dbPath.startsWith(r.isolation.root));
    assert.equal(existsSync(migrationStep.dbPath), false, 'temp DB is cleaned up');
    assert.equal(existsSync(path.join(fx.repo, 'data')), false, 'the default repo data dir is never created');
    assert.equal(gitOk(fx.repo, ['status', '--porcelain']), '', 'repo stays clean');

    const mismatch = runPipeline('L3', [
      '--sha', '0000000', '--steps', 'tests', '--test-files', 'test/sample.test.js', '--json',
    ], { cwd: fx.repo });
    assert.equal(mismatch.status, 2);
    const m = parseJson(mismatch);
    assert.equal(m.status, 'usage-error');
    assert.deepEqual(m.commands, []);

    const pkg = JSON.parse(readFileSync(path.join(fx.repo, 'package.json'), 'utf8'));
    pkg.scripts.build = "node -e \"console.log('fixture build ok')\"";
    write(path.join(fx.repo, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
    const built = runPipeline('L3', ['--steps', 'build', '--json'], { cwd: fx.repo });
    assert.equal(built.status, 0, built.stderr);
    const rb = parseJson(built);
    assert.ok(rb.verifiedChecks.includes('build'));
    assert.ok(rb.commands.some((item) => item.id === 'build' && item.exitCode === 0));
  } finally {
    fx.cleanup();
  }
});

test('L3 browser E2E is prerequisite-gated: missing prerequisites exit 3 without running, present prerequisites run', () => {
  const fx = makeFixture();
  try {
    write(path.join(fx.repo, 'test/browser-e2e.test.js'), browserEnvTestSource());
    commitAll(fx.repo, 'add browser e2e fixture');

    const missing = runPipeline('L3', [
      '--steps', 'tests,browser',
      '--test-files', 'test/browser-e2e.test.js',
      '--chromium', path.join(fx.dir, 'missing-chrome'),
      '--playwright-core', path.join(fx.dir, 'missing-pw'),
      '--json',
    ], { cwd: fx.repo });
    assert.equal(missing.status, 3, missing.stderr);
    const rm = parseJson(missing);
    assert.equal(rm.status, 'not-verified');
    assert.equal(rm.verified, false);
    assert.ok(rm.missingPrerequisites.some((item) => item.id === 'chromium' && item.blocking === true));
    assert.ok(rm.missingPrerequisites.some((item) => item.id === 'playwright-core' && item.blocking === true));
    assert.ok(rm.skips.some((item) => item.id === 'browser-e2e' && item.blocking === true));
    assert.deepEqual(rm.commands, [], 'browser test must not execute while prerequisites are missing');
    assert.equal(rm.verifiedChecks.includes('browser-e2e'), false);
    assert.ok(rm.notApplicable.some((item) => item.id === 'tests'));

    const fakeChrome = path.join(fx.dir, 'fake-chrome');
    writeFileSync(fakeChrome, '#!/bin/sh\nexit 0\n');
    chmodSync(fakeChrome, 0o755);
    const fakePlaywright = path.join(fx.dir, 'fake-playwright-core');
    write(path.join(fakePlaywright, 'package.json'), `${JSON.stringify({ name: 'playwright-core', version: '0.0.0' })}\n`);

    const present = runPipeline('L3', [
      '--steps', 'tests,browser',
      '--test-files', 'test/browser-e2e.test.js',
      '--chromium', fakeChrome,
      '--playwright-core', fakePlaywright,
      '--json',
    ], { cwd: fx.repo });
    assert.equal(present.status, 0, present.stderr);
    const rp = parseJson(present);
    assert.equal(rp.verified, true);
    assert.ok(rp.verifiedChecks.includes('browser-e2e'));
    const browserCommand = rp.commands.find((item) => item.id === 'browser-e2e');
    assert.ok(browserCommand);
    assert.ok(browserCommand.argv.includes('test/browser-e2e.test.js'));
    assert.ok(browserCommand.argv.includes('--test-concurrency=1'));

    // A selected browser test without the browser step is skipped (blocking), not executed unguarded.
    const notRequested = runPipeline('L3', [
      '--steps', 'tests', '--test-files', 'test/browser-e2e.test.js', '--json',
    ], { cwd: fx.repo });
    assert.equal(notRequested.status, 3, notRequested.stderr);
    const nr = parseJson(notRequested);
    assert.ok(nr.skips.some((item) => item.id === 'browser-e2e' && item.blocking === true));
    assert.deepEqual(nr.commands, []);
  } finally {
    fx.cleanup();
  }
});

test('security-scan wrapper reports counts/exit codes offline and blocks on tracked-tree secret findings', () => {
  const fx = makeFixture();
  try {
    const wrapper = path.join(fx.repo, 'scripts/local/security-scan.mjs');
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const ok = spawnSync(process.execPath, [wrapper, '--json', '--history=5'], { cwd: fx.repo, encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024, env: cleanEnv });
    assert.equal(ok.status, 0, ok.stderr);
    const r = parseJson(ok);
    assert.ok(r, `security wrapper must emit JSON (stdout=${String(ok.stdout).slice(0, 300)} stderr=${String(ok.stderr).slice(0, 300)})`);
    assert.equal(r.schema, 'shall.local-security-scan.v1');
    assert.equal(r.networkUsed, false);
    assert.equal(r.status, 'passed');
    assert.equal(r.verifiedChecks.includes('secret-scan'), true);
    assert.equal(r.secretScan.status, 'passed');
    assert.ok(r.secretScan.scannedFiles >= 1);
    assert.equal(typeof r.privacy.tree.findings, 'number');
    assert.ok(r.privacy.history.commitsScanned >= 1);
    assert.ok(r.missingPrerequisites.some((item) => item.id === 'npm-audit' && item.blocking === false));
    assert.equal(r.commands.some((item) => item.command.includes('audit')), false, 'npm audit is opt-in only');
    assert.ok(r.commands.some((item) => item.id === 'secret-scan'));
    assert.ok(r.commands.some((item) => item.id === 'privacy-scan' && item.advisory === true));

    // Synthetic credential-shaped fixture makes the blocking current-tree secret gate exit 1.
    writeFileSync(path.join(fx.repo, 'leak.txt'), ['AKIA', 'ABCDEFGHIJKLMNOP'].join(''));
    const bad = runNode([wrapper, '--json', '--no-history', '--no-deps'], { cwd: fx.repo });
    assert.equal(bad.status, 1);
    const rb = parseJson(bad);
    assert.equal(rb.status, 'failed');
    assert.ok(rb.secretScan.findings >= 1);
    assert.ok(rb.failures.some((item) => item.stepId === 'secret-scan'));
    assert.equal(rb.secretScan.findings, 1);
  } finally {
    fx.cleanup();
  }
});

test('L4 --plan is validated, plan-only, and never invokes docker build/run (fake engine log)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w658-l4-plan-'));
  try {
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const log = path.join(dir, 'docker.log');
    const docker = path.join(bin, 'docker');
    writeFileSync(docker, [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$W658_DOCKER_LOG"',
      'case "$1" in info) printf "27.0.0\\n"; exit 0 ;; esac',
      'exit 0',
      '',
    ].join('\n'));
    chmodSync(docker, 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}`, W658_DOCKER_LOG: log };

    const result = runNode([PIPELINE, 'L4', '--plan', '--json'], { cwd: ROOT, env });
    assert.equal(result.status, 0, result.stderr);
    const r = parseJson(result);
    assert.equal(r.level, 'L4');
    assert.equal(r.status, 'plan-only');
    assert.equal(r.exitCode, 0);
    assert.equal(r.planOnly, true);
    assert.equal(r.executed, false);
    assert.equal(r.verified, false);
    assert.deepEqual(r.commands, []);
    assert.equal(r.planValidation.ok, true, JSON.stringify(r.planValidation.checks.filter((item) => !item.ok)));
    assert.deepEqual(r.plan.steps.map((item) => item.id), ['clean-checkout', 'build-image', 'run-full-regression', 'cleanup']);

    const shell = r.plan.shell;
    assert.match(shell, /--network none/);
    assert.match(shell, /--cpus 2\b/);
    assert.match(shell, /--memory 10g\b/);
    assert.match(shell, /--pids-limit 512\b/);
    // Local L4 wall budget defaults to the CI value (900) and is passed as env.
    assert.equal(r.budgetSeconds, L4_DEFAULT_BUDGET_SECONDS);
    assert.equal(r.budgetSeconds, 900);
    assert.equal(r.resources.budgetSeconds, 900);
    assert.equal(r.plan.budgetSeconds, 900);
    assert.equal(r.budget.source, 'default');
    assert.equal(r.budget.envVar, 'CI_TEST_BUDGET_SECONDS');
    assert.match(shell, /-e CI_TEST_BUDGET_SECONDS=900\b/);
    assert.ok(shell.includes('-e CI_TEST_BUDGET_SECONDS=900 "$L4_IMAGE"'));
    const defaultRunStep = r.plan.steps.find((item) => item.id === 'run-full-regression');
    assert.ok(defaultRunStep.command.includes('-e CI_TEST_BUDGET_SECONDS=900 '));
    assert.equal((shell.match(/ (?:run) /g) || []).length, 1, 'still exactly one container run');
    assert.match(shell, /scripts\/local\/l4\.Dockerfile/);
    assert.match(shell, /scripts\/local\/l4-container\.sh/);

    // R01/build-source-manifest needs a current branch: the checkout must be a local
    // non-detached branch at the exact integrated SHA, not `git checkout --detach`.
    assert.equal(r.plan.checkout.branch, L4_CHECKOUT_BRANCH);
    assert.equal(r.plan.checkout.branch, 'l4-candidate');
    assert.equal(r.plan.checkout.localBranch, true);
    assert.equal(r.plan.checkout.detached, false);
    assert.equal(r.plan.checkout.exactSha, r.sha);
    assert.equal(r.plan.checkout.headVerified, true);
    assert.equal(r.plan.checkout.cleanStatusVerified, true);
    assert.equal(r.plan.checkout.disposable, true);
    assert.equal(r.plan.checkout.submodulesInitialized, false);
    assert.ok(shell.includes(`checkout -B ${L4_CHECKOUT_BRANCH} '${r.sha}'`));
    assert.doesNotMatch(shell, /checkout --detach/);
    assert.match(shell, /symbolic-ref --quiet --short HEAD/);
    assert.match(shell, /test "\$\(git -C "\$L4_WORK\/src" rev-parse HEAD\)" = '/);
    assert.ok(shell.includes('test -z "$(git -C "$L4_WORK/src" status --porcelain)"'));
    assert.doesNotMatch(shell, /submodule update|--recurse-submodules/);
    const cleanCheckout = r.plan.steps.find((item) => item.id === 'clean-checkout');
    assert.ok(cleanCheckout);
    assert.ok(cleanCheckout.command.includes(`checkout -B ${L4_CHECKOUT_BRANCH} '${r.sha}'`));
    for (const id of [
      'clean-clone-at-exact-sha', 'non-detached-local-branch', 'clean-working-tree', 'no-submodule-network-init',
      'nonroot-node-user', 'node-home-env', 'playwright-cache-node-home', 'workdir-not-work-substring',
      'checkout-owned-by-node', 'lsof-installed', 'container-refuses-root',
      'l4-wall-budget-env', 'container-honours-test-budget',
    ]) {
      const check = r.planValidation.checks.find((item) => item.id === id);
      assert.ok(check, `missing plan validation check: ${id}`);
      assert.equal(check.ok, true, `plan validation check failed: ${id}`);
    }

    const dockerfile = r.plan.dockerfile.content;
    assert.match(dockerfile, /^FROM node:24-bookworm$/m);
    assert.match(dockerfile, /npm ci --ignore-scripts --no-audit --no-fund/);
    assert.match(dockerfile, /node_modules\/playwright-core\/cli\.js install --with-deps chromium/);
    // GitHub-runner parity: non-root node user from /shall-control-center, HOME/cache under node HOME.
    assert.match(dockerfile, /^WORKDIR \/shall-control-center$/m);
    assert.doesNotMatch(dockerfile, /^WORKDIR \/work$/m);
    assert.match(dockerfile, /^USER node$/m);
    assert.match(dockerfile, /^ENV HOME=\/home\/node$/m);
    assert.match(dockerfile, /^ENV PLAYWRIGHT_BROWSERS_PATH=\/home\/node\/\.cache\/ms-playwright$/m);
    assert.match(dockerfile, /COPY --chown=node:node \. \./);
    assert.match(dockerfile, /chown -R node:node \/shall-control-center \/home\/node\/\.cache/);
    assert.match(dockerfile, /apt-get install[^\n]*\blsof\b/);
    const userLines = [...dockerfile.matchAll(/^USER\s+(\S+)\s*$/gm)].map((match) => match[1]);
    assert.equal(userLines[userLines.length - 1], 'node');

    const containerScript = r.plan.containerScript.content;
    assert.match(containerScript, /node scripts\/secret-scan\.mjs/);
    assert.match(containerScript, /run-budgeted-tests\.mjs/);
    assert.match(containerScript, /apps\/local-runtime\/test\/\*\.test\.js packages\/\*\/test\/\*\.test\.js/);
    assert.match(containerScript, /git archive --format=tar\.gz --prefix=shall-control-center\//);
    assert.match(containerScript, /scripts\/shall\.mjs --version/);
    assert.match(containerScript, /if \[ "\$\(id -u\)" -eq 0 \]/);
    assert.match(containerScript, /PLAYWRIGHT_BROWSERS_PATH:-\$\{HOME:-\/nonexistent\}\/\.cache\/ms-playwright/);
    assert.match(containerScript, /refusing to run as root/i);
    assert.match(containerScript, /CI_TEST_BUDGET_SECONDS:-900/);
    assert.match(containerScript, /CI_TEST_BUDGET_SECONDS must be an integer between 60 and 7200/);
    assert.match(containerScript, /-lt 60/);
    assert.match(containerScript, /-gt 7200/);
    assert.match(containerScript, /CI_TEST_BUDGET_SECONDS="\$BUDGET_SECONDS" \\\n  node scripts\/ci\/run-budgeted-tests\.mjs/);

    const containerCommands = r.plan.containerCommands.map((item) => item.command).join('\n');
    assert.match(containerCommands, /run-budgeted-tests\.mjs -- node --test --test-concurrency=2 --test-timeout=120000 apps\/local-runtime\/test\/\*\.test\.js packages\/\*\/test\/\*\.test\.js/);
    assert.match(containerCommands, /git archive --format=tar\.gz --prefix=shall-control-center\//);
    assert.match(containerCommands, /scripts\/shall\.mjs --version/);
    assert.equal(r.resources.cpus, 2);
    assert.equal(r.resources.memory, '10g');
    assert.equal(r.resources.pidsLimit, 512);
    assert.equal(r.resources.maxContainers, 1);
    assert.equal(r.resources.maxHeavySuites, 1);

    const logged = existsSync(log) ? readFileSync(log, 'utf8') : '';
    assert.ok(logged.includes('info'), 'engine availability is probed');
    for (const line of logged.split('\n').filter(Boolean)) {
      assert.equal(/^(run|build|image|exec|create)\b/.test(line), false, `L4 --plan must not invoke: ${line}`);
    }

    // Omitting --plan also defaults to plan-only execution.
    const defaulted = runNode([PIPELINE, 'L4', '--json'], { cwd: ROOT, env });
    assert.equal(defaulted.status, 0, defaulted.stderr);
    assert.equal(parseJson(defaulted).executed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeDocker(dir) {
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = path.join(dir, 'docker.log');
  const docker = path.join(bin, 'docker');
  writeFileSync(docker, [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$W658_DOCKER_LOG"',
    'case "$1" in info) printf "27.0.0\\n"; exit 0 ;; esac',
    'exit 0',
    '',
  ].join('\n'));
  chmodSync(docker, 0o755);
  return { log, env: { PATH: `${bin}:${process.env.PATH}`, W658_DOCKER_LOG: log } };
}

test('L4 local wall budget: --budget-seconds and L4_BUDGET_SECONDS adjust only the container budget env', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w698-l4-budget-'));
  try {
    const fake = makeFakeDocker(dir);

    const envRun = runNode([PIPELINE, 'L4', '--plan', '--json'], {
      cwd: ROOT,
      env: { ...fake.env, L4_BUDGET_SECONDS: '2400' },
    });
    assert.equal(envRun.status, 0, envRun.stderr);
    const er = parseJson(envRun);
    assert.equal(er.budgetSeconds, 2400);
    assert.equal(er.budget.source, 'env');
    assert.equal(er.budget.envVar, 'CI_TEST_BUDGET_SECONDS');
    assert.equal(er.resources.budgetSeconds, 2400);
    assert.equal(er.plan.budgetSeconds, 2400);
    assert.ok(er.plan.shell.includes('-e CI_TEST_BUDGET_SECONDS=2400 "$L4_IMAGE"'));
    assert.ok(er.plan.steps.find((item) => item.id === 'run-full-regression').command.includes('-e CI_TEST_BUDGET_SECONDS=2400 '));
    assert.equal(er.planValidation.ok, true, JSON.stringify(er.planValidation.checks.filter((item) => !item.ok)));
    assert.equal(er.planValidation.checks.find((item) => item.id === 'l4-wall-budget-env').ok, true);

    // Flag beats env; all other L4 caps and gates stay identical.
    const flagRun = runNode([PIPELINE, 'L4', '--plan', '--json', '--budget-seconds', '3600'], {
      cwd: ROOT,
      env: { ...fake.env, L4_BUDGET_SECONDS: '2400' },
    });
    assert.equal(flagRun.status, 0, flagRun.stderr);
    const fr = parseJson(flagRun);
    assert.equal(fr.budgetSeconds, 3600);
    assert.equal(fr.budget.source, 'flag');
    assert.equal(fr.resources.budgetSeconds, 3600);
    assert.equal(fr.plan.budgetSeconds, 3600);
    assert.ok(fr.plan.shell.includes('-e CI_TEST_BUDGET_SECONDS=3600 "$L4_IMAGE"'));
    assert.equal(fr.plan.shell.includes('CI_TEST_BUDGET_SECONDS=2400'), false);
    assert.equal(fr.planValidation.ok, true, JSON.stringify(fr.planValidation.checks.filter((item) => !item.ok)));
    assert.equal(fr.resources.cpus, 2);
    assert.equal(fr.resources.memory, '10g');
    assert.equal(fr.resources.pidsLimit, 512);
    assert.equal(fr.resources.networkAtRun, 'none');
    assert.equal(fr.resources.maxContainers, 1);
    assert.match(fr.plan.shell, /--network none/);
    assert.equal((fr.plan.shell.match(/ (?:run) /g) || []).length, 1, 'still exactly one container run');

    // Inclusive boundaries, including --budget-seconds=<n>.
    const low = runNode([PIPELINE, 'L4', '--plan', '--json', '--budget-seconds=60'], { cwd: ROOT, env: fake.env });
    assert.equal(low.status, 0, low.stderr);
    assert.equal(parseJson(low).budgetSeconds, 60);
    const high = runNode([PIPELINE, 'L4', '--plan', '--json', '--budget-seconds', '7200'], { cwd: ROOT, env: fake.env });
    assert.equal(high.status, 0, high.stderr);
    assert.equal(parseJson(high).budgetSeconds, 7200);
    assert.equal(parseJson(high).planValidation.ok, true);

    // The flag is L4-only and must not be accepted by lower levels.
    const l0 = runNode([PIPELINE, 'L0', '--json', '--budget-seconds', '1200'], { cwd: ROOT, env: fake.env });
    assert.equal(l0.status, 2, l0.stderr);
    assert.equal(parseJson(l0).status, 'usage-error');

    // Official CI/PR budget files are untouched at 900.
    const ciYaml = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    assert.match(ciYaml, /CI_TEST_BUDGET_SECONDS: 900/);
    assert.equal(JSON.parse(readFileSync(path.join(ROOT, '.github/ci-budget.json'), 'utf8')).maxTestWallSeconds, 900);

    // Plan-only: the fake engine was only probed with `info`, never run/build.
    for (const line of readFileSync(fake.log, 'utf8').split('\n').filter(Boolean)) {
      assert.equal(/^(run|build|image|exec|create)\b/.test(line), false, `L4 --plan must not invoke: ${line}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('L4 local wall budget validation rejects non-integers/out-of-range flag and env values before executing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w698-l4-budget-bad-'));
  try {
    const fake = makeFakeDocker(dir);
    const badFlags = ['59', '7201', 'abc', '1.5', '900.5', ''];
    for (const value of badFlags) {
      const result = runNode([PIPELINE, 'L4', '--plan', '--json', `--budget-seconds=${value}`], { cwd: ROOT, env: fake.env });
      assert.equal(result.status, 2, `--budget-seconds=${value} must be a usage error`);
      const r = parseJson(result);
      assert.equal(r.status, 'usage-error');
      assert.match(r.failures[0].message, /between 60 and 7200/);
    }
    const missingValue = runNode([PIPELINE, 'L4', '--plan', '--json', '--budget-seconds'], { cwd: ROOT, env: fake.env });
    assert.equal(missingValue.status, 2);
    assert.match(missingValue.stderr, /--budget-seconds requires a value/);

    for (const value of ['59', '7201', 'abc', '900.5', '-10']) {
      const result = runNode([PIPELINE, 'L4', '--plan', '--json'], {
        cwd: ROOT,
        env: { ...fake.env, L4_BUDGET_SECONDS: value },
      });
      assert.equal(result.status, 2, `L4_BUDGET_SECONDS=${value} must be a usage error`);
      const r = parseJson(result);
      assert.equal(r.status, 'usage-error');
      assert.match(r.failures[0].message, /between 60 and 7200/);
    }

    // Defaults and precedence are also covered directly as a pure function.
    assert.equal(L4_MIN_BUDGET_SECONDS, 60);
    assert.equal(L4_MAX_BUDGET_SECONDS, 7200);
    assert.deepEqual(resolveL4BudgetSeconds(null, {}), { budgetSeconds: L4_DEFAULT_BUDGET_SECONDS, source: 'default' });
    assert.deepEqual(resolveL4BudgetSeconds(null, { L4_BUDGET_SECONDS: '' }), { budgetSeconds: 900, source: 'default' });
    assert.deepEqual(resolveL4BudgetSeconds(null, { L4_BUDGET_SECONDS: '1200' }), { budgetSeconds: 1200, source: 'env' });
    assert.deepEqual(resolveL4BudgetSeconds('600', { L4_BUDGET_SECONDS: '1200' }), { budgetSeconds: 600, source: 'flag' });
    assert.throws(() => resolveL4BudgetSeconds('59', {}), /between 60 and 7200/);
    assert.throws(() => resolveL4BudgetSeconds(null, { L4_BUDGET_SECONDS: '7201' }), /between 60 and 7200/);
    assert.throws(() => resolveL4BudgetSeconds('12.5', {}), /between 60 and 7200/);

    // Invalid budgets never reach a container run/build; the fake engine only saw info probes.
    const logged = existsSync(fake.log) ? readFileSync(fake.log, 'utf8') : '';
    for (const line of logged.split('\n').filter(Boolean)) {
      assert.equal(/^(run|build|image|exec|create)\b/.test(line), false, `invalid budget must not invoke: ${line}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('L4 clean checkout commands produce a clean local non-detached branch at the exact SHA', () => {
  const fx = makeFixture();
  try {
    const sha = gitOk(fx.repo, ['rev-parse', 'HEAD']);
    const work = path.join(fx.dir, 'l4-work');
    mkdirSync(work, { recursive: true });
    const script = l4CleanCheckoutLines(fx.repo, sha).join('\n');
    const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
      cwd: fx.dir,
      encoding: 'utf8',
      env: { ...process.env, L4_WORK: work },
    });
    assert.equal(result.status, 0, result.stderr);
    const src = path.join(work, 'src');
    assert.equal(gitOk(src, ['rev-parse', 'HEAD']), sha);
    assert.equal(gitOk(src, ['symbolic-ref', '--quiet', '--short', 'HEAD']), L4_CHECKOUT_BRANCH);
    assert.equal(gitOk(src, ['rev-parse', '--abbrev-ref', 'HEAD']), 'l4-candidate');
    assert.equal(gitOk(src, ['branch', '--show-current']), 'l4-candidate');
    assert.equal(gitOk(src, ['status', '--porcelain']), '');
    // The branch is disposable and exists only in the temp clone; the caller repo is untouched.
    assert.equal(gitOk(fx.repo, ['status', '--porcelain']), '');
    const mainHasBranch = spawnSync('git', ['-C', fx.repo, 'show-ref', '--verify', '--quiet', 'refs/heads/l4-candidate'], { encoding: 'utf8' });
    assert.notEqual(mainHasBranch.status, 0, 'the source repository must not gain the temp branch');
    // The R01 failure mode was `symbolic-ref` reporting a detached HEAD; a status-0 branch name is what it needs.
    const branchName = spawnSync('git', ['-C', src, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' });
    assert.equal(branchName.status, 0);
    assert.equal(branchName.stdout.trim(), 'l4-candidate');
  } finally {
    fx.cleanup();
  }
});

test('L4 --execute refuses an unavailable container engine without launching any container', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w658-l4-exec-'));
  try {
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const log = path.join(dir, 'docker.log');
    const docker = path.join(bin, 'docker');
    writeFileSync(docker, [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$W658_DOCKER_LOG"',
      'exit 1',
      '',
    ].join('\n'));
    chmodSync(docker, 0o755);
    const result = runNode([PIPELINE, 'L4', '--execute', '--json'], {
      cwd: ROOT,
      env: { PATH: `${bin}:${process.env.PATH}`, W658_DOCKER_LOG: log },
    });
    assert.equal(result.status, 3, result.stderr);
    const r = parseJson(result);
    assert.equal(r.status, 'not-verified');
    assert.equal(r.executed, false);
    assert.equal(r.verified, false);
    assert.ok(r.skips.some((item) => item.id === 'execute-l4' && item.blocking === true));
    assert.ok(r.missingPrerequisites.some((item) => item.id === 'container-engine' && item.blocking === true));
    const logged = readFileSync(log, 'utf8');
    for (const line of logged.split('\n').filter(Boolean)) {
      assert.equal(/^(run|build)\b/.test(line), false, 'no heavy container command may run when the engine is unavailable');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
