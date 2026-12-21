import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCAN = fileURLToPath(new URL('../../../scripts/privacy-scan.mjs', import.meta.url));
const AT = String.fromCharCode(64);

// All fixture values are assembled at runtime so this test file itself does not
// contain a contiguous synthetic email/home path/token that the repository-wide
// privacy scan would flag.
const AUTHOR_EMAIL = ['privacy-scan-author', 'example.invalid'].join(AT);
const SYNTHETIC_EMAIL = ['privacy.audit.fixture', 'example.invalid'].join(AT);
const PRIVATE_TOKEN = 'acme' + '-private-fixture';
const HOME_PATH = ['', 'Users', 'fixture-owner', 'Documents', 'project'].join('/');
const LINUX_HOME_PATH = ['', 'home', 'fixture-owner', 'project'].join('/');
const PRIVATE_KEY = ('-----BEGIN' + ' OPENSSH PRIVATE KEY-----')
  + '\nfixture-key-material-only\n'
  + '-----END OPENSSH PRIVATE KEY-----';
const AWS_KEY = 'AKIA' + 'FIXTURE' + '000000000';
const GITHUB_TOKEN_IN_TEXT = 'ghp' + '_' + 'A'.repeat(36);
const GITHUB_TOKEN_IN_BINARY = 'ghp' + '_' + 'B'.repeat(36);
const CLOUD_ACCOUNT = '1234' + '56789012';
const ARN_VALUE = 'arn:aws:iam::' + CLOUD_ACCOUNT + ':user/fixture-user';
const NETWORK_IP = '10.20.' + '30.40';
const MARKER_WORD = 'CONFI' + 'DENTIAL';
const MARKER_RULE = 'pro' + 'prietary-marker';

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};

function runGit(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function writeFiles(cwd, files) {
  const root = resolve(cwd);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  for (const [relativePath, content] of Object.entries(files)) {
    const target = resolve(cwd, relativePath);
    assert.ok(target.startsWith(rootPrefix), `fixture path escaped temp repo: ${relativePath}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function initRepo(files = { 'README.md': 'Clean fixture repository.\n' }) {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-scan-test-'));
  runGit(dir, 'init', '-q');
  runGit(dir, 'checkout', '-q', '-b', 'main');
  runGit(dir, 'config', 'user.name', 'Privacy Scan Fixture');
  runGit(dir, 'config', 'user.email', AUTHOR_EMAIL);
  writeFiles(dir, files);
  runGit(dir, 'add', '-A');
  runGit(dir, 'commit', '-q', '-m', 'fixture baseline');
  return dir;
}

function commitAll(dir, message) {
  runGit(dir, 'add', '-A');
  runGit(dir, 'commit', '-q', '-m', message);
}

function runScan(dir, args = []) {
  const env = { ...process.env, ...GIT_ENV, PRIVACY_SCAN_PRIVATE_TOKENS: '' };
  return spawnSync(process.execPath, [SCAN, '--no-gh', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env,
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function parseReport(result) {
  assert.ok([0, 1].includes(result.status), `scan exited ${result.status}: ${result.stderr.slice(0, 500)}`);
  return JSON.parse(result.stdout);
}

function assertRedacted(result, rawValues) {
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  for (const raw of rawValues) {
    assert.ok(!combined.includes(raw), 'output leaked a synthetic sensitive fixture value');
  }
}

test('clean fixture passes in tree and allowed-history modes', () => {
  const repo = initRepo({
    'README.md': 'Clean fixture repository.\n',
    'package.json': `${JSON.stringify({ name: 'privacy-scan-clean-fixture', private: true, license: 'MIT' }, null, 2)}\n`,
  });
  try {
    let result = runScan(repo, ['--json']);
    assert.equal(result.status, 0, result.stderr);
    let report = parseReport(result);
    assert.equal(report.ok, true);
    assert.equal(report.summary.totalFindings, 0);
    assert.equal(report.summary.tree.findings, 0);
    assert.equal(report.summary.history.enabled, false);

    result = runScan(repo);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No findings in the scanned scope/);

    // A normal repo has a commit author email. Allow only that synthetic
    // metadata finding so the fixture can prove the content/history path is clean.
    result = runScan(repo, ['--json', '--history=all', '--allow', 'commit-author-email:*']);
    assert.equal(result.status, 0, result.stderr);
    report = parseReport(result);
    assert.equal(report.summary.history.commitsScanned, 1);
    assert.equal(report.summary.history.findings, 0);
    assert.ok(report.summary.history.allowlistedMatches >= 1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('dirty fixture detects categories, redacts values, skips binaries and gates on findings', () => {
  const notes = [
    'Synthetic privacy fixture.',
    `Contact: ${SYNTHETIC_EMAIL}`,
    `Home: ${HOME_PATH}`,
    `Linux home: ${LINUX_HOME_PATH}`,
    `Project: ${PRIVATE_TOKEN}`,
    `Private key header: ${PRIVATE_KEY}`,
    `Access key: ${AWS_KEY}`,
    `Token: ${GITHUB_TOKEN_IN_TEXT}`,
    `Account: aws_account_id=${CLOUD_ACCOUNT}`,
    `Principal: ${ARN_VALUE}`,
    `Network: ${NETWORK_IP}`,
    `Marker: ${MARKER_WORD}`,
  ].join('\n') + '\n';
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(`\n${GITHUB_TOKEN_IN_BINARY}\n`, 'utf8'),
  ]);
  const repo = initRepo({
    'README.md': 'Dirty fixture repository; synthetic data only.\n',
    'package.json': `${JSON.stringify({ name: 'privacy-scan-dirty-fixture', private: true, license: 'MIT' }, null, 2)}\n`,
    'docs/notes.md': notes,
    'fixtures/capture.png': png,
    '.env': 'FIXTURE_ONLY=1\n',
    '.env.example': 'FIXTURE_ONLY=\n',
    'runtime/app.db': 'placeholder\n',
    'backups/notes.bak': 'placeholder\n',
    'logs/runtime.log': 'placeholder\n',
    'certs/fixture.key': 'placeholder\n',
  });
  const rawValues = [
    SYNTHETIC_EMAIL,
    HOME_PATH,
    LINUX_HOME_PATH,
    PRIVATE_TOKEN,
    PRIVATE_KEY,
    AWS_KEY,
    GITHUB_TOKEN_IN_TEXT,
    GITHUB_TOKEN_IN_BINARY,
    CLOUD_ACCOUNT,
    ARN_VALUE,
    NETWORK_IP,
    MARKER_WORD,
  ];
  try {
    let result = runScan(repo, ['--json', '--private-token', PRIVATE_TOKEN]);
    assert.equal(result.status, 1, result.stderr);
    let report = parseReport(result);
    assert.equal(report.ok, false);
    assertRedacted(result, rawValues);

    const byRule = report.summary.tree.byRule;
    for (const rule of [
      'home-path', 'private-key', 'aws-access-key', 'github-token', 'email-address',
      'aws-arn', 'cloud-account-id', 'private-network-ip', MARKER_RULE,
      'private-project-token', 'env-file', 'runtime-db', 'backup-file', 'log-file',
      'secret-file', 'screenshot-review',
    ]) {
      assert.ok((byRule[rule] ?? 0) >= 1, `expected finding for ${rule}`);
    }
    assert.equal(byRule['github-token'], 1, 'binary token must not be counted');
    assert.equal(report.summary.tree.binarySkipped >= 2, true);
    const githubRule = report.rules.find((rule) => rule.id === 'github-token');
    assert.ok(githubRule.tree.samples.every((sample) => sample.path !== 'fixtures/capture.png'));
    const screenshotRule = report.rules.find((rule) => rule.id === 'screenshot-review');
    assert.ok(screenshotRule.tree.samples.some((sample) => sample.path === 'fixtures/capture.png'));
    const envRule = report.rules.find((rule) => rule.id === 'env-file');
    assert.ok(envRule.tree.samples.some((sample) => sample.path === '.env'));
    assert.ok(envRule.tree.samples.every((sample) => sample.path !== '.env.example'));

    // Markdown output must be redacted too.
    const markdown = runScan(repo, ['--private-token', PRIVATE_TOKEN]);
    assert.equal(markdown.status, 1, markdown.stderr);
    assert.match(markdown.stdout, /## Public-visibility blockers/);
    assert.match(markdown.stdout, /screenshot-review/);
    assertRedacted(markdown, rawValues);

    // --report-only reports the same findings but always exits cleanly after a successful scan.
    const reportOnly = runScan(repo, ['--json', '--report-only', '--private-token', PRIVATE_TOKEN]);
    assert.equal(reportOnly.status, 0, reportOnly.stderr);
    report = parseReport(reportOnly);
    assert.equal(report.ok, false);
    assert.ok(report.summary.totalFindings > 0);
    assert.equal(report.configuration.reportOnly, true);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('explicit synthetic fixture allowlist suppresses only the named rule and glob', () => {
  const repo = initRepo({ 'README.md': 'Allowlist fixture repository.\n' });
  try {
    writeFiles(repo, { 'fixtures/synthetic.txt': `Contact: ${SYNTHETIC_EMAIL}\n` });
    commitAll(repo, 'fixture: add synthetic contact');

    let result = runScan(repo, ['--json']);
    assert.equal(result.status, 1, result.stderr);
    let report = parseReport(result);
    assert.equal(report.summary.tree.byRule['email-address'], 1);

    result = runScan(repo, ['--json', '--allow', 'email-address:fixtures/*.txt']);
    assert.equal(result.status, 0, result.stderr);
    report = parseReport(result);
    assert.equal(report.summary.tree.findings, 0);
    assert.equal(report.summary.tree.byRule['email-address'], undefined);
    assert.equal(report.summary.tree.allowlistedMatches, 1);
    assertRedacted(result, [SYNTHETIC_EMAIL]);

    result = runScan(repo, ['--allow', 'not-a-rule:fixtures/*.txt']);
    assert.equal(result.status, 2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('history scan finds removed values and commit-message/author findings without printing them', () => {
  const repo = initRepo({ 'README.md': 'History fixture baseline.\n' });
  try {
    writeFiles(repo, {
      'docs/old-note.md': [
        'Synthetic history fixture.',
        `Contact: ${SYNTHETIC_EMAIL}`,
        `Project: ${PRIVATE_TOKEN}`,
        `Private key header: ${PRIVATE_KEY}`,
      ].join('\n') + '\n',
    });
    commitAll(repo, `fixture: add temporary note ${SYNTHETIC_EMAIL}`);
    rmSync(join(repo, 'docs/old-note.md'));
    commitAll(repo, 'fixture: remove temporary note');

    // Current tree is clean after the removal.
    let result = runScan(repo, ['--json', '--private-token', PRIVATE_TOKEN]);
    assert.equal(result.status, 0, result.stderr);
    let report = parseReport(result);
    assert.equal(report.summary.tree.findings, 0);

    // Full history still sees the removed content, commit message, and author metadata.
    result = runScan(repo, ['--json', '--history=all', '--private-token', PRIVATE_TOKEN]);
    assert.equal(result.status, 1, result.stderr);
    report = parseReport(result);
    assert.equal(report.scope.history.mode, 'all');
    assert.equal(report.summary.history.commitsScanned, 3);
    for (const rule of ['email-address', 'private-key', 'private-project-token', 'commit-author-email']) {
      assert.ok((report.summary.history.byRule[rule] ?? 0) >= 1, `expected history finding for ${rule}`);
    }
    const keyRule = report.rules.find((rule) => rule.id === 'private-key');
    assert.ok(keyRule.history.samples.some((sample) => sample.path === 'docs/old-note.md'));
    const emailRule = report.rules.find((rule) => rule.id === 'email-address');
    assert.ok(emailRule.history.samples.some((sample) => sample.path === '[commit-message]'));
    assert.ok(emailRule.history.samples.some((sample) => sample.path === 'docs/old-note.md'));
    assertRedacted(result, [AUTHOR_EMAIL, SYNTHETIC_EMAIL, PRIVATE_TOKEN, PRIVATE_KEY]);

    // Recent history is bounded to the newest commit (the removal), which has no added secret text.
    result = runScan(repo, ['--json', '--history=1', '--private-token', PRIVATE_TOKEN]);
    assert.equal(result.status, 1, result.stderr);
    report = parseReport(result);
    assert.equal(report.summary.history.commitsScanned, 1);
    assert.equal(report.summary.history.byRule['private-key'], undefined);
    assert.equal(report.summary.history.byRule['private-project-token'], undefined);
    assert.ok((report.summary.history.byRule['commit-author-email'] ?? 0) >= 1);
    assertRedacted(result, [AUTHOR_EMAIL, SYNTHETIC_EMAIL, PRIVATE_TOKEN, PRIVATE_KEY]);

    const markdown = runScan(repo, ['--history=all', '--private-token', PRIVATE_TOKEN]);
    assert.equal(markdown.status, 1, markdown.stderr);
    assert.match(markdown.stdout, /history: `docs\/old-note\.md`/);
    assertRedacted(markdown, [AUTHOR_EMAIL, SYNTHETIC_EMAIL, PRIVATE_TOKEN, PRIVATE_KEY]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('usage errors exit 2 without echoing option values', () => {
  const result = runScan(process.cwd(), ['--not-a-real-option']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown option/);

  const missingValue = runScan(process.cwd(), ['--private-token']);
  assert.equal(missingValue.status, 2);
  assert.match(missingValue.stderr, /requires a value/);
});
