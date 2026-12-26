#!/usr/bin/env node
// V6.4 §8 D08 — explicit operator CLI around the macOS app-bundle updater
// prototype (scripts/app-bundle-updater.mjs).
//
// MANUAL ONLY: every command needs explicit paths and an explicit version /
// digest confirmation. Nothing here auto-updates, schedules, watches, polls,
// downloads, retries or reads the environment for a target.
//
// Hard limits (same as the prototype; do not overclaim):
//   - AD-HOC signing only (codesign --force --timestamp=none --sign -). No
//     Developer ID Application identity, hardened runtime, secure timestamp,
//     notarization or Gatekeeper claim.
//   - The candidate manifest is an integrity manifest (sha256), not a publisher
//     signature or trust anchor; outer bundle only (no nested Mach-O signing);
//     no crash journal.
//   - NOT wired to scripts/shall-updates.mjs, app.js, routes, UI or the update
//     center. The shipped engine keeps refusing bundle-shaped trees with
//     unsupported_app_bundle.
//   - status/plan are read-only. apply mutates only when BOTH the exact
//     --plan-digest from plan AND --confirm-version equal to the plan's target
//     short version are supplied. rollback mutates only when --backup and
//     --confirm-version equal to the backup's short version are supplied.
//
// Exit codes: 0 ok; 1 refusal/failure (JSON ok:false + code; see mutated
// flags); 2 usage error. Every command except --help prints JSON on stdout.

import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AD_HOC_LIMITATIONS,
  CODESIGN,
  PLUTIL,
  applyBundleUpdate,
  loadSourceBundle,
  planBundleUpdate,
  rollbackBundleUpdate,
} from './app-bundle-updater.mjs';

export const CLI_SCHEMA = 'shall.app-bundle-update-cli-result/v1';
export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_USAGE = 2;

const HELP_TEXT = `Vanthor app-bundle update — EXPLICIT manual CLI around the V6.4 D08 prototype (macOS only)

Usage:
  node scripts/shall-app-bundle-update.mjs status --app <path.app>
  node scripts/shall-app-bundle-update.mjs plan --app <path.app> --candidate <dir>
  node scripts/shall-app-bundle-update.mjs apply --app <path.app> --candidate <dir> \\
       --plan-digest <sha256> --confirm-version <targetShortVersion> [--discard-backup]
  node scripts/shall-app-bundle-update.mjs rollback --app <path.app> \\
       --backup <path.app.backup-...> --confirm-version <restoreShortVersion>
  node scripts/shall-app-bundle-update.mjs --help

Commands (JSON on stdout; --help is the only text output):
  status    Read-only. Reports the bundle's short version/build, bundle id, ad-hoc
            signature state and the sibling backups retained next to the app.
  plan      Read-only. Validates the signed source + candidate manifest/payload,
            prints planDigest, fromVersion, toVersion and writes nothing.
  apply     Requires BOTH the exact --plan-digest printed by plan AND
            --confirm-version equal to the plan's target short version. Stages the
            complete candidate, stamps Info.plist, keeps a full sibling backup
            (reported as backupDir) unless --discard-backup, swaps, then signs.
  rollback  Restores a retained sibling backup. --confirm-version must equal the
            short version of the backup you consent to restore (not the current
            one). A backup restored by rollback is consumed.

Flags:
  --app <path.app>             bundle to inspect or update (explicit path only)
  --candidate <dir>            candidate directory (bundle-manifest.json + app/)
  --plan-digest <sha256>       exact planDigest printed by plan
  --confirm-version <version>  explicit version consent (apply: target version;
                               rollback: backup version to restore)
  --backup <dir>               sibling backup directory printed by apply/status
  --discard-backup             delete the backup after a verified apply (no rollback)
  --confirm                    accepted for prototype CLI compatibility; never
                               replaces --confirm-version
  --json                       accepted for symmetry; output is always JSON
  --help                       this text

Exit codes: 0 ok · 1 refusal/failure (JSON ok:false + code; see mutated flags) ·
2 usage error. A refusal is printed as JSON with ok:false and a machine code.

AD-HOC SIGNING ONLY — NOT A PRODUCTION SIGNING OR DISTRIBUTION PATH.
apply re-signs with codesign --force --timestamp=none --sign - (ad-hoc identity
"-"): no Developer ID Application identity, no hardened runtime, no notarization,
no Gatekeeper claim, no publisher signature or trust anchor, outer bundle only
(nested Mach-O code is not re-signed), no crash journal. Exercised on temp copies
of the repo template .app only.

NOT wired to scripts/shall-updates.mjs, app.js, any route or the update center.
That engine's unsupported_app_bundle refusal for bundle-shaped trees is unchanged
and stays in force. This CLI never runs automatically: no watcher, timer, daemon,
network call, download, retry or environment trigger — only an explicit command
with explicit flags acts, and only on the --app path you pass.
`;

class UsageError extends Error {}

const VALUE_FLAGS = new Map([
  ['app', 'appDir'],
  ['candidate', 'candidateDir'],
  ['plan-digest', 'planDigest'],
  ['backup', 'backupDir'],
  ['confirm-version', 'confirmVersion'],
]);

const BOOLEAN_FLAGS = new Map([
  ['confirm', 'confirm'],
  ['discard-backup', 'keepBackup'],
  ['json', 'json'],
  ['help', 'help'],
]);

const COMMAND_FLAGS = {
  status: new Set(['appDir', 'json', 'help']),
  plan: new Set(['appDir', 'candidateDir', 'json', 'help']),
  apply: new Set(['appDir', 'candidateDir', 'planDigest', 'confirmVersion', 'confirm', 'keepBackup', 'json', 'help']),
  rollback: new Set(['appDir', 'backupDir', 'confirmVersion', 'confirm', 'json', 'help']),
};

const FLAG_BY_KEY = {
  appDir: '--app',
  candidateDir: '--candidate',
  planDigest: '--plan-digest',
  backupDir: '--backup',
  confirmVersion: '--confirm-version',
  confirm: '--confirm',
  keepBackup: '--discard-backup',
  json: '--json',
  help: '--help',
};

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== 'string' || !token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      if (eq >= 0) throw new UsageError(`--${name} takes no value`);
      const key = BOOLEAN_FLAGS.get(name);
      flags[key] = key === 'keepBackup' ? false : true;
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else {
        i += 1;
        if (i >= argv.length || (typeof argv[i] === 'string' && argv[i].startsWith('--'))) {
          throw new UsageError(`--${name} needs a value`);
        }
        value = argv[i];
      }
      flags[VALUE_FLAGS.get(name)] = value;
      continue;
    }
    throw new UsageError(`unknown option --${name}`);
  }
  if (positional.length > 1) throw new UsageError(`unexpected argument: ${positional[1]}`);
  return { command: positional[0], flags };
}

function present(command, result) {
  const out = { schema: CLI_SCHEMA, command: command ?? null, ...result };
  if (!Array.isArray(out.warnings)) out.warnings = AD_HOC_LIMITATIONS;
  out.adHocSigningOnly = true;
  out.autoRun = false;
  return out;
}

function usage(message) {
  return { exitCode: EXIT_USAGE, result: { ok: false, code: 'invalid_arguments', message } };
}

function runTool(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME ?? '' },
  });
  if (result.error) {
    return { status: null, stdout: '', stderr: String(result.error.message ?? result.error) };
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Read-only Info.plist summary (no write, no symlink following). */
function readPlistFields(dir) {
  const plistPath = join(dir, 'Contents', 'Info.plist');
  let st;
  try {
    st = lstatSync(plistPath);
  } catch {
    return { ok: false, message: 'missing Contents/Info.plist' };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, message: 'Contents/Info.plist must be a regular file' };
  }
  const read = runTool(PLUTIL, ['-convert', 'json', '-o', '-', plistPath]);
  if (read.status !== 0) return { ok: false, message: 'Contents/Info.plist is not a valid property list' };
  let info;
  try {
    info = JSON.parse(read.stdout);
  } catch {
    return { ok: false, message: 'Contents/Info.plist could not be read as JSON' };
  }
  return {
    ok: true,
    bundleId: String(info.CFBundleIdentifier ?? ''),
    shortVersion: String(info.CFBundleShortVersionString ?? ''),
    build: String(info.CFBundleVersion ?? ''),
  };
}

/** Read-only codesign state; never signs. */
function inspectSignature(dir) {
  const verify = runTool(CODESIGN, ['--verify', '--deep', '--strict', '--verbose=2', dir]);
  const details = runTool(CODESIGN, ['-dv', '--verbose=4', dir]);
  const text = `${details.stdout}\n${details.stderr}`;
  const match = /^Signature=(.+)$/m.exec(text);
  const kind = match ? match[1].trim() : null;
  return { kind, adHoc: kind === 'adhoc', verified: verify.status === 0 };
}

function listRetainedBackups(appDir) {
  const parent = dirname(appDir);
  const base = basename(appDir);
  let names;
  try {
    names = readdirSync(parent);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith(`${base}.backup-`))
    .sort()
    .reverse()
    .map((name) => {
      const path = join(parent, name);
      let st;
      try {
        st = lstatSync(path);
      } catch {
        return null;
      }
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
      const info = readPlistFields(path);
      if (!info.ok) return { path, name, readable: false, message: info.message };
      const signature = inspectSignature(path);
      return {
        path,
        name,
        readable: true,
        bundleId: info.bundleId,
        version: { shortVersion: info.shortVersion, build: info.build },
        signature,
      };
    })
    .filter(Boolean);
}

function runStatus(flags) {
  if (!flags.appDir) return usage('status needs --app <path.app>');
  const source = loadSourceBundle(flags.appDir);
  if (!source.ok) return { exitCode: EXIT_REFUSED, result: source };
  const backups = listRetainedBackups(source.appDir);
  return {
    exitCode: EXIT_OK,
    result: {
      ok: true,
      code: 'status_ready',
      appDir: source.appDir,
      bundleId: source.bundleId,
      version: { shortVersion: source.shortVersion, build: source.build },
      signature: {
        kind: source.signature,
        verified: true,
        adHoc: source.signature === 'adhoc',
      },
      updateable: source.signature === 'adhoc',
      backups,
    },
  };
}

function runPlan(flags) {
  if (!flags.appDir || !flags.candidateDir) {
    return usage('plan needs --app <path.app> and --candidate <dir>');
  }
  const result = planBundleUpdate({ appDir: flags.appDir, candidateDir: flags.candidateDir });
  return { exitCode: result.ok ? EXIT_OK : EXIT_REFUSED, result };
}

function runApply(flags) {
  if (!flags.appDir || !flags.candidateDir) {
    return usage('apply needs --app <path.app> and --candidate <dir>');
  }
  const missing = [];
  if (!flags.planDigest) missing.push('--plan-digest');
  if (!flags.confirmVersion) missing.push('--confirm-version');
  if (missing.length > 0) {
    return {
      exitCode: EXIT_REFUSED,
      result: {
        ok: false,
        code: 'consent_required',
        message: `explicit consent required: pass ${missing.join(' and ')} (run plan first; --plan-digest must be the exact planDigest and --confirm-version the target short version)`,
        missing,
        consent: null,
        mutated: false,
      },
    };
  }
  if (!/^[0-9a-f]{64}$/.test(flags.planDigest)) {
    return {
      exitCode: EXIT_REFUSED,
      result: {
        ok: false,
        code: 'consent_required',
        message: '--plan-digest must be the exact 64-character lowercase hex planDigest printed by plan',
        consent: null,
        mutated: false,
      },
    };
  }
  // Read-only re-plan just to bind --confirm-version to the target version.
  // applyBundleUpdate re-validates and checks the digest again before mutating.
  const planned = planBundleUpdate({ appDir: flags.appDir, candidateDir: flags.candidateDir });
  if (!planned.ok) return { exitCode: EXIT_REFUSED, result: { ...planned, mutated: false } };
  if (planned.toVersion.shortVersion !== flags.confirmVersion) {
    return {
      exitCode: EXIT_REFUSED,
      result: {
        ok: false,
        code: 'confirm_version_mismatch',
        message: `--confirm-version "${flags.confirmVersion}" does not match the plan's target version "${planned.toVersion.shortVersion}"; nothing was changed — rerun plan and confirm the exact version`,
        expectedVersion: planned.toVersion.shortVersion,
        providedVersion: flags.confirmVersion,
        toVersion: planned.toVersion,
        planDigest: planned.planDigest,
        consent: null,
        mutated: false,
      },
    };
  }
  const result = applyBundleUpdate({
    appDir: flags.appDir,
    candidateDir: flags.candidateDir,
    planDigest: flags.planDigest,
    confirm: true,
    keepBackup: flags.keepBackup !== false,
  });
  return { exitCode: result.ok ? EXIT_OK : EXIT_REFUSED, result };
}

/** Read-only lookup of the backup's version so --confirm-version can be checked before any mutation. */
function readBackupInfo(backupDirInput) {
  let dir;
  try {
    const st = lstatSync(resolve(backupDirInput));
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return {
        ok: false,
        failure: { ok: false, code: 'backup_path_invalid', message: 'backupDir must be a real directory (not a symlink)' },
      };
    }
    dir = realpathSync(resolve(backupDirInput));
  } catch {
    return {
      ok: false,
      failure: { ok: false, code: 'backup_path_invalid', message: `backup directory not found: ${backupDirInput}` },
    };
  }
  const info = readPlistFields(dir);
  if (!info.ok) {
    return {
      ok: false,
      failure: { ok: false, code: 'backup_bundle_invalid', message: `backup bundle is not readable: ${info.message}` },
    };
  }
  return { ok: true, dir, shortVersion: info.shortVersion, build: info.build, bundleId: info.bundleId };
}

function runRollback(flags) {
  if (!flags.appDir || !flags.backupDir) {
    return usage('rollback needs --app <path.app> and --backup <sibling-backup-dir>');
  }
  if (!flags.confirmVersion) {
    return {
      exitCode: EXIT_REFUSED,
      result: {
        ok: false,
        code: 'consent_required',
        message: 'explicit consent required: pass --confirm-version equal to the short version of the backup you consent to restore',
        missing: ['--confirm-version'],
        consent: null,
        mutated: false,
      },
    };
  }
  const backup = readBackupInfo(flags.backupDir);
  if (!backup.ok) return { exitCode: EXIT_REFUSED, result: { ...backup.failure, consent: null, mutated: false } };
  if (backup.shortVersion !== flags.confirmVersion) {
    return {
      exitCode: EXIT_REFUSED,
      result: {
        ok: false,
        code: 'confirm_version_mismatch',
        message: `--confirm-version "${flags.confirmVersion}" does not match the backup's short version "${backup.shortVersion}"; nothing was changed — pass the short version of the backup you consent to restore`,
        expectedVersion: backup.shortVersion,
        providedVersion: flags.confirmVersion,
        restoredVersion: { shortVersion: backup.shortVersion, build: backup.build },
        consent: null,
        mutated: false,
      },
    };
  }
  const result = rollbackBundleUpdate({
    appDir: flags.appDir,
    backupDir: flags.backupDir,
    confirm: true,
  });
  return { exitCode: result.ok ? EXIT_OK : EXIT_REFUSED, result };
}

const DEFAULT_IO = { stdout: (text) => process.stdout.write(text) };

/** CLI entry (exported for tests). Returns the exit code; writes JSON (or help text). */
export function runCli(argv, io = DEFAULT_IO) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.stdout(`${JSON.stringify(present(null, { ok: false, code: 'invalid_arguments', message: error.message }), null, 2)}\n`);
    return EXIT_USAGE;
  }
  const { command, flags } = parsed;
  if (flags.help || command === 'help') {
    io.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  if (!command) {
    io.stdout(HELP_TEXT);
    return EXIT_USAGE;
  }
  const allowed = COMMAND_FLAGS[command];
  if (!allowed) {
    io.stdout(`${JSON.stringify(present(command, { ok: false, code: 'invalid_command', message: `unknown command "${command}"; run --help` }), null, 2)}\n`);
    return EXIT_USAGE;
  }
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      io.stdout(`${JSON.stringify(present(command, { ok: false, code: 'invalid_arguments', message: `option ${FLAG_BY_KEY[key]} is not valid for ${command}` }), null, 2)}\n`);
      return EXIT_USAGE;
    }
  }
  let outcome;
  try {
    if (command === 'status') outcome = runStatus(flags);
    else if (command === 'plan') outcome = runPlan(flags);
    else if (command === 'apply') outcome = runApply(flags);
    else outcome = runRollback(flags);
  } catch (error) {
    outcome = {
      exitCode: EXIT_REFUSED,
      result: { ok: false, code: 'internal_error', message: error?.message ?? String(error) },
    };
  }
  io.stdout(`${JSON.stringify(present(command, outcome.result), null, 2)}\n`);
  return outcome.exitCode;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(resolve(process.argv[1]))).href === import.meta.url;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = runCli(process.argv.slice(2));
}
