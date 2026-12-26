#!/usr/bin/env node
// Local, dependency-free security scan wrapper.
//
// Reuses the existing repository scanners instead of duplicating their rules:
//   - scripts/secret-scan.mjs        blocking tracked-tree secret gate
//   - scripts/privacy-scan.mjs       advisory, redacted tree+history report
//   - package-lock.json / npm ls     offline dependency integrity checks
//   - npm audit                      opt-in only (network; never run by default)
//
// No network is used unless --audit is passed. No credentials are read. Output
// never contains matched secret values: the shared scanners only emit rule ids,
// sanitized paths and commit SHAs.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECURITY_SCHEMA = 'shall.local-security-scan.v1';

export const EXIT = Object.freeze({ OK: 0, FAILED: 1, USAGE: 2, NOT_VERIFIED: 3 });

const DEFAULT_HISTORY = '50';
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const MAX_TIMEOUT_MS = 30 * 60 * 1000;

export class UsageError extends Error {}

export function usage() {
  return [
    'Vanthor local security scan (dependency-free, offline by default)',
    '',
    'Usage:',
    '  node scripts/local/security-scan.mjs [options]',
    '',
    'Options:',
    '  --json                Emit machine-readable JSON (schema shall.local-security-scan.v1)',
    '  --history[=N|all]     Privacy history scan depth (default: 50 recent commits reachable from HEAD)',
    '  --no-history          Skip the history scan and record it as a non-blocking skip',
    '  --audit               Opt in to `npm audit` (network); not run by default',
    '  --no-deps             Skip the offline dependency checks',
    '  -h, --help            Show this help',
    '',
    'Blocking gate:',
    '  node scripts/secret-scan.mjs must pass for the current tracked tree.',
    '',
    'Advisory (reported with exit codes and counts, never counted as verified clean):',
    '  scripts/privacy-scan.mjs --json --no-gh --report-only [--history=N|all]',
    '  package-lock.json integrity counts and, when node_modules exists, `npm ls --all --json --offline`',
    '',
    'Exit codes: 0 blocking gate passed, 1 blocking failure, 2 usage error,',
    '           3 required gate could not run (not verified).',
    '',
    'The privacy scan reports pre-existing personal-path/identity/manual-review',
    'findings in this repository; those are advisory. No matched values or line',
    'contents are ever printed by this wrapper.',
    '',
  ].join('\n');
}

export function parseArgs(argv) {
  const opts = { json: false, help: false, history: DEFAULT_HISTORY, audit: false, deps: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--audit') opts.audit = true;
    else if (arg === '--no-deps') opts.deps = false;
    else if (arg === '--no-history') opts.history = 'off';
    else if (arg === '--history' || arg.startsWith('--history=')) {
      let value;
      if (arg.startsWith('--history=')) value = arg.slice('--history='.length);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) value = argv[++i];
      else value = DEFAULT_HISTORY;
      if (value === 'all') {
        opts.history = 'all';
      } else {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 100000) throw new UsageError('--history expects a positive integer or "all"');
        opts.history = String(n);
      }
    } else {
      throw new UsageError(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function displayArgv(argv) {
  return argv
    .map((arg, index) => {
      const shown = index === 0 && arg === process.execPath ? 'node' : arg;
      return /[\s"'`$\\]/.test(shown) ? JSON.stringify(shown) : shown;
    })
    .join(' ');
}

function tail(text, limit) {
  const value = String(text ?? '');
  return value.length <= limit ? value : value.slice(value.length - limit);
}

function run(cwd, argv, { timeoutMs = MAX_TIMEOUT_MS, env = process.env } = {}) {
  const started = Date.now();
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: timeoutMs,
    env,
  });
  return {
    exitCode: typeof result.status === 'number' ? result.status : (result.error ? 127 : 1),
    signal: result.signal ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    durationMs: Date.now() - started,
    error: result.error ? result.error.message : null,
  };
}

function readJson(filePath) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(filePath, 'utf8')) };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) };
  }
}

function emptyReport() {
  return {
    schema: SECURITY_SCHEMA,
    generator: 'scripts/local/security-scan.mjs',
    generatedAt: new Date().toISOString(),
    level: 'scan',
    root: null,
    sha: null,
    branch: null,
    durationMs: 0,
    exitCode: EXIT.OK,
    status: 'passed',
    verified: false,
    verifiedChecks: [],
    advisoryChecks: [],
    networkUsed: false,
    commands: [],
    checks: [],
    failures: [],
    missingPrerequisites: [],
    skips: [],
    counts: {},
    secretScan: null,
    privacy: null,
    dependencies: null,
    audit: null,
  };
}

/**
 * Run the local security scan against a git repository working tree.
 * The function is side-effect free (read-only) and never calls the network
 * unless opts.audit is true.
 */
export function runSecurityScan({ cwd = process.cwd(), opts = {} } = {}) {
  const settings = { json: false, help: false, history: DEFAULT_HISTORY, audit: false, deps: true, ...opts };
  const started = Date.now();
  const report = emptyReport();

  const git = (args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const top = git(['rev-parse', '--show-toplevel']);
  if (top.status !== 0) {
    report.failures.push({ stepId: 'git-repository', message: 'not a git repository (or git is unavailable)', exitCode: top.status ?? 1 });
    report.status = 'failed';
    report.exitCode = EXIT.FAILED;
    report.durationMs = Date.now() - started;
    return report;
  }
  const root = top.stdout.trim();
  report.root = root;
  report.sha = git(['rev-parse', 'HEAD']).stdout.trim() || null;
  report.branch = git(['branch', '--show-current']).stdout.trim() || null;

  const addCommand = (id, argv, result, extra = {}) => {
    const entry = {
      id,
      command: displayArgv(argv),
      argv,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      status: extra.status ?? (result.exitCode === 0 ? 'passed' : 'failed'),
      advisory: extra.advisory === true,
    };
    if (result.exitCode !== 0) {
      entry.stderrTail = tail(result.stderr, 2000);
      entry.stdoutTail = tail(result.stdout, 1200);
    }
    report.commands.push(entry);
    return entry;
  };

  // 1. Blocking tracked-tree secret gate (reuses scripts/secret-scan.mjs).
  const secretScript = 'scripts/secret-scan.mjs';
  if (!existsSync(path.join(root, secretScript))) {
    report.missingPrerequisites.push({ id: 'secret-scan-script', reason: `${secretScript} not present; secret gate cannot be verified`, blocking: true });
    report.skips.push({ id: 'secret-scan', reason: 'scripts/secret-scan.mjs not present', blocking: true });
  } else {
    const argv = [process.execPath, secretScript];
    const result = run(root, argv, { timeoutMs: 5 * 60 * 1000 });
    const passed = /secret scan passed: (\d+) tracked text files, 0 findings/.exec(result.stdout);
    const failed = /secret scan failed: (\d+) finding\(s\) across (\d+) tracked text files/.exec(`${result.stderr}\n${result.stdout}`);
    const scannedFiles = passed ? Number(passed[1]) : (failed ? Number(failed[2]) : null);
    const findings = passed ? 0 : (failed ? Number(failed[1]) : null);
    const status = result.exitCode === 0 ? 'passed' : 'failed';
    addCommand('secret-scan', argv, result, { status });
    report.secretScan = {
      id: 'secret-scan',
      status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      scannedFiles,
      findings,
    };
    report.checks.push({ id: 'secret-scan', status, exitCode: result.exitCode, durationMs: result.durationMs });
    report.counts.secretScan = { scannedFiles, findings };
    if (status === 'passed') report.verifiedChecks.push('secret-scan');
    else report.failures.push({ stepId: 'secret-scan', message: `tracked-tree secret scan failed (exit ${result.exitCode})`, exitCode: result.exitCode });
  }

  // 2. Advisory privacy scan (current tree and, by default, recent history).
  const historyOff = settings.history === 'off';
  const privacyScript = 'scripts/privacy-scan.mjs';
  if (!existsSync(path.join(root, privacyScript))) {
    report.missingPrerequisites.push({ id: 'privacy-scan', reason: `${privacyScript} not present; privacy scan not performed`, blocking: false });
    report.skips.push({ id: 'privacy-scan', reason: 'optional scanner not present', blocking: false });
    if (!historyOff) report.skips.push({ id: 'history-scan', reason: 'privacy-scan not present', blocking: false });
  } else {
    const argv = [process.execPath, privacyScript, '--json', '--no-gh', '--report-only'];
    if (!historyOff) argv.push(`--history=${settings.history}`);
    const result = run(root, argv, { timeoutMs: 20 * 60 * 1000 });
    let data = null;
    try {
      data = JSON.parse(result.stdout);
    } catch {
      data = null;
    }
    if (!data) {
      report.failures.push({ stepId: 'privacy-scan', message: `privacy scan did not return JSON (exit ${result.exitCode})`, exitCode: result.exitCode });
      addCommand('privacy-scan', argv, result, { status: 'failed', advisory: true });
      report.checks.push({ id: 'privacy-scan', status: 'failed', exitCode: result.exitCode, durationMs: result.durationMs, advisory: true });
    } else if (result.exitCode !== 0) {
      report.failures.push({ stepId: 'privacy-scan', message: `privacy scan exited ${result.exitCode}`, exitCode: result.exitCode });
      addCommand('privacy-scan', argv, result, { status: 'failed', advisory: true });
      report.checks.push({ id: 'privacy-scan', status: 'failed', exitCode: result.exitCode, durationMs: result.durationMs, advisory: true });
    } else {
      const summary = data.summary ?? {};
      const tree = summary.tree ?? null;
      const history = summary.history ?? null;
      const privacyReport = {
        exitCode: result.exitCode,
        advisory: true,
        networkUsed: false,
        tree: tree
          ? {
              findings: tree.findings ?? null,
              filesScanned: tree.filesScanned ?? null,
              filesWithFindings: tree.filesWithFindings ?? null,
              byCategory: tree.byCategory ?? null,
              byRule: tree.byRule ?? null,
              credentialFindings: tree.byCategory?.credential ?? 0,
            }
          : null,
        history: history && history.enabled
          ? {
              mode: history.mode ?? null,
              limit: history.limit ?? null,
              commitsScanned: history.commitsScanned ?? null,
              findings: history.findings ?? null,
              byCategory: history.byCategory ?? null,
              byRule: history.byRule ?? null,
              credentialFindings: history.byCategory?.credential ?? 0,
            }
          : null,
      };
      report.privacy = privacyReport;
      report.counts.privacyTree = privacyReport.tree;
      report.counts.privacyHistory = privacyReport.history;
      report.advisoryChecks.push('privacy-scan');
      addCommand('privacy-scan', argv, result, { status: privacyReport.tree?.findings > 0 ? 'reported' : 'passed', advisory: true });
      report.checks.push({
        id: 'privacy-scan',
        status: privacyReport.tree?.findings > 0 ? 'reported' : 'passed',
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        advisory: true,
      });
      if (historyOff) {
        report.skips.push({ id: 'history-scan', reason: 'disabled by --no-history', blocking: false });
      } else if (history && history.enabled) {
        report.advisoryChecks.push('history-scan');
        report.checks.push({
          id: 'history-scan',
          status: (history.findings ?? 0) > 0 ? 'reported' : 'passed',
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          advisory: true,
          commitsScanned: history.commitsScanned ?? null,
          findings: history.findings ?? null,
        });
      }
    }
  }

  // 3. Offline dependency checks (lockfile integrity, installed tree when present).
  if (settings.deps === false) {
    report.skips.push({ id: 'dependency-check', reason: 'disabled by --no-deps', blocking: false });
  } else {
    const lockPath = 'package-lock.json';
    if (!existsSync(path.join(root, lockPath))) {
      report.missingPrerequisites.push({ id: 'package-lock', reason: 'package-lock.json not present; dependency integrity not checked', blocking: false });
      report.skips.push({ id: 'dependency-integrity', reason: 'package-lock.json not present', blocking: false });
    } else {
      const parsed = readJson(path.join(root, lockPath));
      if (!parsed.ok) {
        report.failures.push({ stepId: 'dependency-integrity', message: `package-lock.json is not valid JSON: ${parsed.error}`, exitCode: 1 });
        report.checks.push({ id: 'dependency-integrity', status: 'failed', exitCode: 1, advisory: true });
      } else {
        const packages = parsed.value && typeof parsed.value.packages === 'object' && parsed.value.packages ? Object.entries(parsed.value.packages) : [];
        const withIntegrity = packages.filter(([, value]) => value && typeof value === 'object' && typeof value.integrity === 'string' && value.integrity.length > 0).length;
        const withResolved = packages.filter(([, value]) => value && typeof value === 'object' && typeof value.resolved === 'string' && value.resolved.length > 0).length;
        report.dependencies = {
          lock: {
            present: true,
            lockfileVersion: parsed.value?.lockfileVersion ?? null,
            packages: packages.length,
            withIntegrity,
            withResolved,
          },
          installedTree: null,
        };
        report.counts.dependencies = report.dependencies.lock;
        report.advisoryChecks.push('dependency-integrity');
        report.checks.push({ id: 'dependency-integrity', status: 'passed', exitCode: 0, advisory: true });
      }
    }
    if (existsSync(path.join(root, 'node_modules'))) {
      const argv = [NPM, 'ls', '--all', '--json', '--offline'];
      const result = run(root, argv, { timeoutMs: 5 * 60 * 1000 });
      let data = null;
      try {
        data = JSON.parse(result.stdout);
      } catch {
        data = null;
      }
      const problems = Array.isArray(data?.problems) ? data.problems.length : null;
      report.dependencies = {
        ...(report.dependencies ?? {}),
        installedTree: { checked: true, exitCode: result.exitCode, problems },
      };
      addCommand('npm-ls', argv, result, { status: 'reported', advisory: true });
      report.advisoryChecks.push('dependency-installed-tree');
      report.checks.push({ id: 'dependency-installed-tree', status: result.exitCode === 0 ? 'passed' : 'reported', exitCode: result.exitCode, durationMs: result.durationMs, advisory: true });
    } else {
      report.missingPrerequisites.push({
        id: 'installed-node-modules',
        reason: 'node_modules not installed; installed-tree check skipped (run npm ci --ignore-scripts --no-audit --no-fund)',
        blocking: false,
      });
      report.skips.push({ id: 'dependency-installed-tree', reason: 'node_modules absent', blocking: false });
    }
  }

  // 4. Network vulnerability audit is opt-in only.
  if (settings.audit) {
    report.networkUsed = true;
    const argv = [NPM, 'audit', '--json', '--audit-level=high'];
    const result = run(root, argv, { timeoutMs: 3 * 60 * 1000 });
    let data = null;
    try {
      data = JSON.parse(result.stdout);
    } catch {
      data = null;
    }
    if (!data || data.error) {
      report.missingPrerequisites.push({ id: 'npm-audit', reason: 'npm audit returned no usable JSON (registry/network unavailable); vulnerability audit not performed', blocking: false });
      report.skips.push({ id: 'npm-audit', reason: 'audit unavailable (network or registry error)', blocking: false });
    } else {
      const vulnerabilities = data.metadata?.vulnerabilities ?? null;
      report.audit = { exitCode: result.exitCode, vulnerabilities };
      addCommand('npm-audit', argv, result, { status: result.exitCode === 0 ? 'passed' : 'reported', advisory: true });
      report.advisoryChecks.push('npm-audit');
      report.checks.push({ id: 'npm-audit', status: result.exitCode === 0 ? 'passed' : 'reported', exitCode: result.exitCode, durationMs: result.durationMs, advisory: true });
      const high = Number(vulnerabilities?.high ?? 0);
      const critical = Number(vulnerabilities?.critical ?? 0);
      if (high + critical > 0) {
        report.failures.push({ stepId: 'npm-audit', message: `npm audit reported high=${high} critical=${critical}`, exitCode: result.exitCode });
      }
    }
  } else {
    report.missingPrerequisites.push({ id: 'npm-audit', reason: 'network vulnerability audit not run by default; pass --audit to opt in', blocking: false });
    report.skips.push({ id: 'npm-audit', reason: 'not requested (network off by default)', blocking: false });
  }

  report.durationMs = Date.now() - started;
  if (report.failures.length > 0) {
    report.status = 'failed';
    report.exitCode = EXIT.FAILED;
  } else if (report.missingPrerequisites.some((item) => item.blocking) || report.skips.some((item) => item.blocking)) {
    report.status = 'not-verified';
    report.exitCode = EXIT.NOT_VERIFIED;
  } else {
    report.status = 'passed';
    report.exitCode = EXIT.OK;
  }
  report.verified = report.status === 'passed';
  report.verificationNote = 'verified=true covers only the blocking gates listed in verifiedChecks. Advisory scans are reported separately and are never counted as verified clean.';
  return report;
}

export function renderHuman(report) {
  const lines = [];
  lines.push(`security scan ${report.status.toUpperCase()} in ${report.durationMs}ms (exit ${report.exitCode}; network used: ${report.networkUsed ? 'yes' : 'no'})`);
  if (report.sha) lines.push(`  sha ${report.sha}  branch ${report.branch ?? '(detached)'}`);
  if (report.secretScan) {
    lines.push(`  secret-scan: ${report.secretScan.status.toUpperCase()} (exit ${report.secretScan.exitCode}) — ${report.secretScan.scannedFiles ?? '?'} tracked text files, ${report.secretScan.findings ?? '?'} findings`);
  }
  if (report.privacy?.tree) {
    lines.push(`  privacy-scan (advisory, exit ${report.privacy.exitCode}): tree ${report.privacy.tree.findings ?? '?'} findings across ${report.privacy.tree.filesWithFindings ?? '?'} files; credential findings ${report.privacy.tree.credentialFindings}`);
  }
  if (report.privacy?.history) {
    lines.push(`  history-scan (advisory): ${report.privacy.history.commitsScanned ?? '?'} commits (${report.privacy.history.mode ?? '?'} ${report.privacy.history.limit ?? ''}); ${report.privacy.history.findings ?? '?'} findings; credential findings ${report.privacy.history.credentialFindings}`);
  }
  if (report.dependencies?.lock) {
    const lock = report.dependencies.lock;
    lines.push(`  dependency integrity (advisory): lockfile v${lock.lockfileVersion ?? '?'}, ${lock.packages} entries, ${lock.withIntegrity} with integrity, ${lock.withResolved} with resolved URLs`);
  }
  if (report.dependencies?.installedTree?.checked) {
    lines.push(`  installed tree (advisory): npm ls exit ${report.dependencies.installedTree.exitCode}, problems ${report.dependencies.installedTree.problems ?? '?'}`);
  }
  if (report.audit) lines.push(`  npm audit (advisory): exit ${report.audit.exitCode}; ${JSON.stringify(report.audit.vulnerabilities)}`);
  if (report.failures.length) {
    lines.push('Failures:');
    for (const failure of report.failures) lines.push(`  - ${failure.stepId}: ${failure.message}`);
  }
  if (report.missingPrerequisites.length) {
    lines.push('Missing prerequisites:');
    for (const item of report.missingPrerequisites) lines.push(`  - ${item.id}${item.blocking ? ' [blocking]' : ' [advisory]'}: ${item.reason}`);
  }
  if (report.skips.length) {
    lines.push('Skips (not verified):');
    for (const item of report.skips) lines.push(`  - ${item.id}${item.blocking ? ' [blocking]' : ''}: ${item.reason}`);
  }
  lines.push(`  verified checks: ${report.verifiedChecks.length ? report.verifiedChecks.join(', ') : '(none)'}`);
  lines.push(`  advisory checks: ${report.advisoryChecks.length ? report.advisoryChecks.join(', ') : '(none)'}`);
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`security-scan: ${error.message}. Run with --help for usage.\n`);
      return EXIT.USAGE;
    }
    throw error;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return EXIT.OK;
  }
  const report = runSecurityScan({ cwd: process.cwd(), opts });
  process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderHuman(report));
  return report.exitCode;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`security-scan: unexpected error: ${error && error.message ? error.message : String(error)}\n`);
    process.exitCode = EXIT.FAILED;
  }
}
