#!/usr/bin/env node
// V6.4 macOS staging package helpers.
//
// These helpers are called by scripts/package-macos-dmg.sh. They exist so the
// channel plan, staged-app assembly, manifest and verification logic can be
// unit-tested without running hdiutil, and so quoting / plist / hashing does
// not live in shell string manipulation.
//
// Scope: STAGING ONLY. Everything is written under an explicit output
// directory (a fresh temp directory by default, chosen by the bash driver).
// Never writes to /Applications, never touches the owner's runtime profile,
// never notarizes and never claims a Developer ID signature.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { buildHelpPayloadInto, verifyHelpPayloadDirectory } from './build-help-bundle.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MIN_NODE = Object.freeze([22, 5, 0]);

const STAGING_PORT_BASE = 3995;
const HOST_PROFILE_KEYS = Object.freeze(['SHALL_ROOT', 'SHALL_NODE_BIN', 'SHALL_PORT', 'SHALL_STATE_DIR']);

/**
 * Channel separation is data, not branches spread across the script.
 * - bundle id (Stable keeps the personal id used by the native host)
 * - app name / window title / menu title / host log directory
 * - per-user profile directory (`~/Library/Application Support/<profileName>`)
 * - preferred loopback port (Stable 3995, Development 3996)
 * - volume and DMG names
 */
export const CHANNELS = Object.freeze({
  stable: Object.freeze({
    channel: 'stable',
    appName: 'Vanthor',
    bundleId: 'com.shall.controlcenter.personal',
    profileName: 'shall-control-center',
    defaultPort: STAGING_PORT_BASE,
    // Canonical product bundle path; the legacy installed bundle filename is a
    // migration alias handled by installers/deploy (never emitted for new builds).
    appFileName: 'Vanthor.app',
    legacyAppFileName: 'Shall Control Center.app',
    // Stable on-disk native-host log directory — preserved so existing logs stay readable.
    hostLogDirName: 'Shall Control Center',
    volumeName: 'Vanthor',
    dmgBaseName: 'Vanthor',
    developmentBrand: false,
  }),
  development: Object.freeze({
    channel: 'development',
    appName: 'Vanthor Dev',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    defaultPort: STAGING_PORT_BASE + 1,
    appFileName: 'Vanthor Dev.app',
    legacyAppFileName: 'Shall Control Center Dev.app',
    hostLogDirName: 'Shall Control Center Dev',
    volumeName: 'Vanthor Dev',
    dmgBaseName: 'Vanthor-Dev',
    developmentBrand: true,
  }),
});

const USAGE = [
  'usage: node scripts/v64-package-helpers.mjs <command> [options]',
  '',
  'commands:',
  '  plan             --channel <stable|development> [--version <v>] [--build <n>] [--port <n>] [--field <name>]',
  '  prepare-host     --channel <stable|development> --work <dir>',
  '  assemble-app     --channel <...> --built-app <path> --app <path> --node <path>',
  '                   [--version <v>] [--build <n>] [--port <n>] [--npm <path>]',
  '  finalize         --output-dir <dir> --app <path> [--dmg <path>] --channel <...>',
  '                   [--version <v>] [--build <n>] [--port <n>] [--dmg-mount-verified]',
  '  verify           --manifest <path>',
  '',
  'The bash driver scripts/package-macos-dmg.sh is the supported entry point.',
].join('\n');

class HelperError extends Error {}

function fail(message) {
  throw new HelperError(message);
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead;
    do {
      bytesRead = readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead > 0) hash.update(chunk.subarray(0, bytesRead));
    } while (bytesRead > 0);
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: options.timeout ?? 15 * 60 * 1000,
    cwd: options.cwd,
    env: options.env ?? process.env,
  });
  if (result.error) return { status: null, signal: null, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error.message };
  return { status: result.status, signal: result.signal, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function mustRun(command, args, options = {}) {
  const result = run(command, args, options);
  if (result.status !== 0) {
    fail(`${command} ${args.join(' ')} failed (status ${result.status}${result.signal ? `, signal ${result.signal}` : ''}): ${(result.stderr || result.stdout || result.error || '').trim().slice(-2000)}`);
  }
  return result.stdout;
}

function parseOptions(args, { booleans = [] } = {}) {
  const options = { _: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      options._.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const key = (equals === -1 ? arg : arg.slice(0, equals)).slice(2);
    if (booleans.includes(key)) {
      options[key] = true;
      continue;
    }
    if (equals !== -1) {
      options[key] = arg.slice(equals + 1);
      continue;
    }
    const next = args[index + 1];
    if (next === undefined) fail(`--${key} requires a value`);
    options[key] = next;
    index += 1;
  }
  return options;
}

function required(options, key) {
  const value = options[key];
  if (typeof value !== 'string' || value === '') fail(`--${key} is required`);
  return value;
}

function optional(options, key, fallback) {
  return options[key] === undefined ? fallback : options[key];
}

function checkVersionString(version, label = '--version') {
  if (typeof version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$/.test(version)) {
    fail(`${label} must look like a dotted version (got "${String(version)}")`);
  }
  return version;
}

// Package metadata used to default to the historical 3.1.0 staging version,
// while the runtime payload it wraps reported 0.1.0 (package.json,
// scripts/shall.mjs VERSION and /api/v1/health). That made every default build
// internally inconsistent (release provenance: version_disagreement +
// installed_running_mismatch). The runtime source is now the only default
// version, and every runtime source must agree before anything is packaged.
const RUNTIME_VERSION_FILES = Object.freeze({
  packageJson: 'package.json',
  cli: 'scripts/shall.mjs',
  runtimeApp: 'apps/local-runtime/src/app.js',
});

function readRuntimeVersionFile(root, relativePath) {
  try {
    return readFileSync(join(root, relativePath), 'utf8');
  } catch (error) {
    fail(`runtime source version could not be read from ${relativePath}: ${error?.code || error?.message || 'read failed'}`);
  }
}

function parseRuntimeHealthVersion(appSource) {
  const start = appSource.indexOf('const runtimeHealthIdentity');
  if (start === -1) return null;
  const end = appSource.indexOf('});', start);
  if (end === -1) return null;
  const match = /\bversion:\s*['"]([^'"]+)['"]/.exec(appSource.slice(start, end));
  return match ? match[1].trim() : null;
}

/**
 * The version a packaged build must report, derived from the runtime source
 * that is actually copied into the package. All three places the runtime and
 * its release provenance read must agree; a disagreement fails the build
 * instead of silently writing 3.1.0 metadata around a 0.1.0 runtime.
 */
export function runtimeSourceVersion(repoRoot = REPO_ROOT) {
  const root = resolve(repoRoot);
  let packageVersion = null;
  try {
    packageVersion = JSON.parse(readRuntimeVersionFile(root, RUNTIME_VERSION_FILES.packageJson)).version;
  } catch (error) {
    if (error instanceof HelperError) throw error;
    fail(`runtime source version: package.json is not valid JSON: ${error?.message || error}`);
  }
  const cliSource = readRuntimeVersionFile(root, RUNTIME_VERSION_FILES.cli);
  const cliMatch = /^export\s+const\s+VERSION\s*=\s*['"]([^'"]+)['"]/m.exec(cliSource);
  const healthVersion = parseRuntimeHealthVersion(readRuntimeVersionFile(root, RUNTIME_VERSION_FILES.runtimeApp));
  const versions = {
    packageJson: typeof packageVersion === 'string' ? packageVersion.trim() : null,
    cli: cliMatch ? cliMatch[1].trim() : null,
    runtimeHealth: healthVersion || null,
  };
  const missing = Object.entries(versions).filter(([, value]) => !value).map(([key]) => key);
  if (missing.length > 0) {
    fail(`runtime source version is missing from: ${missing.join(', ')} (expected package.json version, scripts/shall.mjs VERSION and apps/local-runtime/src/app.js runtimeHealthIdentity)`);
  }
  const distinct = [...new Set(Object.values(versions))];
  if (distinct.length !== 1) {
    fail(`runtime source versions disagree: package.json=${versions.packageJson}, scripts/shall.mjs VERSION=${versions.cli}, runtime health=${versions.runtimeHealth}; align the runtime version sources before packaging (refusing mismatched package metadata)`);
  }
  checkVersionString(distinct[0], 'runtime source version');
  return distinct[0];
}

export function assertRuntimeVersionMatches(version, { repoRoot = REPO_ROOT } = {}) {
  checkVersionString(version);
  const runtimeVersion = runtimeSourceVersion(repoRoot);
  if (version !== runtimeVersion) {
    fail(`--version ${version} does not match the runtime source version ${runtimeVersion} (package.json, scripts/shall.mjs VERSION and runtime health); refusing to write mismatched package metadata`);
  }
  return version;
}

function checkBuildString(build) {
  if (!/^[0-9]+$/.test(build)) fail(`--build must be a non-negative integer (got "${build}")`);
  return build;
}

function checkPort(port) {
  if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    fail(`--port must be an integer from 1 to 65535 (got "${port}")`);
  }
  return Number(port);
}

export function channelPlan(channel, { version, build = '301', port } = {}) {
  const definition = CHANNELS[channel];
  if (!definition) fail(`unknown channel "${channel}" (expected stable or development)`);
  const resolvedPort = port === undefined || port === null || port === '' ? definition.defaultPort : checkPort(String(port));
  const resolvedVersion = version === undefined ? runtimeSourceVersion() : assertRuntimeVersionMatches(version);
  checkBuildString(build);
  return {
    ...definition,
    version: resolvedVersion,
    build: String(build),
    port: resolvedPort,
    appFileName: definition.appFileName,
    legacyAppFileName: definition.legacyAppFileName,
    windowTitle: definition.appName,
    healthAppName: definition.appName,
    dmgFileName: `${definition.dmgBaseName}-${resolvedVersion}.dmg`,
    hostConfigKeys: HOST_PROFILE_KEYS,
  };
}

function channelPlanFromOptions(options) {
  const config = { build: optional(options, 'build', '301'), port: options.port };
  if (options.version !== undefined) config.version = options.version;
  return channelPlan(required(options, 'channel'), config);
}

// ---------------------------------------------------------------------------
// Host build (reuses scripts/build-macos-native-host.sh against a temp root)
// ---------------------------------------------------------------------------

export function hostSourceTransform(source, plan) {
  if (!plan.developmentBrand) {
    return { text: source, replaced: 0, transform: 'identity' };
  }
  // The host reads canonical VANTHOR health names from an allowlist that
  // already contains "Vanthor Dev". Only the visible product strings and the
  // channel-specific log directory are transformed; the allowlist line stays
  // byte-identical so Stable/Dev runtime health names remain accepted.
  const healthAllowlistLine = '"Vanthor", "Vanthor Dev", "Vanthor Beta",';
  let replaced = 0;
  const lines = source.split('\n').map((line) => {
    if (line.trim() === healthAllowlistLine) return line;
    let next = line.split('Vanthor').join(plan.appName);
    if (next !== line) replaced += 1;
    if (next.includes('Library/Logs/Shall Control Center')) {
      next = next.replace('Library/Logs/Shall Control Center', `Library/Logs/${plan.hostLogDirName}`);
      replaced += 1;
    }
    return next;
  });
  if (replaced < 10) {
    fail(`expected at least 10 Development host identity literals, found ${replaced}; refusing an under-patched Development host`);
  }
  const text = lines.join('\n');
  for (const expected of [
    `window.title = "${plan.appName}"`,
    `NSMenu(title: "${plan.appName}")`,
    `withTitle: "About ${plan.appName}"`,
    `appendingPathComponent("Library/Logs/${plan.hostLogDirName}", isDirectory: true)`,
    healthAllowlistLine,
    'Self.acceptedHealthAppNames.contains(appName)',
  ]) {
    if (!text.includes(expected)) fail(`Development host patch did not produce the expected line: ${expected}`);
  }
  return { text, replaced, transform: 'development-app-name' };
}

function prepareHost(options) {
  if (process.platform !== 'darwin') fail('the native macOS host can only be built on macOS');
  const plan = channelPlanFromOptions(options);
  const work = resolve(required(options, 'work'));
  if (!isAbsolute(work)) fail('--work must be absolute');
  const builder = join(work, 'builder');
  rmSync(builder, { recursive: true, force: true });
  mkdirSync(join(builder, 'scripts'), { recursive: true });
  mkdirSync(join(builder, 'packaging/macos/native'), { recursive: true });
  mkdirSync(join(builder, 'packaging/macos/Vanthor.app/Contents/Resources'), { recursive: true });
  mkdirSync(join(builder, 'brand/vanthor/app-icons/macos'), { recursive: true });

  const buildScriptSource = join(REPO_ROOT, 'scripts/build-macos-native-host.sh');
  const swiftSource = join(REPO_ROOT, 'packaging/macos/native/ShallHost.swift');
  const templateIcon = join(REPO_ROOT, 'packaging/macos/Vanthor.app/Contents/Resources/Shall.icns');
  const canonicalBrandIcon = join(REPO_ROOT, 'brand/vanthor/app-icons/macos/Vanthor.icns');
  // Transitional fallback only while the approved w702 master is not present.
  const brandIcon = existsSync(canonicalBrandIcon)
    ? canonicalBrandIcon
    : join(REPO_ROOT, 'brand/shall-53B/derivatives/macos/Shall.icns');
  for (const requiredFile of [buildScriptSource, swiftSource, templateIcon, brandIcon]) {
    if (!existsSync(requiredFile)) fail(`required native host input missing: ${relative(REPO_ROOT, requiredFile)}`);
  }
  const sourceBytes = readFileSync(swiftSource, 'utf8');
  const transform = hostSourceTransform(sourceBytes, plan);
  const builderScript = join(builder, 'scripts/build-macos-native-host.sh');
  copyFileSync(buildScriptSource, builderScript);
  chmodSync(builderScript, 0o755);
  writeFileSync(join(builder, 'packaging/macos/native/ShallHost.swift'), transform.text, { mode: 0o644 });
  copyFileSync(templateIcon, join(builder, 'packaging/macos/Vanthor.app/Contents/Resources/Shall.icns'));
  copyFileSync(brandIcon, join(builder, 'brand/vanthor/app-icons/macos/Vanthor.icns'));

  const outputDir = join(work, 'host-build');
  const built = run('/bin/bash', [builderScript, '--output', outputDir]);
  if (built.stdout) process.stderr.write(built.stdout);
  if (built.stderr) process.stderr.write(built.stderr);
  if (built.status !== 0) fail(`native host build failed (status ${built.status})`);

  const builtApp = join(outputDir, 'Vanthor.app');
  if (!existsSync(join(builtApp, 'Contents/MacOS/ShallHost'))) fail(`native host build did not produce ${builtApp}`);
  mustRun('/usr/bin/plutil', ['-lint', join(builtApp, 'Contents/Info.plist')]);
  mustRun('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', builtApp]);
  const builtIdentifier = mustRun('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(builtApp, 'Contents/Info.plist')]).trim();
  if (builtIdentifier !== CHANNELS.stable.bundleId) {
    fail(`the verified host build reported unexpected bundle id ${builtIdentifier}`);
  }
  const summary = {
    builtApp,
    transform: transform.transform,
    replacedLiterals: transform.replaced,
    hostSourceSha256: sha256Buffer(Buffer.from(sourceBytes, 'utf8')),
    stagedHostSourceSha256: sha256Text(transform.text),
    buildScriptSha256: sha256File(buildScriptSource),
    hostExecutableSha256: sha256File(join(builtApp, 'Contents/MacOS/ShallHost')),
  };
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

// ---------------------------------------------------------------------------
// Runtime payload copy
// ---------------------------------------------------------------------------

const EXCLUDED_DIRECTORY_NAMES = new Set(['test', 'tests', 'node_modules', '.git', '.cache', '.DS_Store']);
const EXCLUDED_FILE_PATTERNS = [
  /^\.DS_Store$/, /^\.env(\..*)?$/, /\.log$/, /\.sqlite(\..*)?$/, /\.db(-wal|-shm)?$/,
  /\.pem$/, /\.key$/, /\.p12$/, /^id_(rsa|ed25519|ecdsa)(\.pub)?$/, /^\.package-lock\.json$/,
];

function shouldSkipFileName(name, isDirectory) {
  if (isDirectory) return EXCLUDED_DIRECTORY_NAMES.has(name);
  return EXCLUDED_FILE_PATTERNS.some((pattern) => pattern.test(name));
}

function copyFiltered(source, destination) {
  const stats = lstatSync(source);
  if (stats.isSymbolicLink()) {
    const target = readlinkSync(source);
    writeFileSync(destination, target);
    // Recreate symlinks only when they stay inside the payload; the repo's
    // own source tree has none, node_modules symlinks are created by npm ci.
    return;
  }
  if (stats.isDirectory()) {
    if (shouldSkipFileName(basename(source), true)) return;
    mkdirSync(destination, { recursive: true, mode: 0o755 });
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (shouldSkipFileName(entry.name, entry.isDirectory())) continue;
      copyFiltered(join(source, entry.name), join(destination, entry.name));
    }
    return;
  }
  if (stats.isFile()) {
    if (shouldSkipFileName(basename(source), false)) return;
    mkdirSync(dirname(destination), { recursive: true, mode: 0o755 });
    copyFileSync(source, destination);
    chmodSync(destination, (stats.mode & 0o777) | 0o400);
    return;
  }
  fail(`unsupported file type in runtime payload: ${source}`);
}

export function copyRuntimePayload(repoRoot, runtimeRoot) {
  mkdirSync(runtimeRoot, { recursive: true, mode: 0o755 });
  for (const file of ['package.json', 'package-lock.json', 'LICENSE', 'NOTICE']) {
    const source = join(repoRoot, file);
    if (existsSync(source)) copyFileSync(source, join(runtimeRoot, file));
  }
  for (const dir of ['apps', 'packages', 'brand', 'game', 'assets', 'scripts']) {
    const source = join(repoRoot, dir);
    if (!existsSync(source)) fail(`runtime payload directory missing: ${dir}`);
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (shouldSkipFileName(entry.name, entry.isDirectory())) continue;
      copyFiltered(join(source, entry.name), join(runtimeRoot, dir, entry.name));
    }
  }
}

// ---------------------------------------------------------------------------
// Help human-review store template
// ---------------------------------------------------------------------------

// The packaged runtime boots with its read-only docs/help template. The first
// run copies it, byte-for-byte, to the per-user runtime data dir
// (<dataDir>/help-review/help-review-state.v1.json) and all decisions are
// written there; the signed app bundle is never a review store. This template
// is not part of the validated Help content payload metadata, so the payload
// listing excludes docs/help/review/ and this module verifies it separately.
export const HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH = 'docs/help/review/help-review-state.v1.json';
const HELP_REVIEW_STATE_SCHEMA = 'shall.help.review-state.v1';

function inspectHelpReviewTemplate(templatePath) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(templatePath, 'utf8'));
  } catch (error) {
    fail(`help review store template is not readable JSON: ${templatePath} (${error?.message || error})`);
  }
  if (!parsed || parsed.schema !== HELP_REVIEW_STATE_SCHEMA || !parsed.articles || typeof parsed.articles !== 'object') {
    fail(`help review store template is not a ${HELP_REVIEW_STATE_SCHEMA} document: ${templatePath}`);
  }
  if (!parsed.helpSource || typeof parsed.helpSource.sha256 !== 'string' || typeof parsed.helpSource.semanticHash !== 'string') {
    fail(`help review store template is missing its helpSource digests: ${templatePath}`);
  }
  const articles = Object.values(parsed.articles);
  const critical = articles.filter((entry) => entry && entry.criticalSafety === true);
  return {
    schema: parsed.schema,
    helpSourceSha256: parsed.helpSource.sha256,
    helpSourceSemanticHash: parsed.helpSource.semanticHash,
    decidedArticles: articles.filter((entry) => entry && entry.decision).length,
    criticalCount: critical.length,
    criticalPending: critical.filter((entry) => entry && !entry.decision).length,
    events: Array.isArray(parsed.events) ? parsed.events.length : 0,
  };
}

function assertHelpReviewTemplateMatchesSource(info, helpMetadata) {
  const sourceSha256 = helpMetadata?.source?.sha256 ?? null;
  const sourceSemanticHash = helpMetadata?.source?.sourceHash ?? null;
  if (info.helpSourceSha256 !== sourceSha256 || info.helpSourceSemanticHash !== sourceSemanticHash) {
    fail('help review store template helpSource digests do not match the packaged Help source; regenerate docs/help/review/help-review-state.v1.json before packaging');
  }
}

/** Copy the repo's initial review store template into the staged runtime. */
export function installHelpReviewTemplate(runtimeRoot, helpMetadata) {
  const sourcePath = join(REPO_ROOT, ...HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH.split('/'));
  if (!existsSync(sourcePath)) fail(`help review store template is missing: ${sourcePath}`);
  const info = inspectHelpReviewTemplate(sourcePath);
  assertHelpReviewTemplateMatchesSource(info, helpMetadata);
  const destination = join(runtimeRoot, ...HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH.split('/'));
  mkdirSync(dirname(destination), { recursive: true, mode: 0o755 });
  copyFileSync(sourcePath, destination);
  chmodSync(destination, 0o644);
  return verifyHelpReviewTemplate(runtimeRoot, helpMetadata);
}

/** Re-read/validate the staged review template (read-only; used by finalize/verify). */
export function verifyHelpReviewTemplate(runtimeRoot, helpMetadata) {
  const templatePath = join(runtimeRoot, ...HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH.split('/'));
  if (!existsSync(templatePath)) fail(`packaged help review store template is missing: ${templatePath}`);
  const info = inspectHelpReviewTemplate(templatePath);
  assertHelpReviewTemplateMatchesSource(info, helpMetadata);
  return {
    path: `Contents/Resources/runtime/${HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH}`,
    relativePath: HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH,
    bytes: statSync(templatePath).size,
    sha256: sha256File(templatePath),
    schema: info.schema,
    helpSourceSha256: info.helpSourceSha256,
    helpSourceSemanticHash: info.helpSourceSemanticHash,
    decidedArticles: info.decidedArticles,
    criticalCount: info.criticalCount,
    criticalPending: info.criticalPending,
    events: info.events,
  };
}

// ---------------------------------------------------------------------------
// Info.plist + launcher + package-info
// ---------------------------------------------------------------------------

function readPlistJson(plistPath) {
  const output = mustRun('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath]);
  return JSON.parse(output);
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function plistValue(value, indent) {
  const pad = `${indent}\t`;
  if (typeof value === 'string') return `${indent}<string>${escapeXml(value)}</string>`;
  if (typeof value === 'boolean') return value ? `${indent}<true/>` : `${indent}<false/>`;
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return `${indent}<integer>${value}</integer>`;
    return `${indent}<real>${value}</real>`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}<array/>`;
    return [`${indent}<array>`, ...value.map((item) => plistValue(item, pad)), `${indent}</array>`].join('\n');
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    if (keys.length === 0) return `${indent}<dict/>`;
    const lines = [`${indent}<dict>`];
    for (const key of keys) {
      lines.push(`${pad}<key>${escapeXml(key)}</key>`);
      lines.push(plistValue(value[key], pad));
    }
    lines.push(`${indent}</dict>`);
    return lines.join('\n');
  }
  fail(`cannot serialise plist value for key: ${String(value)}`);
}

export function serialisePlist(dict) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistValue(dict, ''),
    '</plist>',
    '',
  ].join('\n');
}

export function channelInfoPlist({ builtPlist, plan, nodeVersion }) {
  const next = { ...builtPlist };
  next.CFBundleDisplayName = plan.appName;
  next.CFBundleName = plan.appName;
  next.CFBundleExecutable = 'Shall';
  next.CFBundleIdentifier = plan.bundleId;
  next.CFBundleShortVersionString = plan.version;
  next.CFBundleVersion = plan.build;
  next.ShallChannel = plan.channel;
  next.ShallProfileName = plan.profileName;
  next.ShallDefaultPort = plan.port;
  next.ShallBundledNodeVersion = nodeVersion;
  return next;
}

export function buildLauncher(plan) {
  const replaceConstants = (text) => text
    .replaceAll('__CHANNEL__', plan.channel)
    .replaceAll('__APP_NAME__', plan.appName)
    .replaceAll('__PROFILE_NAME__', plan.profileName)
    .replaceAll('__DEFAULT_PORT__', String(plan.port));
  // Bash template: every `${...}` below is escaped for the JS template literal.
  return replaceConstants(`#!/bin/bash
# Vanthor channel launcher (generated by scripts/package-macos-dmg.sh).
# The app bundle is relocatable: this launcher resolves bundle-relative runtime
# paths at launch, writes the per-user native-host profile into Application
# Support, and execs the ad-hoc-signed native host with it. It never starts a
# shell command from configuration data and never reads ambient SHALL_* values.
set -euo pipefail

CHANNEL='__CHANNEL__'
APP_NAME='__APP_NAME__'
PROFILE_NAME='__PROFILE_NAME__'
DEFAULT_PORT='__DEFAULT_PORT__'

SELF="$0"
while [ -L "$SELF" ]; do
  LINK_TARGET="$(readlink "$SELF")" || exit 1
  case "$LINK_TARGET" in
    /*) SELF="$LINK_TARGET" ;;
    *) SELF="$(dirname "$SELF")/$LINK_TARGET" ;;
  esac
done
MACOS_DIR="$(cd -P "$(dirname "$SELF")" && pwd)"
APP_DIR="$(cd -P "$MACOS_DIR/../.." && pwd)"
HOST_BIN="$MACOS_DIR/ShallHost"
RUNTIME_ROOT="$APP_DIR/Contents/Resources/runtime"
NODE_BIN="$APP_DIR/Contents/Helpers/node"

die() {
  printf '%s: %s\\n' "$APP_NAME" "$1" >&2
  exit 1
}

shell_quote() {
  local value="$1" out="'" i ch
  for ((i = 0; i < \${#value}; i++)); do
    ch="\${value:i:1}"
    if [ "$ch" = "'" ]; then
      out+="'\\\\''"
    else
      out+="$ch"
    fi
  done
  out+="'"
  printf '%s' "$out"
}

[ -x "$HOST_BIN" ] || die "native host is missing: $HOST_BIN"
[ -x "$NODE_BIN" ] || die "bundled Node runtime is missing: $NODE_BIN"
[ -f "$RUNTIME_ROOT/scripts/shall.mjs" ] || die "bundled runtime is missing: $RUNTIME_ROOT"
[ -n "\${HOME:-}" ] || die "HOME is not set; cannot locate the per-user runtime profile"

# Foundation's homeDirectoryForCurrentUser ignores HOME and resolves the passwd
# home unless CFFIXED_USER_HOME is set. Redirect it to HOME so the native host
# log (and any other Foundation home lookup) stays inside this launch's HOME
# instead of leaking into the owner's real ~/Library/Logs for isolated runs.
export CFFIXED_USER_HOME="$HOME"

STATE_DIR="$HOME/Library/Application Support/$PROFILE_NAME"
CONFIG_PATH="$STATE_DIR/runtime-config"
CLI_CONFIG_PATH="$STATE_DIR/cli-profile-config"

config_usable() {
  local expected_root expected_node expected_state port_value
  [ -f "$CONFIG_PATH" ] || return 1
  expected_root="$(shell_quote "$RUNTIME_ROOT")"
  expected_node="$(shell_quote "$NODE_BIN")"
  expected_state="$(shell_quote "$STATE_DIR")"
  grep -Fxq "SHALL_ROOT=$expected_root" "$CONFIG_PATH" || return 1
  grep -Fxq "SHALL_NODE_BIN=$expected_node" "$CONFIG_PATH" || return 1
  grep -Fxq "SHALL_STATE_DIR=$expected_state" "$CONFIG_PATH" || return 1
  port_value="$(awk -F"'" '/^SHALL_PORT=/ { print $2; exit }' "$CONFIG_PATH")"
  case "$port_value" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "\${#port_value}" -le 5 ] && [ "$port_value" -ge 1 ] && [ "$port_value" -le 65535 ] || return 1
  return 0
}

write_config() {
  mkdir -p "$STATE_DIR" || die "cannot create profile directory: $STATE_DIR"
  chmod 700 "$STATE_DIR" 2>/dev/null || true
  local tmp="$CONFIG_PATH.tmp.$$" cli_tmp="$CLI_CONFIG_PATH.tmp.$$"
  (
    umask 077
    {
      printf '# runtime profile for %s (%s) - generated by the app launcher\\n' "$APP_NAME" "$CHANNEL"
      printf 'SHALL_ROOT=%s\\n' "$(shell_quote "$RUNTIME_ROOT")"
      printf 'SHALL_NODE_BIN=%s\\n' "$(shell_quote "$NODE_BIN")"
      printf 'SHALL_PORT=%s\\n' "$(shell_quote "$DEFAULT_PORT")"
      printf 'SHALL_STATE_DIR=%s\\n' "$(shell_quote "$STATE_DIR")"
    } > "$tmp" || exit 1
    {
      printf '# CLI-compatible profile for %s; per-user state stays under SHALL_STATE_DIR\\n' "$APP_NAME"
      printf 'SHALL_ROOT=%s\\n' "$(shell_quote "$RUNTIME_ROOT")"
      printf 'SHALL_NODE_BIN=%s\\n' "$(shell_quote "$NODE_BIN")"
      printf 'SHALL_PORT=%s\\n' "$(shell_quote "$DEFAULT_PORT")"
    } > "$cli_tmp" || exit 1
  ) || die "cannot write runtime profile under $STATE_DIR"
  mv -f "$tmp" "$CONFIG_PATH" || die "cannot install runtime profile: $CONFIG_PATH"
  mv -f "$cli_tmp" "$CLI_CONFIG_PATH" || die "cannot install CLI profile: $CLI_CONFIG_PATH"
}

if ! config_usable; then
  write_config
fi

if [ "$#" -gt 0 ] && [ "$1" = "--print-config" ]; then
  printf '%s\\n' "$CONFIG_PATH"
  exit 0
fi

exec "$HOST_BIN" --config "$CONFIG_PATH" "$@"
`);
}

function gitInfo(repoRoot) {
  const commit = run('git', ['-C', repoRoot, 'rev-parse', 'HEAD']);
  const branch = run('git', ['-C', repoRoot, 'branch', '--show-current']);
  const porcelain = run('git', ['-C', repoRoot, 'status', '--porcelain', '--untracked-files=no']);
  if (commit.status !== 0) return { commit: null, branch: null, trackedDirty: null };
  return {
    commit: commit.stdout.trim(),
    branch: branch.status === 0 ? branch.stdout.trim() : null,
    trackedDirty: porcelain.status === 0 ? porcelain.stdout.trim().length > 0 : null,
  };
}

function nodeVersionOf(nodeBin) {
  const result = run(nodeBin, ['--version']);
  if (result.status !== 0) fail(`bundled Node runtime did not answer --version: ${nodeBin}`);
  const version = result.stdout.trim();
  const match = version.match(/^v(\d+)\.(\d+)\.(\d+)/);
  if (!match) fail(`unexpected Node version string: ${version}`);
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (parts[0] < MIN_NODE[0] || (parts[0] === MIN_NODE[0] && parts[1] < MIN_NODE[1])) {
    fail(`bundled Node runtime is ${version}; the workspace requires >=${MIN_NODE.join('.')}`);
  }
  return version;
}

// ---------------------------------------------------------------------------
// Manifest / verification
// ---------------------------------------------------------------------------

/** Walk a directory into deterministic file + symlink entries. */
export function walkPackage(root) {
  const files = [];
  const symlinks = [];
  const visit = (directory, prefix) => {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(directory, entry.name);
      const stats = lstatSync(absolute);
      if (stats.isSymbolicLink()) {
        symlinks.push({ path: rel, target: readlinkSync(absolute) });
      } else if (stats.isDirectory()) {
        visit(absolute, rel);
      } else if (stats.isFile()) {
        files.push({ path: rel, size: stats.size, sha256: sha256File(absolute) });
      } else {
        fail(`unsupported entry in staged package: ${rel}`);
      }
    }
  };
  visit(root, '');
  return { files, symlinks };
}

const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.plist', '.sh', '.html', '.css', '.svg', '.webmanifest', '.sql', '.ttf.txt', '.prompt']);

function isTextCandidate(rel) {
  const lower = rel.toLowerCase();
  if (lower === 'contents/macos/shall') return true;
  if (lower.includes('/licenses/') || lower.includes('/license')) return true;
  const dot = lower.lastIndexOf('.');
  return dot !== -1 && TEXT_EXTENSIONS.has(lower.slice(dot));
}

/**
 * Refuse personal data / secrets in the staged app. This is a focused guard,
 * not a full secret scanner: the source allowlist already avoids data dirs.
 */
export function assertNoPersonalData(appDir) {
  const problems = [];
  const home = homedir();
  const homeNeedle = home && home.length > 1 ? home : null;
  const repoNeedle = REPO_ROOT;
  const forbiddenPathPatterns = [
    /(^|\/)runtime-config$/, /(^|\/)cli-profile-config$/, /(^|\/)brand\.json$/,
    /(^|\/)\.env(\..*)?$/, /\.sqlite\d?$/, /\.db(-wal|-shm)?$/, /\.pem$/, /\.key$/,
    /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/, /(^|\/)\.git(\/|$)/,
    // Workspace tests stay out of the bundled runtime. Third-party packages
    // copied by npm may still carry their own test files; those are not ours.
    /^Contents\/Resources\/runtime\/(apps|packages)\/.*\/(test|tests)\//,
  ];
  const { files, symlinks } = walkPackage(appDir);
  for (const entry of [...files.map((f) => f.path), ...symlinks.map((s) => s.path)]) {
    if (forbiddenPathPatterns.some((pattern) => pattern.test(entry))) problems.push(`forbidden path in payload: ${entry}`);
    if (entry.includes('..')) problems.push(`path traversal entry in payload: ${entry}`);
  }
  for (const link of symlinks) {
    const resolvedTarget = resolve(dirname(join(appDir, link.path)), link.target);
    const appWithSep = `${resolve(appDir)}${sep}`;
    if (!resolvedTarget.startsWith(appWithSep)) problems.push(`symlink escapes the app bundle: ${link.path} -> ${link.target}`);
    if (!existsSync(resolvedTarget)) problems.push(`dangling symlink in app bundle: ${link.path} -> ${link.target}`);
  }
  for (const entry of files) {
    if (entry.size > 2 * 1024 * 1024 || !isTextCandidate(entry.path)) continue;
    const text = readFileSync(join(appDir, entry.path), 'utf8');
    if (homeNeedle && text.includes(homeNeedle)) problems.push(`personal home path appears in ${entry.path}`);
    if (text.includes(repoNeedle)) problems.push(`source checkout path appears in ${entry.path}`);
  }
  // The package must never carry a pre-baked runtime config with absolute paths.
  const baked = files.find((entry) => entry.path.startsWith('Contents/Resources/') && /(^|\/)(runtime-config|cli-profile-config)$/.test(entry.path));
  if (baked) problems.push(`pre-baked runtime config must not be inside the bundle: ${baked.path}`);
  return { problems, files: files.length, symlinks: symlinks.length };
}

function plistValueRaw(plistPath, key) {
  const result = run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plistPath]);
  return result.status === 0 ? result.stdout.trim() : null;
}

function verifyAppStructure(appDir, plan) {
  const required = [
    'Contents/Info.plist',
    'Contents/MacOS/Shall',
    'Contents/MacOS/ShallHost',
    'Contents/Helpers/node',
    'Contents/Resources/Shall.icns',
    'Contents/Resources/package-info.json',
    'Contents/Resources/runtime/package.json',
    'Contents/Resources/runtime/package-lock.json',
    'Contents/Resources/runtime/scripts/shall.mjs',
    'Contents/Resources/runtime/apps/local-runtime/src/server.js',
    'Contents/Resources/runtime/apps/local-runtime/src/brand.js',
    'Contents/Resources/runtime/apps/local-runtime/src/editor/prompt-editor-core.js',
    'Contents/Resources/runtime/brand/shall-53B/manifest.json',
    'Contents/Resources/runtime/brand/shall-53B/shall-logo.js',
    'Contents/Resources/runtime/game/reference/dist/manifest.webmanifest',
    'Contents/Resources/runtime/assets/fonts/NotoSansArabic-Regular.ttf',
    'Contents/Resources/runtime/node_modules/hono/package.json',
    'Contents/Resources/runtime/node_modules/@hono/node-server/package.json',
    'Contents/Resources/runtime/node_modules/@shall/shall-store/package.json',
    'Contents/Resources/runtime/packages/shall-store/migrations/0001_init.sql',
    'Contents/Resources/runtime/docs/help/shall-help.v1.json',
    'Contents/Resources/runtime/docs/help/review/help-review-state.v1.json',
    'Contents/Resources/runtime/help/help-package.json',
    'Contents/Resources/runtime/help/help-bundle.json',
    'Contents/Resources/runtime/help/static/manifest.json',
  ];
  const missing = required.filter((entry) => !existsSync(join(appDir, entry)));
  return { required, missing };
}

function codesignVerify(appDir) {
  const result = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appDir]);
  return { ok: result.status === 0, detail: result.stderr.trim().slice(-4000) };
}

// ---------------------------------------------------------------------------
// assemble-app
// ---------------------------------------------------------------------------

/**
 * The operations CLI decides whether a live PID is "this runtime" from
 * `ps -o command=` using a whitespace token regex. That breaks when the
 * bundled runtime lives inside an .app whose name contains spaces (both
 * channels do). The staged copy first matches the exact bundled node path +
 * entry path prefix that this package itself wrote into the pid metadata.
 * This is a staged-copy-only adaptation; the repository CLI is untouched.
 */
export function applyPackagedPathCliPatch(runtimeRoot) {
  const cliPath = join(runtimeRoot, 'scripts/shall.mjs');
  const before = readFileSync(cliPath, 'utf8');
  const needle = "  const expected = entryFor(repoRoot);\n  const match = command.trimStart().match(/^(?:\"([^\"]+)\"|'([^']+)'|(\\S+))\\s+/);";
  const occurrences = before.split(needle).length - 1;
  if (occurrences !== 1) fail(`expected exactly one isLocalRuntimeCommand token-match site, found ${occurrences}`);
  const insertion = [
    "  const expected = entryFor(repoRoot);",
    "  // Packaged apps live under a path that contains spaces; ps does not quote argv[0]/argv[1].",
    "  const packagedCommand = command.trimStart();",
    "  if (typeof nodePath === 'string' && isAbsolute(nodePath)) {",
    "    for (const candidateNode of [nodePath, resolve(nodePath)]) {",
    "      const prefix = `${candidateNode} `;",
    "      if (!packagedCommand.startsWith(prefix)) continue;",
    "      const packagedRemainder = packagedCommand.slice(prefix.length);",
    "      if (packagedRemainder === expected || packagedRemainder.startsWith(`${expected} `) || packagedRemainder.startsWith(`${expected}\\t`)) return true;",
    "    }",
    "  }",
    "  const match = command.trimStart().match(/^(?:\"([^\"]+)\"|'([^']+)'|(\\S+))\\s+/);",
  ].join('\n');
  const after = before.replace(needle, insertion);
  writeFileSync(cliPath, after, { mode: 0o644 });
  return { occurrences, bytes: Buffer.byteLength(after) };
}

function assembleApp(options) {
  if (process.platform !== 'darwin') fail('assembling a macOS app bundle requires macOS (codesign, plutil)');
  const plan = channelPlanFromOptions(options);
  const builtApp = resolve(required(options, 'built-app'));
  const appDir = resolve(required(options, 'app'));
  const nodeSource = required(options, 'node');
  if (!appDir.endsWith(`${sep}${plan.appFileName}`)) fail(`staged app path must end with /${plan.appFileName}: ${appDir}`);
  if (appDir === sep) fail('refusing to stage the app at /');
  if (!existsSync(join(builtApp, 'Contents/MacOS/ShallHost'))) fail(`built host app missing: ${builtApp}`);

  const nodeReal = realpathSync(nodeSource);
  const nodeVersion = nodeVersionOf(nodeReal);
  const nodeProbe = run(nodeReal, ['-p', '`${process.platform} ${process.arch}`']);
  if (nodeProbe.status !== 0) fail(`bundled Node runtime did not answer a platform probe: ${nodeReal}`);
  const nodePlatform = nodeProbe.stdout.trim();
  if (!nodePlatform.startsWith('darwin ')) fail(`bundled Node runtime is not a macOS build: ${nodePlatform}`);

  // Validate the host build we copy before changing anything.
  mustRun('/usr/bin/plutil', ['-lint', join(builtApp, 'Contents/Info.plist')]);
  mustRun('/usr/bin/codesign', ['--verify', '--deep', '--strict', builtApp]);

  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(dirname(appDir), { recursive: true });
  cpSync(builtApp, appDir, { recursive: true, verbatimSymlinks: true });

  const builtPlistPath = join(appDir, 'Contents/Info.plist');
  const builtPlist = readPlistJson(builtPlistPath);
  const nextPlist = channelInfoPlist({ builtPlist, plan, nodeVersion });
  writeFileSync(builtPlistPath, serialisePlist(nextPlist), { mode: 0o644 });

  const launcherPath = join(appDir, 'Contents/MacOS/Shall');
  writeFileSync(launcherPath, buildLauncher(plan), { mode: 0o755 });
  chmodSync(launcherPath, 0o755);
  mustRun('/bin/bash', ['-n', launcherPath]);

  mkdirSync(join(appDir, 'Contents/Helpers'), { recursive: true, mode: 0o755 });
  const nodeTarget = join(appDir, 'Contents/Helpers/node');
  copyFileSync(nodeReal, nodeTarget);
  chmodSync(nodeTarget, 0o755);

  const runtimeRoot = join(appDir, 'Contents/Resources/runtime');
  copyRuntimePayload(REPO_ROOT, runtimeRoot);
  const stagedRuntimePackage = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8'));
  if (stagedRuntimePackage.version !== plan.version) {
    fail(`staged runtime package.json version "${stagedRuntimePackage.version}" does not match the packaging version "${plan.version}"`);
  }
  applyPackagedPathCliPatch(runtimeRoot);
  let helpMetadata;
  try {
    helpMetadata = buildHelpPayloadInto(runtimeRoot, { repoRoot: REPO_ROOT });
  } catch (error) {
    fail(`help bundle build failed: ${error?.message || error}`);
  }
  let reviewStoreTemplate;
  try {
    reviewStoreTemplate = installHelpReviewTemplate(runtimeRoot, helpMetadata);
  } catch (error) {
    fail(`help review store template install failed: ${error?.message || error}`);
  }

  // Development must not present itself as the Stable product in the web UI or
  // in the native host's health identity check. This deterministic one-line
  // brand default change is applied to the staged copy only.
  if (plan.developmentBrand) {
    const brandPath = join(runtimeRoot, 'apps/local-runtime/src/brand.js');
    const before = readFileSync(brandPath, 'utf8');
    // Canonical VANTHOR default first; the previous literal is accepted only so
    // staging still works when the brand owner's rename has not merged yet.
    const needle = ["appName: 'Vanthor',", "appName: 'Shall Control Center',"]
      .find((candidate) => before.split(candidate).length - 1 === 1);
    if (!needle) fail('expected exactly one brand appName literal (Vanthor default)');
    writeFileSync(brandPath, before.replace(needle, `appName: '${plan.appName}',`), { mode: 0o644 });

    // The operations CLI independently verifies the health payload's app name
    // during start/status/stop. Only that identity literal is changed; the
    // startup log matcher intentionally still matches the shared server log.
    const cliPath = join(runtimeRoot, 'scripts/shall.mjs');
    const cliBefore = readFileSync(cliPath, 'utf8');
    const cliNeedle = "body.app !== 'Shall Control Center'";
    const cliOccurrences = cliBefore.split(cliNeedle).length - 1;
    if (cliOccurrences !== 1) fail(`expected exactly one health app-name literal in scripts/shall.mjs, found ${cliOccurrences}`);
    writeFileSync(cliPath, cliBefore.replace(cliNeedle, `body.app !== '${plan.appName}'`), { mode: 0o644 });
  }

  // Runtime dependencies are lockfile-pinned production dependencies only.
  // `npm ci` also recreates workspace symlinks (node_modules/@shall/*) relative
  // to the bundled packages; no script from dependencies is executed.
  const npmBin = optional(options, 'npm', process.env.SHALL_V64_NPM || 'npm');
  const npmArgs = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
  if (process.env.SHALL_V64_NPM_OFFLINE === '1') npmArgs.push('--offline');
  const npm = run(npmBin, npmArgs, { cwd: runtimeRoot, timeout: 10 * 60 * 1000 });
  if (npm.status !== 0) {
    fail(`npm ci failed in the staged runtime (is npm on PATH?): ${(npm.stderr || npm.stdout || npm.error || '').trim().slice(-2000)}`);
  }
  if (!existsSync(join(runtimeRoot, 'node_modules/hono/package.json'))) fail('production dependency install did not produce hono');

  const git = gitInfo(REPO_ROOT);
  const packageInfo = {
    schema: 1,
    product: 'Vanthor',
    channel: plan.channel,
    appName: plan.appName,
    bundleId: plan.bundleId,
    version: plan.version,
    build: plan.build,
    profileName: plan.profileName,
    port: plan.port,
    sourceCommit: git.commit,
    sourceBranch: git.branch,
    sourceTrackedDirty: git.trackedDirty,
    bundledNodeVersion: nodeVersion,
    bundledNodePlatform: nodePlatform,
    staging: true,
    signing: 'ad-hoc',
    notarized: false,
    developerId: false,
  };
  writeFileSync(join(appDir, 'Contents/Resources/package-info.json'), `${JSON.stringify(packageInfo, null, 2)}\n`, { mode: 0o644 });

  const notices = [
    '# Vanthor — staging package notice',
    '',
    `Channel: ${plan.channel} · app: ${plan.appName} · bundle id: ${plan.bundleId}`,
    `Version ${plan.version} (build ${plan.build}) · source commit ${git.commit ?? 'unknown'}`,
    '',
    '- This is an ad-hoc-signed staging build. It is NOT Developer ID signed and NOT notarized.',
    '- The app-bundle launcher resolves bundled paths at launch and writes its per-user profile to',
    '  ~/Library/Application Support/<profile>/runtime-config. No personal data is shipped in the bundle.',
    '- Help human-review decisions are stored per user at ~/Library/Application Support/<profile>/data/help-review/help-review-state.v1.json.',
    '  The app seeds it once from the bundled, unreviewed review template and never writes review state inside the bundle.',
    `- Bundled Node.js runtime: ${nodeVersion} (${nodePlatform}). Node.js is distributed under the MIT`,
    '  license and includes third-party components; see https://github.com/nodejs/node/blob/main/LICENSE.',
    '- Dependencies are installed from the repository package-lock.json with npm ci --omit=dev --ignore-scripts.',
    '',
  ].join('\n');
  writeFileSync(join(appDir, 'Contents/Resources/PACKAGE-NOTICE.md'), notices, { mode: 0o644 });

  // Ad-hoc sign nested binaries first, then the outer bundle. No paid identity.
  // ShallHost is no longer the bundle's main executable (the relocating
  // launcher is), so its old bundle-bound signature is stale after the
  // Info.plist rewrite and must be re-signed explicitly before the outer seal.
  mustRun('/usr/bin/xattr', ['-cr', appDir]);
  mustRun('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', join(appDir, 'Contents/MacOS/ShallHost')]);
  mustRun('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', nodeTarget]);
  mustRun('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', appDir]);
  const signed = codesignVerify(appDir);
  if (!signed.ok) fail(`ad-hoc codesign verification failed: ${signed.detail}`);

  const plistLint = run('/usr/bin/plutil', ['-lint', builtPlistPath]);
  if (plistLint.status !== 0) fail('assembled Info.plist failed plutil -lint');
  const identifier = plistValueRaw(builtPlistPath, 'CFBundleIdentifier');
  if (identifier !== plan.bundleId) fail(`assembled bundle id ${identifier} does not match ${plan.bundleId}`);
  const displayName = plistValueRaw(builtPlistPath, 'CFBundleDisplayName');
  if (displayName !== plan.appName) fail(`assembled display name ${displayName} does not match ${plan.appName}`);

  const structure = verifyAppStructure(appDir, plan);
  if (structure.missing.length > 0) fail(`assembled app is missing required entries: ${structure.missing.join(', ')}`);

  const cleanliness = assertNoPersonalData(appDir);
  if (cleanliness.problems.length > 0) fail(`personal-data/secret guard failed:\n- ${cleanliness.problems.slice(0, 20).join('\n- ')}`);

  // Exercise the launcher + native host against a throwaway HOME. This proves
  // the generated runtime profile is accepted by the built native host
  // (--check-config never opens a window and never starts the runtime).
  const probeHome = join(resolve(optional(options, 'work-root', tmpdir())), `shall-v64-probe-home-${process.pid}-${Date.now()}`);
  mkdirSync(probeHome, { recursive: true });
  try {
    const env = { HOME: probeHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
    const configPath = mustRun(launcherPath, ['--print-config'], { env }).trim();
    const expectedState = join(probeHome, 'Library/Application Support', plan.profileName);
    if (configPath !== join(expectedState, 'runtime-config')) fail(`launcher wrote an unexpected runtime profile path: ${configPath}`);
    const configText = readFileSync(configPath, 'utf8');
    if (!configText.includes(`SHALL_ROOT='${runtimeRoot}'`)) fail('generated runtime profile does not point at the bundled runtime');
    if (!configText.includes(`SHALL_NODE_BIN='${nodeTarget}'`)) fail('generated runtime profile does not point at the bundled Node runtime');
    if (!configText.includes(`SHALL_STATE_DIR='${expectedState}'`)) fail('generated runtime profile does not isolate per-channel state');
    if (!configText.includes(`SHALL_PORT='${plan.port}'`)) fail('generated runtime profile does not carry the channel port');
    const check = run(launcherPath, ['--check-config'], { env });
    if (check.status !== 0 || !check.stdout.includes('configuration ok')) {
      fail(`native host --check-config rejected the generated profile: ${(check.stderr || check.stdout).trim().slice(-1000)}`);
    }
  } finally {
    rmSync(probeHome, { recursive: true, force: true });
  }

  const summary = {
    app: appDir,
    appName: plan.appName,
    bundleId: plan.bundleId,
    channel: plan.channel,
    version: plan.version,
    build: plan.build,
    port: plan.port,
    profileName: plan.profileName,
    nodeVersion,
    nodePlatform,
    nodeSha256: sha256File(nodeTarget),
    files: walkPackage(appDir).files.length,
    help: {
      bundleVersion: helpMetadata.bundle.version,
      exportDigest: helpMetadata.bundle.exportDigest,
      reviewed: helpMetadata.review.reviewed,
      pendingReview: helpMetadata.review.pendingReview,
    },
    helpReviewStoreTemplate: reviewStoreTemplate,
    selfCheck: 'configuration ok',
  };
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

// ---------------------------------------------------------------------------
// finalize + verify
// ---------------------------------------------------------------------------

function finalizePackage(options) {
  const plan = channelPlanFromOptions(options);
  const outputDir = resolve(required(options, 'output-dir'));
  const appDir = resolve(required(options, 'app'));
  const dmgPath = options.dmg && options.dmg !== 'none' ? resolve(options.dmg) : null;
  const manifestPath = join(outputDir, 'package-manifest.json');
  const { files, symlinks } = walkPackage(appDir);
  const totalBytes = files.reduce((sum, entry) => sum + entry.size, 0);

  const infoPath = join(appDir, 'Contents/Resources/package-info.json');
  const packageInfo = JSON.parse(readFileSync(infoPath, 'utf8'));
  const infoHash = files.find((entry) => entry.path === 'Contents/Resources/package-info.json');
  const nodeEntry = files.find((entry) => entry.path === 'Contents/Helpers/node');
  const runtimeRoot = join(appDir, 'Contents/Resources/runtime');
  if (packageInfo.version !== plan.version) {
    fail(`package-info.json version "${packageInfo.version}" does not match the packaging version "${plan.version}"`);
  }
  const runtimePackage = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8'));
  if (runtimePackage.version !== plan.version) {
    fail(`bundled runtime package.json version "${runtimePackage.version}" does not match the packaging version "${plan.version}"`);
  }
  const helpVerification = verifyHelpPayloadDirectory(runtimeRoot);
  if (!helpVerification.ok) fail(`help payload verification failed during finalize:\n- ${helpVerification.problems.slice(0, 30).join('\n- ')}`);
  const helpMetadata = helpVerification.metadata;
  let reviewStoreTemplate;
  try {
    reviewStoreTemplate = verifyHelpReviewTemplate(runtimeRoot, helpMetadata);
  } catch (error) {
    fail(`help review store template verification failed during finalize: ${error?.message || error}`);
  }

  const verification = {
    plistLint: run('/usr/bin/plutil', ['-lint', join(appDir, 'Contents/Info.plist')]).status === 0,
    codesignVerified: process.platform === 'darwin' ? codesignVerify(appDir).ok : null,
    bundleId: plistValueRaw(join(appDir, 'Contents/Info.plist'), 'CFBundleIdentifier'),
    plistShortVersion: plistValueRaw(join(appDir, 'Contents/Info.plist'), 'CFBundleShortVersionString'),
    noPersonalData: assertNoPersonalData(appDir).problems.length === 0,
    structureMissing: verifyAppStructure(appDir, plan).missing,
    dmgHdiutilVerify: null,
    dmgAttachCheck: options['dmg-mount-verified'] === true ? true : null,
    helpBundle: helpVerification.ok,
    helpReviewStoreTemplate: true,
  };
  if (verification.bundleId !== plan.bundleId) fail(`bundle id mismatch during finalize: ${verification.bundleId}`);
  if (verification.plistShortVersion !== plan.version) fail(`Info.plist CFBundleShortVersionString "${verification.plistShortVersion}" does not match the packaging version "${plan.version}"`);
  if (!verification.plistLint) fail('plutil -lint failed during finalize');
  if (verification.codesignVerified === false) fail('codesign verification failed during finalize');
  if (!verification.noPersonalData) fail('personal-data guard failed during finalize');
  if (verification.structureMissing.length > 0) fail(`required entries missing during finalize: ${verification.structureMissing.join(', ')}`);

  let dmg = null;
  if (dmgPath) {
    if (!existsSync(dmgPath)) fail(`DMG not found: ${dmgPath}`);
    const dmgStat = statSync(dmgPath);
    dmg = { file: dmgPath.slice(outputDir.length + 1), size: dmgStat.size, sha256: sha256File(dmgPath) };
    const verify = run('/usr/bin/hdiutil', ['verify', dmgPath]);
    verification.dmgHdiutilVerify = verify.status === 0;
    if (!verification.dmgHdiutilVerify) fail(`hdiutil verify failed for ${dmgPath}`);
  }

  const git = gitInfo(REPO_ROOT);
  const manifest = {
    schema: 1,
    generator: 'scripts/package-macos-dmg.sh',
    generatedAt: new Date().toISOString(),
    channel: plan.channel,
    appName: plan.appName,
    bundleId: plan.bundleId,
    version: plan.version,
    build: plan.build,
    port: plan.port,
    profileName: plan.profileName,
    signing: { mode: 'ad-hoc', developerId: false, notarized: false },
    stagingOnly: true,
    source: git,
    node: {
      version: packageInfo.bundledNodeVersion,
      platform: packageInfo.bundledNodePlatform,
      sha256: nodeEntry?.sha256 ?? null,
      relativePath: 'Contents/Helpers/node',
    },
    inputs: {
      hostSourceSha256: existsSync(join(REPO_ROOT, 'packaging/macos/native/ShallHost.swift')) ? sha256File(join(REPO_ROOT, 'packaging/macos/native/ShallHost.swift')) : null,
      hostBuildScriptSha256: existsSync(join(REPO_ROOT, 'scripts/build-macos-native-host.sh')) ? sha256File(join(REPO_ROOT, 'scripts/build-macos-native-host.sh')) : null,
      packageScriptSha256: existsSync(join(REPO_ROOT, 'scripts/package-macos-dmg.sh')) ? sha256File(join(REPO_ROOT, 'scripts/package-macos-dmg.sh')) : null,
      helpersSha256: sha256File(fileURLToPath(import.meta.url)),
      helpBuilderSha256: existsSync(join(REPO_ROOT, 'scripts/build-help-bundle.mjs')) ? sha256File(join(REPO_ROOT, 'scripts/build-help-bundle.mjs')) : null,
      packageLockSha256: existsSync(join(REPO_ROOT, 'package-lock.json')) ? sha256File(join(REPO_ROOT, 'package-lock.json')) : null,
      packageInfoSha256: infoHash?.sha256 ?? null,
    },
    help: helpMetadata,
    reviewStoreTemplate,
    app: {
      directory: appDir.split(sep).pop(),
      fileCount: files.length,
      symlinkCount: symlinks.length,
      totalBytes,
      files,
      symlinks,
    },
    dmg,
    verification,
    limits: [
      'Ad-hoc signed only: no Developer ID signature, no notarization, no Gatekeeper distribution claim.',
      'Staging output only; nothing is installed into /Applications by this workflow.',
      'vendor/cezar is an uninitialized submodule in this checkout and is not bundled.',
      'Git-worktree features assume a source checkout; the bundled runtime is not a git repository.',
      `Help source review status is copied from the validated bundle (reviewed=${helpMetadata.review.reviewed}, pendingReview=${helpMetadata.review.pendingReview}); packaging does not certify review.`,
      'Packaged Help review decisions persist in the per-user runtime data dir (<state>/data/help-review/help-review-state.v1.json), seeded once from the bundled unreviewed template; they are not copied into the repository review store or coverage gate.',
      'Help bundle SHA-256 entries are integrity checks written by this build, not a signature. The w324 help runtime still reports offlinePackaged=false/packaged=false metadata because it was not changed in this packaging-only slice.',
    ],
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
  process.stdout.write(`${JSON.stringify({
    manifest: manifestPath,
    app: appDir,
    dmg: dmgPath,
    appFiles: files.length,
    appBytes: totalBytes,
    dmgBytes: dmg?.size ?? null,
    dmgSha256: dmg?.sha256 ?? null,
    verification,
    help: {
      bundleVersion: helpMetadata.bundle.version,
      exportDigest: helpMetadata.bundle.exportDigest,
      sourceVersion: helpMetadata.source.version,
      reviewed: helpMetadata.review.reviewed,
      pendingReview: helpMetadata.review.pendingReview,
      staticPages: helpMetadata.static.pages.length,
    },
    reviewStoreTemplate,
  })}\n`);
}

function verifyManifest(options) {
  const manifestPath = resolve(required(options, 'manifest'));
  const baseDir = dirname(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.schema !== 1) fail(`unsupported manifest schema: ${manifest.schema}`);
  const appDir = join(baseDir, manifest.app.directory);
  const problems = [];
  try {
    const packageInfo = JSON.parse(readFileSync(join(appDir, 'Contents/Resources/package-info.json'), 'utf8'));
    if (packageInfo.version !== manifest.version) problems.push(`package-info.json version ${packageInfo.version} does not match manifest version ${manifest.version}`);
  } catch (error) {
    problems.push(`package-info.json version could not be read: ${error?.message || error}`);
  }
  try {
    const runtimePackage = JSON.parse(readFileSync(join(appDir, 'Contents/Resources/runtime/package.json'), 'utf8'));
    if (runtimePackage.version !== manifest.version) problems.push(`bundled runtime package.json version ${runtimePackage.version} does not match manifest version ${manifest.version}`);
  } catch (error) {
    problems.push(`bundled runtime package.json version could not be read: ${error?.message || error}`);
  }
  const manifestPlistVersion = plistValueRaw(join(appDir, 'Contents/Info.plist'), 'CFBundleShortVersionString');
  if (manifestPlistVersion !== manifest.version) problems.push(`Info.plist CFBundleShortVersionString ${manifestPlistVersion} does not match manifest version ${manifest.version}`);
  const { files, symlinks } = walkPackage(appDir);
  const listedFiles = new Map(manifest.app.files.map((entry) => [entry.path, entry]));
  const listedLinks = new Map(manifest.app.symlinks.map((entry) => [entry.path, entry]));
  if (files.length !== listedFiles.size) problems.push(`file count changed: manifest ${listedFiles.size}, disk ${files.length}`);
  for (const entry of files) {
    const listed = listedFiles.get(entry.path);
    if (!listed) { problems.push(`extra file on disk: ${entry.path}`); continue; }
    if (listed.size !== entry.size) problems.push(`size mismatch: ${entry.path}`);
    if (listed.sha256 !== entry.sha256) problems.push(`sha256 mismatch: ${entry.path}`);
  }
  for (const path of listedFiles.keys()) if (!files.some((entry) => entry.path === path)) problems.push(`missing file: ${path}`);
  if (symlinks.length !== listedLinks.size) problems.push(`symlink count changed: manifest ${listedLinks.size}, disk ${symlinks.length}`);
  for (const entry of symlinks) {
    const listed = listedLinks.get(entry.path);
    if (!listed || listed.target !== entry.target) problems.push(`symlink mismatch: ${entry.path}`);
  }
  const totalBytes = files.reduce((sum, entry) => sum + entry.size, 0);
  if (totalBytes !== manifest.app.totalBytes) problems.push(`total size changed: manifest ${manifest.app.totalBytes}, disk ${totalBytes}`);
  if (!manifest.help || typeof manifest.help !== 'object') problems.push('manifest help metadata is missing');
  const helpCheck = verifyHelpPayloadDirectory(join(appDir, 'Contents/Resources/runtime'), {
    expected: manifest.help && typeof manifest.help === 'object' ? manifest.help : null,
  });
  for (const problem of helpCheck.problems) problems.push(`help: ${problem}`);
  if (manifest.reviewStoreTemplate) {
    try {
      const templateCheck = verifyHelpReviewTemplate(join(appDir, 'Contents/Resources/runtime'), helpCheck.metadata);
      for (const key of ['path', 'relativePath', 'bytes', 'sha256', 'schema', 'helpSourceSha256', 'helpSourceSemanticHash']) {
        if (JSON.stringify(manifest.reviewStoreTemplate[key]) !== JSON.stringify(templateCheck[key])) {
          problems.push(`review store template ${key} does not match the manifest`);
        }
      }
    } catch (error) {
      problems.push(`review store template: ${error?.message || error}`);
    }
  }
  let dmg = null;
  if (manifest.dmg) {
    const dmgPath = join(baseDir, manifest.dmg.file);
    if (!existsSync(dmgPath)) problems.push(`DMG missing: ${manifest.dmg.file}`);
    else {
      const size = statSync(dmgPath).size;
      const sha256 = sha256File(dmgPath);
      if (size !== manifest.dmg.size) problems.push('DMG size mismatch');
      if (sha256 !== manifest.dmg.sha256) problems.push('DMG sha256 mismatch');
      dmg = { file: manifest.dmg.file, size, sha256 };
    }
  }
  const plistOk = run('/usr/bin/plutil', ['-lint', join(appDir, 'Contents/Info.plist')]).status === 0;
  if (!plistOk) problems.push('plutil -lint failed');
  const codesignOk = process.platform === 'darwin' ? codesignVerify(appDir).ok : null;
  if (codesignOk === false) problems.push('codesign verification failed');
  if (problems.length > 0) fail(`manifest verification failed:\n- ${problems.slice(0, 30).join('\n- ')}`);
  process.stdout.write(`${JSON.stringify({
    ok: true,
    manifest: manifestPath,
    appFiles: files.length,
    symlinks: symlinks.length,
    totalBytes,
    plistLint: plistOk,
    codesignVerified: codesignOk,
    dmg,
    help: helpCheck.metadata ? {
      bundleVersion: helpCheck.metadata.bundle?.version ?? null,
      exportDigest: helpCheck.metadata.bundle?.exportDigest ?? null,
      reviewed: helpCheck.metadata.review?.reviewed ?? null,
      pendingReview: helpCheck.metadata.review?.pendingReview ?? null,
    } : null,
  })}\n`);
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (command === 'plan') {
    const options = parseOptions(rest);
    const plan = channelPlanFromOptions(options);
    const field = options.field;
    if (field) {
      if (!(field in plan)) fail(`unknown plan field: ${field}`);
      process.stdout.write(`${plan[field]}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(plan)}\n`);
    }
    return 0;
  }
  if (command === 'prepare-host') {
    prepareHost(parseOptions(rest)); return 0;
  }
  if (command === 'assemble-app') {
    assembleApp(parseOptions(rest)); return 0;
  }
  if (command === 'finalize') {
    finalizePackage(parseOptions(rest, { booleans: ['dmg-mount-verified'] })); return 0;
  }
  if (command === 'verify') {
    verifyManifest(parseOptions(rest)); return 0;
  }
  fail(`unknown command "${command}"\n${USAGE}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof HelperError) process.stderr.write(`v64-package-helpers: ${error.message}\n`);
    else process.stderr.write(`v64-package-helpers: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}
