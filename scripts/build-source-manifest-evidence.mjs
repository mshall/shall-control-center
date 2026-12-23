#!/usr/bin/env node
/**
 * V10 R01 / SW-404/R01 — build source-to-build manifest evidence from a real
 * current checkout. Refreshed by SW-416/R01 after the SW-401 readiness
 * refactor moved the budget flag into a local helper and removed the old
 * `v7ReadinessBackupObservation` anchor from app.js.
 *
 * This script is deliberately read-only with respect to tracked checkout
 * content. It reads git object ids/branch, package metadata, the lockfile,
 * migrations, the help source and git-tracked source files, then delegates all
 * normalization, validation and gate computation to the pure
 * `assembleSourceToBuildManifest` / `validateSourceToBuildManifest` API.
 *
 * It does not build, package, install, sign, notarize, start the runtime, call
 * the network, read owner data or spend money. Its only child process is
 * `git` (via execFileSync, no shell). Missing artifacts and unknown signing
 * stay missing/unknown: this evidence is expected to be blocked, not ready.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SOURCE_TO_BUILD_CHANNELS,
  assembleSourceToBuildManifest,
  validateSourceToBuildManifest,
} from '../packages/shall-product/src/sourceToBuildManifest.js';
import { helpSourceHash } from '../packages/shall-product/src/helpBundle.js';
import { READINESS_FLAG_IDS } from '../packages/shall-product/src/executionReadiness.js';

export const SOURCE_MANIFEST_EVIDENCE_SCHEMA = 'shall.v10-r01.realSourceManifestEvidence.v1';
export const SOURCE_MANIFEST_EVIDENCE_KIND = 'v10-r01-real-source-manifest';
export const SOURCE_MANIFEST_EVIDENCE_TASK = 'SW-404/R01';
export const SOURCE_MANIFEST_EVIDENCE_TITLE = 'V10 R01 real checkout source-to-build manifest evidence';
export const DEFAULT_EVIDENCE_PATH = 'reports/evidence/v10-r01-real-source-manifest-2026-12-23.json';
export const HELP_SOURCE_PATH = 'docs/help/shall-help.v1.json';
export const MIGRATIONS_PATH = 'packages/shall-store/migrations';
export const SOURCE_EXCLUDED_PREFIXES = Object.freeze(['.git/', 'node_modules/', 'reports/']);

/**
 * Canonical six-flag catalog shared with the execution-readiness evaluator.
 * Their source-checkout defaults are all false; `collectEffectiveFlags` also
 * verifies that the ids emitted by the actual app.js `v7ReadinessFlags()`
 * body still match this catalog before recording anything.
 */
export { READINESS_FLAG_IDS };

/**
 * Environment inputs that could turn one of the default-false values on in a
 * default createApp invocation. If any is set to "1", this script refuses to
 * assert all-false source defaults instead of inventing a value.
 */
export const READINESS_FLAG_ENV_GUARDS = Object.freeze([
  'SHALL_NIGHT_SHIFT_EXECUTOR',
  'SHALL_V7_BOUNDARY_FACADE',
  'SHALL_V7_BUDGET_ENFORCEMENT',
  'SHALL_V7_EGRESS_ENFORCEMENT',
  'SHALL_V7_HARDWARE_ENFORCEMENT',
  'SHALL_V7_HARDWARE_UNLOAD',
  'SHALL_V7_UNIFIED_SPENDING',
  'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
]);

export const EVIDENCE_LIMITS = Object.freeze([
  'Real checkout metadata only: no build, artifact, install, runtime launch, codesign, notarization, Gatekeeper, network call or spend was performed by this script. artifacts[] is empty and signing.mode stays unknown (developerId, notarized and verified stay null).',
  'build.builtAt is intentionally absent because no build happened; build.instructions are declared reproduction commands, not build execution evidence.',
  'source.files hashes every regular git-tracked file except paths under reports/, node_modules/ and .git/; untracked files and gitlinks (vendor/cezar) are excluded. The evidence JSON itself is under reports/ and is therefore not a source entry.',
  'effectiveFlags are the current v7ReadinessFlags() source-checkout defaults (all false) with relevant SHALL_* flag environment guards verified unset. This is not a live /api/v1/v7/readiness observation and does not read owner data or persisted egress state.',
  'channel is an explicit --channel value or the branch default (main/master -> stable, otherwise development); it classifies this source candidate, not an installed bundle.',
  'A digestValid manifest with gate blocked is not malformed evidence: validation.valid is false when error findings (artifact_missing, build_timestamp_missing, release_gate_blocked) are present. It must never be read as releaseReady.',
  'Only the two computed digest gates are passed. Artifact/build gates are blocked, signing/test gates are unverified, and no releaseReady, signed, notarized or verified claim is upgraded.',
  'Evidence is deterministic except generatedAt/assembledAt and the manifest digest that commits to assembledAt; host runtime, toolchain and hardware facts come from this actual host.',
]);

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), '..');

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function gitText(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const detail = String(error?.stderr ?? error?.message ?? error).trim();
    throw new Error(`real-source-manifest/git-failed: git ${args.join(' ')} failed in the target checkout${detail ? `: ${detail}` : ''}`);
  }
}

function readJson(root, relativePath) {
  const absolutePath = join(root, ...relativePath.split('/'));
  let text;
  try {
    text = readFileSync(absolutePath, 'utf8');
  } catch (error) {
    throw new Error(`real-source-manifest/read-failed: cannot read ${relativePath}: ${error?.message ?? error}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`real-source-manifest/invalid-json: ${relativePath} is not valid JSON: ${error?.message ?? error}`);
  }
}

function isExcludedSourcePath(path) {
  if (path.startsWith('.git/')) return true;
  if (path.split('/').includes('node_modules')) return true;
  if (path === 'reports' || path.startsWith('reports/')) return true;
  return false;
}

/**
 * Hash regular git-tracked files only. Untracked files are never returned by
 * `git ls-files --cached`; reports/, node_modules/ and .git/ are filtered
 * explicitly; gitlinks/symlinks are skipped and listed for honest reporting.
 */
function collectTrackedSourceFiles(root) {
  const raw = gitText(root, ['ls-files', '-s', '-z']);
  const records = raw.split('\0').filter(Boolean);
  const files = [];
  const skipped = [];
  const excluded = { reports: 0, node_modules: 0, dotGit: 0 };
  for (const record of records) {
    const tab = record.indexOf('\t');
    if (tab < 0) throw new Error('real-source-manifest/invalid-git-output: unexpected git ls-files record');
    const [mode] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    if (path === 'reports' || path.startsWith('reports/')) {
      excluded.reports += 1;
      continue;
    }
    if (path.split('/').includes('node_modules')) {
      excluded.node_modules += 1;
      continue;
    }
    if (path.startsWith('.git/')) {
      excluded.dotGit += 1;
      continue;
    }
    if (!mode.startsWith('100')) {
      skipped.push({ path, mode, reason: mode === '160000' ? 'gitlink' : mode === '120000' ? 'symlink' : 'non-blob' });
      continue;
    }
    const absolutePath = join(root, ...path.split('/'));
    let entry;
    try {
      entry = lstatSync(absolutePath);
    } catch (error) {
      throw new Error(`real-source-manifest/source-file-missing: tracked file ${path} cannot be read: ${error?.message ?? error}`);
    }
    if (!entry.isFile()) {
      skipped.push({ path, mode, reason: 'not-regular-file' });
      continue;
    }
    const bytes = readFileSync(absolutePath);
    files.push({ path, size: bytes.length, sha256: sha256Hex(bytes) });
  }
  files.sort((a, b) => compareStrings(a.path, b.path));
  skipped.sort((a, b) => compareStrings(a.path, b.path));
  return { files, skipped, excluded, trackedPathCount: records.length };
}

function workspacePackageJsonPaths(root, rootPackage) {
  const paths = new Set(['package.json']);
  const workspaces = Array.isArray(rootPackage?.workspaces)
    ? rootPackage.workspaces
    : (Array.isArray(rootPackage?.workspaces?.packages) ? rootPackage.workspaces.packages : []);
  for (const pattern of workspaces) {
    if (typeof pattern !== 'string' || pattern.length === 0) continue;
    if (!pattern.includes('*')) {
      const candidate = `${pattern.replace(/\/+$/, '')}/package.json`;
      if (existsSync(join(root, ...candidate.split('/')))) paths.add(candidate);
      continue;
    }
    if (!pattern.endsWith('/*')) {
      throw new Error(`real-source-manifest/unsupported-workspace-pattern: ${pattern}`);
    }
    const prefix = pattern.slice(0, -2);
    const directory = join(root, ...prefix.split('/'));
    if (!existsSync(directory)) continue;
    const entries = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(compareStrings);
    for (const name of entries) {
      const candidate = `${prefix}/${name}/package.json`;
      if (existsSync(join(root, ...candidate.split('/')))) paths.add(candidate);
    }
  }
  return [...paths].sort(compareStrings);
}

function resolveLockedVersion(lock, name, root) {
  const entry = lock?.packages?.[`node_modules/${name}`];
  if (!entry) {
    throw new Error(`real-source-manifest/dependency-not-locked: ${name} has no package-lock.json node_modules entry`);
  }
  if (typeof entry.version === 'string' && entry.version.length > 0) return entry.version;
  if (entry.link === true && typeof entry.resolved === 'string') {
    const target = lock.packages?.[entry.resolved];
    if (typeof target?.version === 'string' && target.version.length > 0) return target.version;
    const targetPackagePath = join(root, ...entry.resolved.split('/'), 'package.json');
    if (existsSync(targetPackagePath)) {
      const targetPackage = JSON.parse(readFileSync(targetPackagePath, 'utf8'));
      if (typeof targetPackage.version === 'string' && targetPackage.version.length > 0) return targetPackage.version;
    }
  }
  throw new Error(`real-source-manifest/dependency-version-missing: ${name} cannot be resolved from package-lock.json`);
}

function collectDependencies(root, rootPackage) {
  const lock = readJson(root, 'package-lock.json');
  const declared = new Map();
  for (const packageJsonPath of workspacePackageJsonPaths(root, rootPackage)) {
    const manifest = packageJsonPath === 'package.json' ? rootPackage : readJson(root, packageJsonPath);
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const entries = isRecord(manifest?.[section]) ? manifest[section] : {};
      for (const [name, spec] of Object.entries(entries)) {
        if (typeof spec !== 'string') continue;
        if (declared.has(name) && declared.get(name) !== spec) {
          throw new Error(`real-source-manifest/dependency-spec-conflict: ${name} is declared as both ${declared.get(name)} and ${spec}`);
        }
        declared.set(name, spec);
      }
    }
  }
  const packages = [...declared.keys()].sort(compareStrings)
    .map((name) => ({ name, version: resolveLockedVersion(lock, name, root) }));
  return {
    packages,
    lock: {
      path: 'package-lock.json',
      sha256: sha256Hex(readFileSync(join(root, 'package-lock.json'))),
    },
    lockfileVersion: lock.lockfileVersion ?? null,
    declaredDependencyCount: declared.size,
  };
}

function collectSchemaState(root) {
  const directory = join(root, ...MIGRATIONS_PATH.split('/'));
  if (!existsSync(directory)) return { head: null, migrations: [] };
  const files = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort(compareStrings);
  const migrations = files.map((file) => {
    const id = file.slice(0, -4);
    const match = /^(\d+)_/.exec(id);
    return {
      id,
      ordinal: match ? Number.parseInt(match[1], 10) : null,
      sha256: sha256Hex(readFileSync(join(directory, file))),
    };
  });
  return { head: migrations.length > 0 ? migrations[migrations.length - 1].id : null, migrations };
}

function collectHelpSource(root) {
  const bytes = readFileSync(join(root, ...HELP_SOURCE_PATH.split('/')));
  let source;
  try {
    source = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`real-source-manifest/invalid-help-source: ${HELP_SOURCE_PATH} is not valid JSON: ${error?.message ?? error}`);
  }
  return {
    path: HELP_SOURCE_PATH,
    bytes: bytes.length,
    fileSha256: sha256Hex(bytes),
    sourceHash: helpSourceHash(source),
    schema: typeof source?.schema === 'string' ? source.schema : null,
    version: typeof source?.version === 'string' ? source.version : null,
  };
}

// --- minimal JS source scanning -------------------------------------------
// The script deliberately has no parser dependency. It only needs to find the
// matching braces of a function body while ignoring strings, template literals
// and comments, so a refactor inside `v7ReadinessFlags()` cannot silently cut
// the scanned region short.

const CLOSING_DELIMITERS = { '(': ')', '[': ']', '{': '}' };

function skipQuoted(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') { index += 2; continue; }
    if (char === quote) return index + 1;
    if (char === '\n' && quote !== '`') return -1;
    index += 1;
  }
  return -1;
}

function skipTemplateLiteral(source, start) {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') { index += 2; continue; }
    if (char === '`') return index + 1;
    if (char === '$' && source[index + 1] === '{') {
      const close = findClosingDelimiter(source, index + 1);
      if (close < 0) return -1;
      index = close + 1;
      continue;
    }
    index += 1;
  }
  return -1;
}

function findClosingDelimiter(source, openIndex) {
  if (!CLOSING_DELIMITERS[source[openIndex]]) return -1;
  const stack = [];
  let index = openIndex;
  while (index < source.length) {
    const char = source[index];
    if (char === "'" || char === '"') {
      const next = skipQuoted(source, index);
      if (next < 0) return -1;
      index = next;
      continue;
    }
    if (char === '`') {
      const next = skipTemplateLiteral(source, index);
      if (next < 0) return -1;
      index = next;
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      const newline = source.indexOf('\n', index + 2);
      index = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2);
      if (close < 0) return -1;
      index = close + 2;
      continue;
    }
    if (CLOSING_DELIMITERS[char]) stack.push(CLOSING_DELIMITERS[char]);
    else if (char === ')' || char === ']' || char === '}') {
      if (stack.pop() !== char) return -1;
      if (stack.length === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function delimitedBody(source, openIndex) {
  const closeIndex = findClosingDelimiter(source, openIndex);
  return closeIndex < 0 ? null : source.slice(openIndex, closeIndex + 1);
}

/** Literal `id: 'SHALL_...'` strings carried by a readiness flag function. */
function literalReadinessFlagIds(body) {
  return [...body.matchAll(/\bid\s*:\s*['"](SHALL_[A-Z0-9_]+)['"]/g)].map((match) => match[1]);
}

function importedLocalSpecifier(appSource, localName) {
  const importPattern = /(?:^|\n)[ \t]*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/g;
  for (const match of appSource.matchAll(importPattern)) {
    if (!match[2].startsWith('.')) continue;
    const braces = /\{([\s\S]*?)\}/.exec(match[1]);
    if (!braces) continue;
    for (const piece of braces[1].split(',')) {
      const parts = piece.trim().split(/\s+as\s+/);
      if (parts.length > 0 && (parts[1] ?? parts[0]).trim() === localName) return match[2];
    }
  }
  return null;
}

function helperFunctionBody(source, helperName) {
  const name = helperName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declaration = new RegExp(`(?:^|\\n)[ \\t]*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(source);
  if (declaration) {
    const openParen = declaration.index + declaration[0].length - 1;
    const closeParen = findClosingDelimiter(source, openParen);
    if (closeParen < 0) return null;
    const openBrace = source.indexOf('{', closeParen + 1);
    if (openBrace < 0) return null;
    return delimitedBody(source, openBrace);
  }
  const arrow = new RegExp(`(?:^|\\n)[ \\t]*(?:export\\s+)?(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?`).exec(source);
  if (!arrow) return null;
  const arrowIndex = source.indexOf('=>', arrow.index + arrow[0].length);
  if (arrowIndex < 0) return null;
  const openBrace = source.indexOf('{', arrowIndex + 2);
  if (openBrace < 0) return null;
  return delimitedBody(source, openBrace);
}

/**
 * Resolve a helper called as `push(helper(...))` in v7ReadinessFlags(). The
 * helper must be imported from a local module and carry its own literal
 * `id: 'SHALL_...'` (SW-401: v7BudgetReadinessFlag supplies the budget flag).
 */
function helperReadinessFlagIds(appPath, appSource, helperName) {
  const specifier = importedLocalSpecifier(appSource, helperName);
  if (specifier === null) return null;
  let helperSource;
  try {
    helperSource = readFileSync(resolve(dirname(appPath), specifier), 'utf8');
  } catch {
    return null;
  }
  const body = helperFunctionBody(helperSource, helperName);
  if (body === null) return null;
  const ids = literalReadinessFlagIds(body);
  return ids.length === 0 ? null : ids;
}

/**
 * Read the ids actually emitted by the current `v7ReadinessFlags()` body in
 * app.js. Flags created as object literals carry their id inline; flags built
 * by a local helper (after SW-401 the budget flag is
 * `push(v7BudgetReadinessFlag(...))`) have their id read from that helper's
 * body. The union must equal the shared READINESS_FLAG_IDS catalog exactly.
 * The default source-checkout value is false for each; if a relevant env flag
 * is set to "1", fail instead of writing an all-false claim.
 */
function collectEffectiveFlags(root) {
  const appPath = join(root, 'apps', 'local-runtime', 'src', 'app.js');
  const appSource = readFileSync(appPath, 'utf8');
  const definition = /(?:^|\n)[ \t]*(?:const|let|var)\s+v7ReadinessFlags\s*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{/.exec(appSource);
  if (!definition) {
    throw new Error('real-source-manifest/readiness-flags-unreadable: v7ReadinessFlags() definition was not found in app.js');
  }
  const openBrace = definition.index + definition[0].length - 1;
  const body = delimitedBody(appSource, openBrace);
  if (body === null) {
    throw new Error('real-source-manifest/readiness-flags-unreadable: v7ReadinessFlags() body is not balanced in app.js');
  }
  const found = literalReadinessFlagIds(body);
  const helperNames = new Set(
    [...body.matchAll(/\bpush\s*\(\s*([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]),
  );
  for (const helperName of helperNames) {
    const helperIds = helperReadinessFlagIds(appPath, appSource, helperName);
    if (helperIds === null) {
      throw new Error(`real-source-manifest/readiness-flags-unreadable: push(${helperName}(...)) cannot be resolved to a local helper emitting a SHALL_* flag id`);
    }
    found.push(...helperIds);
  }
  const ids = [...new Set(found)].sort(compareStrings);
  const expected = [...READINESS_FLAG_IDS].sort(compareStrings);
  if (ids.length !== expected.length || ids.some((id, index) => id !== expected[index])) {
    throw new Error(`real-source-manifest/readiness-flags-drift: app.js emits [${ids.join(', ')}], shared READINESS_FLAG_IDS expects [${expected.join(', ')}]`);
  }
  const enabled = READINESS_FLAG_ENV_GUARDS.filter((name) => process.env[name] === '1');
  if (enabled.length > 0) {
    throw new Error(`real-source-manifest/effective-flags-not-default: ${enabled.join(', ')} are set to 1; this script only records the all-false source-checkout default without a live readiness observation`);
  }
  const flags = {};
  for (const id of ids) flags[id] = false;
  return { flags, flagIds: ids };
}

function readCheckoutGit(root) {
  const commit = gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  const tree = gitText(root, ['rev-parse', '--verify', 'HEAD^{tree}']).trim();
  let branch = gitText(root, ['branch', '--show-current']).trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree)) {
    throw new Error('real-source-manifest/invalid-git-object-id: HEAD commit/tree is not a full object id');
  }
  if (branch.length === 0) {
    // GitHub Actions pull_request checkouts are detached merge commits. Use
    // the CI-provided source branch/ref only when git has no current branch;
    // local detached checkouts still fail closed.
    // Only the real checkout (cwd) may use this fallback; synthetic detached
    // checkouts in tests must still be refused.
    if (resolve(root) === resolve(process.cwd())) {
      const ciBranch = (process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || '').trim();
      if (ciBranch.length > 0) branch = ciBranch.replace(/^refs\/heads\//, '');
    }
  }
  if (branch.length === 0) {
    throw new Error('real-source-manifest/detached-head: no current branch; attach a branch before generating this evidence');
  }
  return { commit, tree, branch };
}

function readHostFacts(root) {
  const cpus = os.cpus();
  return {
    runtime: {
      node: process.version,
      v8: process.versions.v8,
      modules: process.versions.modules,
    },
    toolchain: {
      git: gitText(root, ['--version']).trim(),
      os: `${os.type()} ${os.release()}`,
      platform: process.platform,
      arch: process.arch,
    },
    hardware: {
      os: process.platform,
      arch: process.arch,
      cpu: cpus[0]?.model ?? null,
      cpuCount: cpus.length,
      memoryBytes: os.totalmem(),
    },
  };
}

export function defaultChannelForBranch(branch) {
  const normalized = String(branch ?? '').toLowerCase();
  return normalized === 'main' || normalized === 'master' ? 'stable' : 'development';
}

function reproductionInstructions(commit, channel) {
  return [
    { step: 'checkout', command: `git checkout ${commit}` },
    { step: 'install', command: 'npm ci --ignore-scripts --no-audit --no-fund' },
    { step: 'test', command: 'npm test' },
    { step: 'manifest', command: `node scripts/build-source-manifest-evidence.mjs --channel ${channel}` },
    { step: 'package-macos', command: `bash scripts/package-macos-dmg.sh --channel ${channel}` },
  ];
}

/**
 * Build the evidence object from the current clean git checkout at `root`.
 * Throws when tracked files are dirty, the branch is detached, or the
 * assembled manifest is not the expected blocked/non-release-ready result.
 */
export function buildSourceManifestEvidence({
  root = REPO_ROOT,
  now = new Date(),
  channel = null,
  evidenceReference = null,
} = {}) {
  const rootAbs = resolve(root);
  const git = readCheckoutGit(rootAbs);
  const status = gitText(rootAbs, ['status', '--porcelain', '--untracked-files=no']);
  if (status.trim().length > 0) {
    throw new Error('real-source-manifest/tracked-tree-dirty: tracked files have uncommitted changes; commit or restore them before generating evidence:\n' + status.trimEnd());
  }

  const rootPackage = readJson(rootAbs, 'package.json');
  if (typeof rootPackage?.version !== 'string' || rootPackage.version.length === 0) {
    throw new Error('real-source-manifest/package-version-missing: package.json has no version');
  }

  const channelWasExplicit = channel !== null && channel !== undefined;
  const channelValue = channelWasExplicit ? String(channel).toLowerCase() : defaultChannelForBranch(git.branch);
  if (!SOURCE_TO_BUILD_CHANNELS.includes(channelValue)) {
    throw new Error(`real-source-manifest/invalid-channel: channel must be one of ${SOURCE_TO_BUILD_CHANNELS.join(', ')}`);
  }

  const sourceSelection = collectTrackedSourceFiles(rootAbs);
  const helpSource = collectHelpSource(rootAbs);
  const dependencyFacts = collectDependencies(rootAbs, rootPackage);
  const schemaState = collectSchemaState(rootAbs);
  const effective = collectEffectiveFlags(rootAbs);
  const host = readHostFacts(rootAbs);
  const reference = evidenceReference ?? DEFAULT_EVIDENCE_PATH;

  const releaseGates = [
    { id: 'r01-artifact-freeze', status: 'blocked', required: true },
    { id: 'r01-build-freeze', status: 'blocked', required: true },
    {
      id: 'r01-help-source-digest',
      status: 'passed',
      required: true,
      evidence: `${HELP_SOURCE_PATH} fileSha256:${helpSource.fileSha256} sourceHash:${helpSource.sourceHash}`,
    },
    { id: 'r01-release-signing', status: 'unverified', required: true },
    {
      id: 'r01-source-manifest',
      status: 'passed',
      required: true,
      evidence: `${reference} source manifest sha256 (manifest.digest; see validation.digestValid)`,
    },
    { id: 'r01-test-profile', status: 'unverified', required: true },
  ].sort((a, b) => compareStrings(a.id, b.id));

  const candidate = {
    candidate: {
      id: `v10-r01-source-checkout-${git.commit.slice(0, 12)}`,
      version: rootPackage.version,
      build: git.commit.slice(0, 12),
    },
    repo: {
      commit: git.commit,
      tree: git.tree,
      branch: git.branch,
      channel: channelValue,
    },
    buildInstructions: reproductionInstructions(git.commit, channelValue),
    runtime: host.runtime,
    toolchain: host.toolchain,
    dependencies: dependencyFacts,
    schemaState,
    platforms: [{ os: process.platform, arch: process.arch, support: 'supported' }],
    hardware: host.hardware,
    testProfile: {
      id: 'v10-r01-real-source-manifest',
      kind: 'real-checkout-source-evidence',
      command: 'node --test apps/local-runtime/test/v10-r01-real-source-manifest.test.js',
      fullSuiteCommand: 'npm test',
      networkCalls: 0,
      buildPerformed: false,
      spendCents: 0,
    },
    effectiveFlags: effective.flags,
    source: { files: sourceSelection.files },
    artifacts: [],
    signing: { mode: 'unknown', developerId: null, notarized: null, verified: null },
    buildEnvironment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
    },
    releaseGates,
  };

  let manifest;
  try {
    manifest = assembleSourceToBuildManifest(candidate, { now });
  } catch (error) {
    throw new Error(`real-source-manifest/assemble-failed: ${error?.message ?? error}`);
  }
  const validation = validateSourceToBuildManifest(manifest);
  if (!validation.digestValid || validation.manifestDigest !== manifest.digest || validation.recomputedDigest !== manifest.digest) {
    throw new Error('real-source-manifest/digest-invalid: assembled manifest digest did not validate');
  }
  if (validation.gateStatus !== 'blocked' || manifest.releaseGate.status !== 'blocked' || validation.releaseReady !== false) {
    throw new Error('real-source-manifest/unexpected-release-state: this source-only manifest must remain blocked and not release-ready');
  }
  const blockCodes = [...new Set(manifest.releaseGate.blocks.map((block) => block.code))].sort(compareStrings);
  for (const requiredCode of ['artifact_missing', 'signing_state_unknown']) {
    if (!blockCodes.includes(requiredCode)) {
      throw new Error(`real-source-manifest/missing-expected-block: gate did not report ${requiredCode}`);
    }
  }

  const totalBytes = sourceSelection.files.reduce((sum, file) => sum + file.size, 0);
  return {
    schema: SOURCE_MANIFEST_EVIDENCE_SCHEMA,
    kind: SOURCE_MANIFEST_EVIDENCE_KIND,
    title: SOURCE_MANIFEST_EVIDENCE_TITLE,
    task: SOURCE_MANIFEST_EVIDENCE_TASK,
    generatedAt: manifest.assembledAt,
    evidenceLabel: 'BUILT · REAL_CHECKOUT_HASHED · BLOCKED — not release-ready',
    manifest,
    validation,
    summary: {
      manifestSchema: manifest.schema,
      manifestDigest: manifest.digest,
      recomputedDigest: validation.recomputedDigest,
      digestValid: validation.digestValid,
      valid: validation.valid,
      gateStatus: validation.gateStatus,
      releaseReady: validation.releaseReady,
      errors: validation.summary.errors,
      pending: validation.summary.pending,
      info: validation.summary.info,
      blockCodes,
    },
    helpSource,
    sourceSelection: {
      trackedOnly: true,
      untrackedExcluded: true,
      excludedPrefixes: [...SOURCE_EXCLUDED_PREFIXES],
      trackedPathCount: sourceSelection.trackedPathCount,
      excludedTrackedFileCounts: sourceSelection.excluded,
      includedFileCount: sourceSelection.files.length,
      includedTotalBytes: totalBytes,
      skippedNonRegular: sourceSelection.skipped,
    },
    effectiveFlagsBasis: {
      source: 'apps/local-runtime/src/app.js v7ReadinessFlags() source-checkout default; SHALL_* enabling env guards verified unset',
      flagIds: effective.flagIds,
      envGuardsChecked: [...READINESS_FLAG_ENV_GUARDS],
      envOverridesSet: [],
      liveRuntimeObserved: false,
    },
    channel: {
      value: channelValue,
      basis: channelWasExplicit ? 'explicit --channel' : 'branch-default',
    },
    limits: [...EVIDENCE_LIMITS],
  };
}

/**
 * Build and atomically write the evidence JSON. `out` is relative to `root`
 * unless absolute; the default is the canonical reports/evidence file.
 */
export function writeSourceManifestEvidence({
  root = REPO_ROOT,
  out = null,
  now = new Date(),
  channel = null,
} = {}) {
  const rootAbs = resolve(root);
  const outAbs = out === null || out === undefined
    ? join(rootAbs, ...DEFAULT_EVIDENCE_PATH.split('/'))
    : (isAbsolute(out) ? out : resolve(rootAbs, out));
  const relativeOut = relative(rootAbs, outAbs);
  const evidenceReference = relativeOut.length > 0 && !relativeOut.startsWith('..') && !isAbsolute(relativeOut)
    ? relativeOut.split(sep).join('/')
    : `external:${basename(outAbs)}`;
  const evidence = buildSourceManifestEvidence({ root: rootAbs, now, channel, evidenceReference });
  mkdirSync(dirname(outAbs), { recursive: true });
  const temporaryPath = `${outAbs}.tmp-${process.pid}`;
  writeFileSync(temporaryPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  renameSync(temporaryPath, outAbs);
  return { evidence, outPath: outAbs, evidenceReference };
}

const USAGE = [
  'Usage: node scripts/build-source-manifest-evidence.mjs [options]',
  '',
  '  --root <dir>                 checkout to read (default: this script repo root)',
  `  --out <path>                 evidence output (default: ${DEFAULT_EVIDENCE_PATH}; relative to --root)`,
  '  --now <zone-qualified ISO>   injected assembly timestamp (default: current time)',
  '  --channel <stable|development> explicit channel (default: branch-based)',
  '  --help                       show this help',
  '',
].join('\n');

function parseArgs(argv) {
  const options = { root: REPO_ROOT, out: null, now: undefined, channel: undefined, help: false };
  const takeValue = (name, index) => {
    if (index + 1 >= argv.length) throw new Error(`${name} requires a value`);
    return argv[index + 1];
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      options.root = takeValue(arg, index);
      index += 1;
    } else if (arg === '--out') {
      options.out = takeValue(arg, index);
      index += 1;
    } else if (arg === '--now') {
      options.now = takeValue(arg, index);
      index += 1;
    } else if (arg === '--channel') {
      options.channel = takeValue(arg, index);
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`unknown option: ${arg}`);
    }
  }
  return options;
}

function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(USAGE);
      return;
    }
    const result = writeSourceManifestEvidence({
      root: options.root,
      out: options.out,
      now: options.now,
      channel: options.channel,
    });
    process.stdout.write(`${JSON.stringify({
      evidence: result.evidenceReference,
      manifestDigest: result.evidence.manifest.digest,
      gateStatus: result.evidence.validation.gateStatus,
      releaseReady: result.evidence.validation.releaseReady,
      digestValid: result.evidence.validation.digestValid,
      blocks: result.evidence.manifest.releaseGate.blocks.length,
    })}\n`);
  } catch (error) {
    process.stderr.write(`source-manifest-evidence: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  main();
}
