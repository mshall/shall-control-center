/**
 * V7.1 P1-08 — pure deterministic guided workspace onboarding discovery.
 *
 * Turns an explicit, caller-supplied authorization scope plus already-read
 * folder descriptors into a guided onboarding proposal. It NEVER touches a
 * filesystem, network, child process, timer, randomness or ambient clock.
 * Only `node:crypto` is imported, for the canonical digest.
 *
 * Hard boundaries:
 *   - Discovery scope is `authorizedFolderIds` only. Restricted folder and
 *     project ids always win. Unauthorized descriptors are dropped BEFORE any
 *     validation; only opaque counters survive. No name, path, dependency,
 *     command or role from an excluded descriptor can be observed.
 *   - Descriptor paths must be workspace-relative labels (no absolute path,
 *     home-relative path, drive letter, URL scheme or `..` segment). Paths in
 *     the result are only those sanitized labels.
 *   - File contents are parsed for a strict allowlist (manifest name, safe
 *     dependency name + safe version spec, test/build script NAMES, workspace
 *     globs). Raw content, descriptions, authors, URLs, script bodies and
 *     unparseable values are never copied into the result. Package-manager
 *     command strings are synthesized from an allowlisted manager + script
 *     name, not copied from the manifest.
 *   - Nothing is executed. Every discovered test/build command is a descriptor
 *     with `executed: false`, `approved: false`, `requiresOwnerReview: true`
 *     and a pointer to the explicit owner approval confirmation step. The
 *     module also exposes `executesScripts: false` and read-only effect flags.
 *   - Unknowns and weak inferences are explicit. They are surfaced as
 *     `unknowns[]`, `lowConfidenceFindings[]`, missing capabilities and risks,
 *     and always paired with a user confirmation step. No stack, framework,
 *     package manager or command is invented without flagged evidence.
 *   - Repository boundaries come only from explicit descriptor facts or
 *     `.git` marker descriptors. Nested repositories are reported, never
 *     traversed or merged by this module.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P1-08
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md V7-C3-01..04
 *   docs/guides/PROJECT_ONBOARDING.md
 *
 * Import:
 *   import { buildOnboardingDiscovery } from '@shall/shall-product/src/onboardingDiscovery.js';
 */

import { createHash } from 'node:crypto';

export const ONBOARDING_DISCOVERY_SCHEMA = 'shall.onboardingDiscovery.v1';
export const ONBOARDING_DISCOVERY_VERSION = 1;

export const ONBOARDING_CONFIDENCE_LEVELS = Object.freeze(['high', 'medium', 'low', 'unknown']);

export const ONBOARDING_CONFIDENCE_RANK = Object.freeze({ unknown: 0, low: 1, medium: 2, high: 3 });

export const ONBOARDING_DISCOVERY_EFFECTS = Object.freeze({
  readOnly: true,
  executesScripts: false,
  executesCommands: false,
  filesWritten: false,
  networkAccessed: false,
  userConfirmed: false,
});

export const ONBOARDING_OWNER_REVIEW = Object.freeze({
  required: true,
  requiredBefore: 'running_any_discovered_script_or_command',
  confirmationStepId: 'approve_discovered_script_execution',
  automaticExecutionAllowed: false,
});

export const ONBOARDING_CONFIRMATION_STEP_IDS = Object.freeze([
  'confirm_authorized_scope',
  'confirm_stack_assumptions',
  'confirm_repository_boundaries',
  'confirm_dependency_graph',
  'confirm_test_and_build_commands',
  'approve_discovered_script_execution',
]);

export const ONBOARDING_TEAM_ROLE_IDS = Object.freeze([
  'owner',
  'tech_lead',
  'frontend_engineer',
  'backend_engineer',
  'qa_engineer',
  'build_release_engineer',
  'security_reviewer',
  'repository_maintainer',
]);

export class OnboardingDiscoveryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OnboardingDiscoveryError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new OnboardingDiscoveryError(code, message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values) {
  return [...new Set(values)].sort(cmpStr);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const parts = Object.keys(value).sort(cmpStr).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function addSet(map, key, value) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(value);
}

function maxConfidence(values, fallback = 'unknown') {
  let best = fallback;
  for (const value of values) {
    if ((ONBOARDING_CONFIDENCE_RANK[value] ?? -1) > ONBOARDING_CONFIDENCE_RANK[best]) best = value;
  }
  return best;
}

function pathDepth(path) {
  return path === '.' ? 0 : path.split('/').length;
}

function pathInside(child, parent) {
  if (parent === '.') return true;
  return child === parent || child.startsWith(`${parent}/`);
}

function pathStrictlyInside(child, parent) {
  if (child === parent) return false;
  return parent === '.' ? child !== '.' : child.startsWith(`${parent}/`);
}

function parentRelativePath(child, parent) {
  return parent === '.' ? child : child.slice(parent.length + 1);
}

function basenameOf(path) {
  const parts = path.split('/');
  return parts[parts.length - 1];
}

function lowerBasenameOf(path) {
  return basenameOf(path).toLowerCase();
}

function extensionOf(path) {
  const base = lowerBasenameOf(path);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot);
}

/** Workspace-relative or root path only; rejects without echoing the raw value. */
function normalizeRelativePath(value, { allowRoot, code, label }) {
  if (typeof value !== 'string') fail(code, `${label} must be a workspace-relative string path`);
  let path = value.trim().replace(/\\/g, '/');
  if (path === '' || path === '.') {
    if (allowRoot) return '.';
    fail(code, `${label} must name a file below its folder`);
  }
  if (
    path.startsWith('/')
    || path.startsWith('~')
    || /^[A-Za-z]:/.test(path)
    || path.includes(':')
    || path.includes('\0')
    || /[\u0000-\u001f]/.test(path)
  ) {
    fail(code, `${label} must be a workspace-relative path without an absolute/URL prefix`);
  }
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      fail(code, `${label} must not contain empty, current or parent path segments`);
    }
  }
  while (segments.length > 1 && segments[segments.length - 1].trim() === '') segments.pop();
  path = segments.join('/');
  if (path === '' || path === '.') fail(code, `${label} must be a non-empty workspace-relative path`);
  return path;
}

/* ───────────────────────────── scope + authorization ───────────────────────── */

function readIdList(value, code, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(code, `${label} must be an array of non-empty string ids`);
  const out = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      fail(code, `${label} must contain non-empty string ids`);
    }
    out.add(item.trim());
  }
  return [...out].sort(cmpStr);
}

function normalizeScope(scope) {
  if (!isRecord(scope)) fail('missing_scope', 'scope with authorizedFolderIds is required');
  const authorizedFolderIds = readIdList(scope.authorizedFolderIds, 'invalid_scope', 'authorizedFolderIds');
  if (authorizedFolderIds.length === 0) {
    fail('empty_scope', 'at least one authorized folder id is required');
  }
  const authorizedProjectIds = readIdList(scope.authorizedProjectIds, 'invalid_scope', 'authorizedProjectIds');
  const restrictedFolderIds = readIdList(scope.restrictedFolderIds, 'invalid_scope', 'restrictedFolderIds');
  const restrictedProjectIds = readIdList(scope.restrictedProjectIds, 'invalid_scope', 'restrictedProjectIds');
  const restrictedFolderSet = new Set(restrictedFolderIds);
  const restrictedProjectSet = new Set(restrictedProjectIds);
  // Restricted ids are never echoed back as authorized ids, even when a caller
  // accidentally supplied the same id in both lists.
  const echoAuthorizedProjectIds = authorizedProjectIds.filter((id) => !restrictedProjectSet.has(id));
  return {
    authorizedFolderIds,
    authorizedProjectIds,
    restrictedFolderIds,
    restrictedProjectIds,
    echoAuthorizedProjectIds,
    authorizedFolderSet: new Set(authorizedFolderIds),
    authorizedProjectSet: new Set(authorizedProjectIds),
    restrictedFolderSet,
    restrictedProjectSet,
  };
}

/** Pure structural check over the minimal scope fields; no validation of payload. */
function folderIsAuthorized(raw, auth) {
  if (!isRecord(raw)) return false;
  if (typeof raw.id !== 'string') return false;
  const id = raw.id.trim();
  if (id === '' || !auth.authorizedFolderSet.has(id)) return false;
  if (auth.restrictedFolderSet.has(id)) return false;
  if (raw.projectId !== undefined && raw.projectId !== null) {
    if (typeof raw.projectId !== 'string' || raw.projectId.trim() === '') return false;
    const projectId = raw.projectId.trim();
    if (auth.restrictedProjectSet.has(projectId)) return false;
    if (auth.authorizedProjectSet.size > 0 && !auth.authorizedProjectSet.has(projectId)) return false;
  }
  return true;
}

/** File-level exclusions are checked before path/content validation. */
function fileIsExcluded(raw, auth) {
  if (!isRecord(raw)) return false;
  if (raw.restricted === true) return true;
  if (raw.projectId !== undefined && raw.projectId !== null) {
    if (typeof raw.projectId !== 'string' || raw.projectId.trim() === '') return true;
    const projectId = raw.projectId.trim();
    if (auth.restrictedProjectSet.has(projectId)) return true;
    if (auth.authorizedProjectSet.size > 0 && !auth.authorizedProjectSet.has(projectId)) return true;
  }
  return false;
}

/* ───────────────────────────── detection catalogs ─────────────────────────── */

const JS_MANAGERS = Object.freeze(['npm', 'pnpm', 'yarn', 'bun']);

const LOCKFILE_MANAGERS = Object.freeze({
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lockb': 'bun',
  'bun.lock': 'bun',
});

const LANGUAGE_BY_EXTENSION = Object.freeze({
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.rb': 'ruby',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.cs': 'csharp',
  '.php': 'php',
  '.swift': 'swift',
  '.vue': 'javascript',
  '.svelte': 'javascript',
  '.astro': 'javascript',
  '.scala': 'scala',
  '.lua': 'lua',
});

const SOURCE_HINT_EXTENSIONS = new Set(['.jsx', '.tsx', '.js', '.ts', '.vue', '.svelte', '.py', '.astro']);

const FRAMEWORK_BY_DEPENDENCY = Object.freeze({
  npm: Object.freeze({
    react: 'react',
    'react-dom': 'react',
    next: 'nextjs',
    vue: 'vue',
    nuxt: 'nuxt',
    svelte: 'svelte',
    '@sveltejs/kit': 'svelte',
    '@angular/core': 'angular',
    astro: 'astro',
    '@remix-run/react': 'remix',
    'react-native': 'react_native',
    electron: 'electron',
    express: 'express',
    fastify: 'fastify',
    koa: 'koa',
    '@nestjs/core': 'nestjs',
  }),
  python: Object.freeze({
    django: 'django',
    flask: 'flask',
    fastapi: 'fastapi',
  }),
});

const FRAMEWORK_SOURCE_EXTENSIONS = Object.freeze({
  react: ['.jsx', '.tsx'],
  nextjs: ['.jsx', '.tsx', '.js', '.ts'],
  vue: ['.vue'],
  nuxt: ['.vue', '.ts'],
  svelte: ['.svelte'],
  angular: ['.ts'],
  astro: ['.astro'],
  remix: ['.jsx', '.tsx'],
  react_native: ['.jsx', '.tsx', '.js', '.ts'],
  electron: ['.js', '.ts'],
  express: ['.js', '.ts'],
  fastify: ['.js', '.ts'],
  koa: ['.js', '.ts'],
  nestjs: ['.ts', '.js'],
  django: ['.py'],
  flask: ['.py'],
  fastapi: ['.py'],
});

const TEST_RUNNER_BY_DEPENDENCY = Object.freeze({
  npm: Object.freeze({
    jest: 'jest',
    '@jest/globals': 'jest',
    vitest: 'vitest',
    mocha: 'mocha',
    ava: 'ava',
    tap: 'tap',
    jasmine: 'jasmine',
    '@playwright/test': 'playwright',
    cypress: 'cypress',
    karma: 'karma',
  }),
  python: Object.freeze({
    pytest: 'pytest',
  }),
});

const PACKAGE_DEP_SECTIONS = Object.freeze([
  ['dependencies', 'runtime'],
  ['devDependencies', 'development'],
  ['peerDependencies', 'peer'],
  ['optionalDependencies', 'optional'],
]);

const SCOPE_RANK = Object.freeze({ runtime: 0, development: 1, peer: 2, optional: 3 });

const FRONTEND_FRAMEWORKS = new Set([
  'react', 'nextjs', 'vue', 'nuxt', 'svelte', 'angular', 'astro', 'remix', 'react_native', 'electron',
]);

const BACKEND_FRAMEWORKS = new Set(['express', 'fastify', 'koa', 'nestjs', 'django', 'flask', 'fastapi']);

const MAX_MANIFEST_CHARS = 1_000_000;

function languageState(analysis, id) {
  if (!analysis.languages.has(id)) {
    analysis.languages.set(id, { manifest: new Set(), source: new Set(), sourceFileCount: 0 });
  }
  return analysis.languages.get(id);
}

function addLanguageManifest(analysis, id, evidence) {
  languageState(analysis, id).manifest.add(evidence);
}

function addLanguageSource(analysis, id, workspacePath) {
  const state = languageState(analysis, id);
  state.source.add(workspacePath);
  state.sourceFileCount += 1;
}

function noteDependencySignals(analysis, ecosystem, dependencyName, manifestPath, hints) {
  const lower = dependencyName.toLowerCase();
  const frameworkId = FRAMEWORK_BY_DEPENDENCY[ecosystem]?.[lower];
  if (frameworkId) {
    addSet(analysis.frameworks, frameworkId, `${manifestPath}#dependency:${lower}`);
    for (const ext of FRAMEWORK_SOURCE_EXTENSIONS[frameworkId] ?? []) {
      for (const sourcePath of (hints.get(ext) ?? []).slice(0, 4)) {
        addSet(analysis.frameworks, frameworkId, `${sourcePath}#source`);
      }
    }
  }
  const runnerId = TEST_RUNNER_BY_DEPENDENCY[ecosystem]?.[lower];
  if (runnerId) addSet(analysis.testRunners, runnerId, `${manifestPath}#dependency:${lower}`);
}

function frameworkConfigForBasename(base) {
  if (base === 'manage.py') return 'django';
  if (/^next\.config\.[a-z0-9]+$/.test(base)) return 'nextjs';
  if (/^nuxt\.config\.[a-z0-9]+$/.test(base)) return 'nuxt';
  if (/^svelte\.config\.[a-z0-9]+$/.test(base)) return 'svelte';
  if (/^astro\.config\.[a-z0-9]+$/.test(base)) return 'astro';
  if (base === 'angular.json') return 'angular';
  return null;
}

function testRunnerConfigForBasename(base) {
  if (base === 'pytest.ini' || base === 'conftest.py') return 'pytest';
  if (/^jest\.config\.[a-z0-9]+$/.test(base)) return 'jest';
  if (/^vitest\.config\.[a-z0-9]+$/.test(base)) return 'vitest';
  if (/^playwright\.config\.[a-z0-9]+$/.test(base)) return 'playwright';
  if (/^cypress\.config\.[a-z0-9]+$/.test(base)) return 'cypress';
  if (/^karma\.conf\.[a-z0-9]+$/.test(base)) return 'karma';
  return null;
}

function isTestFilePath(relativePath) {
  const lower = relativePath.toLowerCase();
  if (/(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(lower)) return true;
  if (/(?:^|\/)__tests__\/[^/]+\.[cm]?[jt]sx?$/.test(lower)) return true;
  return /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/.test(lower);
}

function isRequirementsFile(base) {
  return /^requirements(?:[-_.][a-z0-9._-]+)?\.txt$/.test(base);
}

const PY_MANIFEST_PRIORITY = ['pyproject.toml', 'pipfile', 'setup.cfg', 'setup.py'];

/* ───────────────────────────── manifest parsing helpers ───────────────────── */

const SAFE_NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SAFE_PY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SAFE_VERSION_SPEC = /^(?:workspace:(?:\*|[\^~]|[\^~]?[vV]?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?)|[\^~]?[vV]?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?|\*|latest|next)$/;
const SAFE_SCRIPT_NAME = /^[A-Za-z0-9:_-]{1,80}$/;

// Defence-in-depth for allowlisted identifiers: a value that looks like a
// credential is never copied out even when it happens to match a name grammar.
const SECRET_LIKE_VALUE = /(?:gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{20,})/;

function looksLikeSecret(value) {
  return typeof value === 'string' && SECRET_LIKE_VALUE.test(value);
}

function isSafeNpmPackageName(value) {
  return typeof value === 'string' && value.length <= 214 && SAFE_NPM_NAME.test(value) && !looksLikeSecret(value);
}

function isSafePyPackageName(value) {
  return typeof value === 'string' && SAFE_PY_NAME.test(value) && !looksLikeSecret(value);
}

function isSafeVersionSpec(value) {
  return typeof value === 'string' && value.length <= 100 && SAFE_VERSION_SPEC.test(value) && !looksLikeSecret(value);
}

function normalizeDependencyName(name, ecosystem) {
  const trimmed = name.trim();
  return ecosystem === 'python' ? trimmed.toLowerCase().replace(/[-_.]+/g, '-') : trimmed.toLowerCase();
}

function safeWorkspaceGlob(value) {
  if (typeof value !== 'string') return null;
  const glob = value.trim();
  if (glob === '' || glob.length > 160) return null;
  if (looksLikeSecret(glob)) return null;
  const body = glob.startsWith('!') ? glob.slice(1) : glob;
  if (body === '' || !/^[A-Za-z0-9_@.*\/\[\]-]+$/.test(body)) return null;
  if (body.startsWith('/') || body.split('/').includes('..')) return null;
  return glob;
}

function parseJsonObject(content) {
  if (typeof content !== 'string' || content.length > MAX_MANIFEST_CHARS) return null;
  try {
    const parsed = JSON.parse(content);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizePackageJson(raw, manifestPath, stats) {
  let name = null;
  if (raw.name !== undefined && raw.name !== null) {
    const candidate = typeof raw.name === 'string' ? raw.name.trim() : null;
    if (candidate !== null && isSafeNpmPackageName(candidate)) name = candidate;
    else stats.omittedUnsafeFieldsCount += 1;
  }

  const dependencies = [];
  for (const [section, scope] of PACKAGE_DEP_SECTIONS) {
    const entries = raw[section];
    if (!isRecord(entries)) continue;
    for (const key of Object.keys(entries).sort(cmpStr)) {
      const depName = typeof key === 'string' ? key.trim() : '';
      if (!isSafeNpmPackageName(depName)) {
        stats.omittedUnsafeFieldsCount += 1;
        continue;
      }
      const rawVersion = entries[key];
      const versionCandidate = typeof rawVersion === 'string' ? rawVersion.trim() : null;
      let version = null;
      if (versionCandidate !== null && isSafeVersionSpec(versionCandidate)) version = versionCandidate;
      else stats.omittedUnsafeFieldsCount += 1;
      dependencies.push({ name: depName, version, scope, declaredIn: manifestPath });
    }
  }

  const scripts = { test: [], build: [] };
  if (isRecord(raw.scripts)) {
    for (const key of Object.keys(raw.scripts).sort(cmpStr)) {
      let kind = null;
      if (/^test(?:$|[:._-])/i.test(key)) kind = 'test';
      else if (/^build(?:$|[:._-])/i.test(key)) kind = 'build';
      if (kind === null) continue;
      if (!SAFE_SCRIPT_NAME.test(key) || looksLikeSecret(key) || typeof raw.scripts[key] !== 'string') {
        stats.omittedUnsafeFieldsCount += 1;
        continue;
      }
      scripts[kind].push(key);
    }
  }

  const workspaceGlobs = [];
  let workspaces = raw.workspaces;
  if (isRecord(workspaces)) workspaces = workspaces.packages;
  if (Array.isArray(workspaces)) {
    for (const item of workspaces) {
      const glob = safeWorkspaceGlob(item);
      if (glob === null) stats.omittedUnsafeFieldsCount += 1;
      else if (!workspaceGlobs.includes(glob)) workspaceGlobs.push(glob);
    }
  }
  workspaceGlobs.sort(cmpStr);

  return {
    name,
    dependencies,
    scripts,
    workspaceGlobs,
    packageManagerField: typeof raw.packageManager === 'string' ? raw.packageManager : null,
  };
}

function stripTomlComment(line) {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote !== null) {
      if (char === quote && line[index - 1] !== '\\') quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '#') {
      return line.slice(0, index);
    }
  }
  return line;
}

function readTomlStringArray(lines, startIndex) {
  let depth = 0;
  let text = '';
  let index = startIndex;
  for (; index < lines.length; index += 1) {
    let line = stripTomlComment(lines[index]);
    if (index === startIndex) {
      const equals = line.indexOf('=');
      if (equals >= 0) line = line.slice(equals + 1);
    }
    text += `${line}\n`;
    for (const char of line) {
      if (char === '[') depth += 1;
      else if (char === ']') depth -= 1;
    }
    if (depth <= 0) {
      index += 1;
      break;
    }
  }
  const values = [];
  const stringPattern = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let match;
  while ((match = stringPattern.exec(text)) !== null) {
    values.push(match[1] !== undefined ? match[1].replace(/\\"/g, '"') : match[2]);
  }
  return { values, nextIndex: index };
}

function pyDependencyFromSpec(spec, scope, declaredIn) {
  if (typeof spec !== 'string') return null;
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
  if (!match) return null;
  const name = match[1];
  if (!isSafePyPackageName(name) || name.toLowerCase() === 'python') return null;
  return { name, version: null, scope, declaredIn };
}

function parsePyproject(content, manifestPath) {
  const out = { name: null, dependencies: [], pytestConfigured: false, buildSystem: false, recognized: false };
  const lines = content.split(/\r?\n/);
  let section = '';
  let index = 0;
  const pushSpecs = (specs, scope) => {
    for (const spec of specs) {
      const dep = pyDependencyFromSpec(spec, scope, manifestPath);
      if (dep) out.dependencies.push(dep);
    }
  };

  while (index < lines.length) {
    const line = stripTomlComment(lines[index]).trim();
    if (line === '') {
      index += 1;
      continue;
    }
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase();
      out.recognized = true;
      index += 1;
      continue;
    }
    if (section === 'project') {
      const nameMatch = /^name\s*=\s*["']([^"']+)["']\s*$/.exec(line);
      if (nameMatch) {
        const candidate = nameMatch[1].trim();
        if (isSafePyPackageName(candidate)) out.name = candidate;
        out.recognized = true;
      }
      if (/^dependencies\s*=\s*\[/.test(line)) {
        const array = readTomlStringArray(lines, index);
        pushSpecs(array.values, 'runtime');
        index = array.nextIndex;
        continue;
      }
    } else if (section === 'project.optional-dependencies') {
      if (/^[A-Za-z0-9_.-]+\s*=\s*\[/.test(line)) {
        const array = readTomlStringArray(lines, index);
        pushSpecs(array.values, 'optional');
        index = array.nextIndex;
        continue;
      }
    } else if (section === 'build-system') {
      out.buildSystem = true;
      out.recognized = true;
    } else if (section === 'tool.pytest.ini_options') {
      out.pytestConfigured = true;
      out.recognized = true;
    } else if (section === 'tool.poetry') {
      const nameMatch = /^name\s*=\s*["']([^"']+)["']\s*$/.exec(line);
      if (nameMatch && out.name === null) {
        const candidate = nameMatch[1].trim();
        if (isSafePyPackageName(candidate)) out.name = candidate;
      }
      out.recognized = true;
    } else if (section === 'tool.poetry.dependencies') {
      const depMatch = /^["']?([A-Za-z0-9_.-]+)["']?\s*=/.exec(line);
      if (depMatch && depMatch[1].toLowerCase() !== 'python' && isSafePyPackageName(depMatch[1])) {
        out.dependencies.push({
          name: depMatch[1].toLowerCase(),
          version: null,
          scope: 'runtime',
          declaredIn: manifestPath,
        });
      }
    } else if (section === 'tool.poetry.dev-dependencies' || /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(section)) {
      const depMatch = /^["']?([A-Za-z0-9_.-]+)["']?\s*=/.exec(line);
      if (depMatch && isSafePyPackageName(depMatch[1])) {
        out.dependencies.push({
          name: depMatch[1].toLowerCase(),
          version: null,
          scope: 'development',
          declaredIn: manifestPath,
        });
      }
    }
    index += 1;
  }
  return out;
}

function parseRequirements(content, manifestPath, development) {
  const dependencies = [];
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('-')) continue;
    if (/^(?:git\+|https?:|file:|ssh:)/i.test(trimmed)) continue;
    const dep = pyDependencyFromSpec(trimmed, development ? 'development' : 'runtime', manifestPath);
    if (dep) dependencies.push(dep);
  }
  return dependencies;
}

function parsePipfile(content, manifestPath) {
  const dependencies = [];
  let section = '';
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase();
      continue;
    }
    if (section !== 'packages' && section !== 'dev-packages') continue;
    const match = /^["']?([A-Za-z0-9_.-]+)["']?\s*=/.exec(trimmed);
    if (!match || !isSafePyPackageName(match[1]) || match[1].toLowerCase() === 'python_version') continue;
    dependencies.push({
      name: match[1],
      version: null,
      scope: section === 'dev-packages' ? 'development' : 'runtime',
      declaredIn: manifestPath,
    });
  }
  return dependencies;
}

function parseSetupCfgName(content) {
  let section = '';
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase();
      continue;
    }
    if (section !== 'metadata') continue;
    const nameMatch = /^name\s*=\s*(.+)$/.exec(trimmed);
    if (nameMatch) {
      const candidate = nameMatch[1].trim();
      return isSafePyPackageName(candidate) ? candidate : null;
    }
  }
  return null;
}

function parsePnpmWorkspaceGlobs(content) {
  const globs = [];
  const lines = content.split(/\r?\n/);
  let inPackages = false;
  let baseIndent = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (/^packages\s*:\s*$/.test(trimmed)) {
      inPackages = true;
      baseIndent = line.length - line.trimStart().length;
      continue;
    }
    if (!inPackages) continue;
    const indent = line.length - line.trimStart().length;
    const listMatch = indent >= baseIndent ? /^\s*-\s*(.+?)\s*(?:#.*)?$/.exec(line) : null;
    if (listMatch) {
      // YAML allows a sequence at the key's indent or indented beneath it.
      let value = listMatch[1].trim();
      if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
        value = value.slice(1, -1);
      }
      const glob = safeWorkspaceGlob(value);
      if (glob !== null && !globs.includes(glob)) globs.push(glob);
    } else if (indent <= baseIndent) {
      inPackages = false;
    }
  }
  globs.sort(cmpStr);
  return globs;
}

/* ───────────────────────────── folder normalization ───────────────────────── */

function readDeclaredBoundary(raw) {
  let declared = null;
  if (raw.boundary !== undefined && raw.boundary !== null) {
    if (typeof raw.boundary !== 'string') fail('invalid_boundary', 'folder boundary must be a string');
    const normalized = raw.boundary.trim().toLowerCase().replace(/[-\s]+/g, '_');
    if (['repository', 'repo', 'repository_root', 'nested_repository'].includes(normalized)) declared = true;
    else if (['folder', 'subfolder', 'directory', 'workspace', 'not_repository'].includes(normalized)) declared = false;
    else fail('invalid_boundary', 'folder boundary is not a recognized value');
  }
  if (raw.repositoryRoot !== undefined && raw.repositoryRoot !== null) {
    if (typeof raw.repositoryRoot !== 'boolean') fail('invalid_boundary', 'repositoryRoot must be a boolean');
    if (declared !== null && declared !== raw.repositoryRoot) {
      fail('conflicting_boundary', 'repositoryRoot conflicts with boundary');
    }
    declared = raw.repositoryRoot;
  }
  return declared;
}

function normalizeFolder(raw, auth, stats) {
  const id = raw.id.trim();
  const path = normalizeRelativePath(raw.path, {
    allowRoot: true,
    code: 'invalid_folder_path',
    label: 'folder path',
  });
  let projectId = null;
  if (raw.projectId !== undefined && raw.projectId !== null) {
    if (typeof raw.projectId !== 'string' || raw.projectId.trim() === '') {
      fail('invalid_project_id', 'folder projectId must be a non-empty string');
    }
    projectId = raw.projectId.trim();
  }
  const declaredBoundary = readDeclaredBoundary(raw);
  if (raw.files !== undefined && raw.files !== null && !Array.isArray(raw.files)) {
    fail('invalid_files', 'folder files must be an array');
  }
  const rawFiles = raw.files ?? [];
  const fileMap = new Map();
  for (const rawFile of rawFiles) {
    if (fileIsExcluded(rawFile, auth)) {
      stats.excludedFileCount += 1;
      continue;
    }
    if (!isRecord(rawFile)) fail('invalid_file_descriptor', 'folder files must be descriptor objects');
    const filePath = normalizeRelativePath(rawFile.path, {
      allowRoot: false,
      code: 'invalid_file_path',
      label: 'file path',
    });
    const kind = rawFile.kind === undefined || rawFile.kind === null ? 'file' : rawFile.kind;
    if (kind !== 'file' && kind !== 'directory' && kind !== 'symlink') {
      fail('invalid_file_kind', 'file kind must be file, directory or symlink');
    }
    if (kind === 'symlink') {
      stats.ignoredSymlinkCount += 1;
      continue;
    }
    if (fileMap.has(filePath)) fail('duplicate_file_path', 'duplicate file path in one folder');
    let content = null;
    if (kind === 'file' && rawFile.content !== undefined && rawFile.content !== null) {
      if (typeof rawFile.content !== 'string') fail('invalid_file_content', 'file content must be a string');
      content = rawFile.content;
    }
    fileMap.set(filePath, {
      path: filePath,
      basename: lowerBasenameOf(filePath),
      workspacePath: path === '.' ? filePath : `${path}/${filePath}`,
      kind,
      content,
    });
  }
  const files = [...fileMap.values()].sort((a, b) => cmpStr(a.path, b.path));
  return { id, path, projectId, declaredBoundary, files };
}

/* ───────────────────────────── authoritative discovery ────────────────────── */

function buildRepositoryBoundaries(folders) {
  const roots = [];
  for (const folder of folders) {
    const markers = folder.files.filter((file) => file.path === '.git' || file.path.startsWith('.git/'));
    const evidence = [];
    if (folder.declaredBoundary === true) evidence.push(`${folder.path}#repository_boundary_descriptor`);
    for (const marker of markers) evidence.push(`${marker.workspacePath}#git_marker`);
    if (evidence.length === 0) continue;
    roots.push({
      folder,
      id: `repository:${folder.id}`,
      evidence: sortedUnique(evidence),
    });
  }
  roots.sort((a, b) => cmpStr(a.folder.path, b.folder.path) || cmpStr(a.folder.id, b.folder.id));
  const boundaries = roots.map((root) => {
    const parent = roots
      .filter((candidate) => candidate !== root && pathStrictlyInside(root.folder.path, candidate.folder.path))
      .sort((a, b) => pathDepth(b.folder.path) - pathDepth(a.folder.path) || cmpStr(a.id, b.id))[0] ?? null;
    return {
      id: root.id,
      folderId: root.folder.id,
      path: root.folder.path,
      parentRepositoryId: parent ? parent.id : null,
      nested: parent !== null,
      evidence: [...root.evidence],
      confidence: 'high',
    };
  });
  const byId = new Map(boundaries.map((boundary) => [boundary.id, boundary]));
  const nestedRepositories = boundaries
    .filter((boundary) => boundary.parentRepositoryId !== null)
    .map((boundary) => {
      const parent = byId.get(boundary.parentRepositoryId);
      return {
        id: boundary.id,
        folderId: boundary.folderId,
        path: boundary.path,
        parentRepositoryId: boundary.parentRepositoryId,
        parentPath: parent.path,
        relativePath: parentRelativePath(boundary.path, parent.path),
        evidence: [...boundary.evidence],
        confidence: boundary.confidence,
      };
    })
    .sort((a, b) => cmpStr(a.path, b.path));
  return { boundaries, nestedRepositories };
}

function repositoryForPath(path, boundaries) {
  const matches = boundaries
    .filter((boundary) => pathInside(path, boundary.path))
    .sort((a, b) => pathDepth(b.path) - pathDepth(a.path) || cmpStr(a.id, b.id));
  return matches[0]?.id ?? null;
}

function folderAncestorOfPackage(ancestorPath, packagePath) {
  if (ancestorPath === '.') return true;
  return packagePath === ancestorPath || packagePath.startsWith(`${ancestorPath}/`);
}

function dedupeDependencies(dependencies, ecosystem) {
  const seen = new Map();
  for (const dependency of dependencies) {
    const key = `${dependency.scope}|${normalizeDependencyName(dependency.name, ecosystem)}`;
    if (!seen.has(key)) seen.set(key, dependency);
  }
  return sortDependencies([...seen.values()]);
}

function sortDependencies(dependencies) {
  return [...dependencies].sort((a, b) => (
    (SCOPE_RANK[a.scope] ?? 99) - (SCOPE_RANK[b.scope] ?? 99)
    || cmpStr(a.name.toLowerCase(), b.name.toLowerCase())
    || cmpStr(a.declaredIn, b.declaredIn)
  ));
}

/** Analyze only authorized, already-normalized folders. Contents never leave parsing. */
function analyzeFolders(folders, stats) {
  const analysis = {
    languages: new Map(),
    frameworks: new Map(),
    testRunners: new Map(),
    testFiles: [],
    manifestPaths: new Set(),
    parsedManifestPaths: new Set(),
    malformedManifests: new Set(),
    unavailableManifests: new Set(),
    locks: [],
    managerDeclarations: [],
    workspaceRoots: [],
    packages: [],
    stats,
  };

  for (const folder of folders) {
    const hints = new Map();
    for (const file of folder.files) {
      const ext = extensionOf(file.path);
      if (!SOURCE_HINT_EXTENSIONS.has(ext)) continue;
      if (!hints.has(ext)) hints.set(ext, []);
      const list = hints.get(ext);
      if (list.length < 4) list.push(file.workspacePath);
    }

    const npm = { present: false, parsed: null, packageJsonPath: null };
    const py = {
      manifests: [],
      name: null,
      dependencies: [],
      pytestConfigured: false,
      pytestEvidence: [],
      buildSystem: false,
      buildSystemEvidence: null,
    };

    for (const file of folder.files) {
      const base = file.basename;
      const workspacePath = file.workspacePath;
      const isGitMarker = file.path === '.git' || file.path.startsWith('.git/');
      const ext = extensionOf(file.path);

      if (isGitMarker) continue;
      if (file.kind !== 'file') continue;
      const languageId = LANGUAGE_BY_EXTENSION[ext];
      if (languageId) addLanguageSource(analysis, languageId, workspacePath);
      if (isTestFilePath(file.path)) analysis.testFiles.push(workspacePath);

      const frameworkConfig = frameworkConfigForBasename(base);
      if (frameworkConfig) addSet(analysis.frameworks, frameworkConfig, `${workspacePath}#config`);
      const runnerConfig = testRunnerConfigForBasename(base);
      if (runnerConfig) addSet(analysis.testRunners, runnerConfig, `${workspacePath}#config`);
      if (base === 'pytest.ini' || base === 'conftest.py') {
        py.pytestConfigured = true;
        py.pytestEvidence.push(`${workspacePath}#config`);
      }
      if (base === 'tsconfig.json') {
        addLanguageManifest(analysis, 'typescript', `${workspacePath}#config`);
      }

      /* -------- JavaScript ecosystem -------- */
      if (base === 'package.json') {
        npm.present = true;
        npm.packageJsonPath = workspacePath;
        addLanguageManifest(analysis, 'javascript', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        if (file.content === null || file.content.length > MAX_MANIFEST_CHARS) {
          analysis.unavailableManifests.add(workspacePath);
        } else {
          const raw = parseJsonObject(file.content);
          if (raw === null) {
            analysis.malformedManifests.add(workspacePath);
          } else {
            analysis.parsedManifestPaths.add(workspacePath);
            npm.parsed = normalizePackageJson(raw, workspacePath, stats);
            for (const dependency of npm.parsed.dependencies) {
              noteDependencySignals(analysis, 'npm', dependency.name, workspacePath, hints);
              if (dependency.name.toLowerCase() === 'typescript') {
                addLanguageManifest(analysis, 'typescript', `${workspacePath}#dependency:typescript`);
              }
            }
            if (npm.parsed.packageManagerField !== null) {
              const managerMatch = /^([A-Za-z]+)(?:@|$)/.exec(npm.parsed.packageManagerField.trim());
              const manager = managerMatch ? managerMatch[1].toLowerCase() : null;
              if (manager !== null && JS_MANAGERS.includes(manager)) {
                analysis.managerDeclarations.push({
                  manager,
                  folderId: folder.id,
                  folderPath: folder.path,
                  filePath: workspacePath,
                });
              } else {
                stats.omittedUnsafeFieldsCount += 1;
              }
            }
          }
        }
        continue;
      }

      if (Object.prototype.hasOwnProperty.call(LOCKFILE_MANAGERS, base)) {
        addLanguageManifest(analysis, 'javascript', `${workspacePath}#lockfile`);
        analysis.locks.push({
          manager: LOCKFILE_MANAGERS[base],
          folderId: folder.id,
          folderPath: folder.path,
          filePath: workspacePath,
        });
        continue;
      }

      if (base === 'pnpm-workspace.yaml') {
        addLanguageManifest(analysis, 'javascript', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        if (file.content === null || file.content.length > MAX_MANIFEST_CHARS) {
          analysis.unavailableManifests.add(workspacePath);
        } else {
          analysis.parsedManifestPaths.add(workspacePath);
          const globs = parsePnpmWorkspaceGlobs(file.content);
          if (globs.length > 0) {
            analysis.workspaceRoots.push({
              folderId: folder.id,
              path: folder.path,
              manifestPath: workspacePath,
              source: 'pnpm-workspace.yaml:packages',
              globs,
            });
          }
        }
        continue;
      }

      /* -------- Python ecosystem -------- */
      if (base === 'pyproject.toml') {
        addLanguageManifest(analysis, 'python', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        py.manifests.push(workspacePath);
        if (file.content === null || file.content.length > MAX_MANIFEST_CHARS) {
          analysis.unavailableManifests.add(workspacePath);
        } else {
          analysis.parsedManifestPaths.add(workspacePath);
          const parsed = parsePyproject(file.content, workspacePath);
          if (parsed.name !== null && py.name === null) py.name = parsed.name;
          for (const dependency of parsed.dependencies) {
            py.dependencies.push(dependency);
            noteDependencySignals(analysis, 'python', dependency.name, workspacePath, hints);
          }
          if (parsed.pytestConfigured) {
            py.pytestConfigured = true;
            py.pytestEvidence.push(`${workspacePath}#tool.pytest.ini_options`);
            addSet(analysis.testRunners, 'pytest', `${workspacePath}#tool.pytest.ini_options`);
          }
          if (parsed.buildSystem) {
            py.buildSystem = true;
            py.buildSystemEvidence = `${workspacePath}#build-system`;
          }
        }
        continue;
      }

      if (isRequirementsFile(base)) {
        addLanguageManifest(analysis, 'python', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        py.manifests.push(workspacePath);
        if (file.content === null || file.content.length > MAX_MANIFEST_CHARS) {
          analysis.unavailableManifests.add(workspacePath);
        } else {
          analysis.parsedManifestPaths.add(workspacePath);
          const development = /(?:dev|test)/.test(base);
          const deps = parseRequirements(file.content, workspacePath, development);
          for (const dependency of deps) {
            py.dependencies.push(dependency);
            noteDependencySignals(analysis, 'python', dependency.name, workspacePath, hints);
          }
        }
        continue;
      }

      if (base === 'pipfile') {
        addLanguageManifest(analysis, 'python', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        py.manifests.push(workspacePath);
        if (file.content === null || file.content.length > MAX_MANIFEST_CHARS) {
          analysis.unavailableManifests.add(workspacePath);
        } else {
          analysis.parsedManifestPaths.add(workspacePath);
          const deps = parsePipfile(file.content, workspacePath);
          for (const dependency of deps) {
            py.dependencies.push(dependency);
            noteDependencySignals(analysis, 'python', dependency.name, workspacePath, hints);
          }
        }
        continue;
      }

      if (base === 'setup.cfg') {
        addLanguageManifest(analysis, 'python', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        py.manifests.push(workspacePath);
        if (file.content === null || file.content.length > MAX_MANIFEST_CHARS) {
          analysis.unavailableManifests.add(workspacePath);
        } else {
          analysis.parsedManifestPaths.add(workspacePath);
          const name = parseSetupCfgName(file.content);
          if (name !== null && py.name === null) py.name = name;
        }
        continue;
      }

      if (base === 'setup.py') {
        addLanguageManifest(analysis, 'python', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        py.manifests.push(workspacePath);
        if (file.content !== null) analysis.parsedManifestPaths.add(workspacePath);
        continue;
      }

      /* -------- Other language manifests: presence-only, no content copies -------- */
      if (base === 'go.mod') {
        addLanguageManifest(analysis, 'go', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        continue;
      }
      if (base === 'cargo.toml') {
        addLanguageManifest(analysis, 'rust', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        continue;
      }
      if (base === 'gemfile') {
        addLanguageManifest(analysis, 'ruby', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        continue;
      }
      if (base === 'composer.json') {
        addLanguageManifest(analysis, 'php', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
        continue;
      }
      if (base === 'pom.xml' || base === 'build.gradle' || base === 'build.gradle.kts') {
        addLanguageManifest(analysis, 'java', `${workspacePath}#manifest`);
        analysis.manifestPaths.add(workspacePath);
      }
    }

    if (npm.parsed !== null) {
      const dependencies = dedupeDependencies(npm.parsed.dependencies, 'npm');
      analysis.packages.push({
        id: `package:${folder.id}:npm`,
        folderId: folder.id,
        path: folder.path,
        ecosystem: 'npm',
        name: npm.parsed.name,
        manifestPath: npm.packageJsonPath,
        manifestPaths: [npm.packageJsonPath],
        dependencies,
        scripts: {
          test: [...npm.parsed.scripts.test].sort(cmpStr),
          build: [...npm.parsed.scripts.build].sort(cmpStr),
        },
      });
      if (npm.parsed.workspaceGlobs.length > 0) {
        analysis.workspaceRoots.push({
          folderId: folder.id,
          path: folder.path,
          manifestPath: npm.packageJsonPath,
          source: 'package.json:workspaces',
          globs: [...npm.parsed.workspaceGlobs],
        });
      }
    }

    if (py.manifests.length > 0) {
      const manifestPaths = sortedUnique(py.manifests);
      let manifestPath = null;
      for (const wanted of PY_MANIFEST_PRIORITY) {
        manifestPath = manifestPaths.find((candidate) => lowerBasenameOf(candidate) === wanted) ?? manifestPath;
        if (manifestPath !== null) break;
      }
      manifestPath = manifestPath ?? manifestPaths[0];
      analysis.packages.push({
        id: `package:${folder.id}:python`,
        folderId: folder.id,
        path: folder.path,
        ecosystem: 'python',
        name: py.name,
        manifestPath,
        manifestPaths,
        dependencies: dedupeDependencies(py.dependencies, 'python'),
        pytestConfigured: py.pytestConfigured,
        pytestEvidence: sortedUnique(py.pytestEvidence),
        buildSystem: py.buildSystem,
        buildSystemEvidence: py.buildSystemEvidence,
      });
    }
  }

  analysis.packages.sort((a, b) => cmpStr(a.id, b.id));
  analysis.workspaceRoots.sort((a, b) => cmpStr(a.path, b.path) || cmpStr(a.manifestPath, b.manifestPath));
  analysis.testFiles = sortedUnique(analysis.testFiles);
  analysis.manifestPaths = [...analysis.manifestPaths].sort(cmpStr);
  analysis.parsedManifestPaths = [...analysis.parsedManifestPaths].sort(cmpStr);
  analysis.malformedManifests = [...analysis.malformedManifests].sort(cmpStr);
  analysis.unavailableManifests = [...analysis.unavailableManifests].sort(cmpStr);
  return analysis;
}

function resolvePackageManagers(packages, locks, declarations, folderRepository) {
  for (const lock of locks) lock.repositoryId = folderRepository.get(lock.folderId) ?? null;
  for (const declaration of declarations) {
    declaration.repositoryId = folderRepository.get(declaration.folderId) ?? null;
  }
  for (const pkg of packages) {
    if (pkg.ecosystem !== 'npm') {
      pkg.manager = null;
      continue;
    }
    const sameRepoLocks = locks.filter((lock) => lock.repositoryId === pkg.repositoryId);
    const candidateLocks = sameRepoLocks.filter((lock) => folderAncestorOfPackage(lock.folderPath, pkg.path));
    const nearestDepth = candidateLocks.length > 0 ? Math.max(...candidateLocks.map((lock) => pathDepth(lock.folderPath))) : -1;
    const nearestLocks = candidateLocks.filter((lock) => pathDepth(lock.folderPath) === nearestDepth);
    const lockManagers = new Set(nearestLocks.map((lock) => lock.manager));

    const sameRepoDeclarations = declarations.filter((declaration) => declaration.repositoryId === pkg.repositoryId);
    const candidateDeclarations = sameRepoDeclarations.filter((declaration) => folderAncestorOfPackage(declaration.folderPath, pkg.path));
    const nearestDeclarationDepth = candidateDeclarations.length > 0
      ? Math.max(...candidateDeclarations.map((declaration) => pathDepth(declaration.folderPath)))
      : -1;
    const nearestDeclarations = candidateDeclarations.filter((declaration) => pathDepth(declaration.folderPath) === nearestDeclarationDepth);
    const declaredManagers = [...new Set(nearestDeclarations.map((declaration) => declaration.manager))].sort(cmpStr);

    let managerId = null;
    let source = 'unknown';
    let confidence = 'unknown';
    let conflict = false;

    if (declaredManagers.length === 1) {
      managerId = declaredManagers[0];
      source = 'packageManager_field';
      confidence = 'high';
    } else if (declaredManagers.length > 1) {
      source = 'ambiguous_packageManager_field';
      conflict = true;
    }

    if (managerId === null && declaredManagers.length === 0) {
      if (lockManagers.size === 1) {
        managerId = [...lockManagers][0];
        source = 'lockfile';
        confidence = 'high';
      } else if (lockManagers.size > 1) {
        source = 'ambiguous_lockfiles';
        conflict = true;
      }
    } else if (managerId !== null && lockManagers.size > 0) {
      if (lockManagers.size > 1 || !lockManagers.has(managerId)) {
        conflict = true;
        confidence = 'medium';
      }
    }

    pkg.manager = {
      id: managerId,
      source,
      confidence,
      conflict,
      assumedForCommands: managerId === null ? 'npm' : null,
    };
  }

  const managerIds = new Set();
  for (const lock of locks) managerIds.add(lock.manager);
  for (const declaration of declarations) managerIds.add(declaration.manager);
  const detected = [...managerIds].sort(cmpStr).map((id) => ({
    id,
    confidence: 'high',
    evidence: sortedUnique([
      ...locks.filter((lock) => lock.manager === id).map((lock) => `${lock.filePath}#lockfile`),
      ...declarations.filter((declaration) => declaration.manager === id)
        .map((declaration) => `${declaration.filePath}#packageManager`),
    ]),
  }));

  const declaredIds = [...new Set(declarations.map((declaration) => declaration.manager))].sort(cmpStr);
  let selected = null;
  let selectedBasis = null;
  if (detected.length === 1) {
    selected = detected[0].id;
    selectedBasis = 'single_detected_manager';
  } else if (declaredIds.length === 1) {
    selected = declaredIds[0];
    selectedBasis = 'single_declared_manager';
  } else if (detected.length === 0) {
    selectedBasis = 'unknown';
  } else {
    selectedBasis = 'ambiguous';
  }
  const npmPackages = packages.filter((pkg) => pkg.ecosystem === 'npm');
  const assumptionNeeded = npmPackages.some((pkg) => pkg.manager.id === null);
  return {
    detected,
    selected,
    selectedBasis,
    conflict: detected.length > 1,
    assumedDefaultForUnmanagedJavaScript: assumptionNeeded ? 'npm' : null,
  };
}

/* ───────────────────────────── main export ───────────────────────────────── */

/**
 * Build the guided onboarding proposal from authorized folder descriptors.
 *
 * @param {object} input { scope: { authorizedFolderIds, authorizedProjectIds?,
 *   restrictedFolderIds?, restrictedProjectIds? }, folders: [{ id, path, projectId?,
 *   boundary?|repositoryRoot?, files?: [{ path, kind?, content?, restricted?, projectId? }] }] }
 * @returns deeply frozen `shall.onboardingDiscovery.v1` DTO (descriptor-only; nothing executed)
 */
export function buildOnboardingDiscovery(input) {
  if (!isRecord(input)) fail('invalid_input', 'input must be an object');
  const auth = normalizeScope(input.scope);
  const rawFolders = input.folders === undefined || input.folders === null ? [] : input.folders;
  if (!Array.isArray(rawFolders)) fail('invalid_folders', 'input.folders must be an array');

  const stats = {
    excludedFileCount: 0,
    ignoredSymlinkCount: 0,
    omittedUnsafeFieldsCount: 0,
  };
  let excludedFolderCount = 0;
  const folders = [];
  const folderIds = new Set();
  const folderPaths = new Set();
  for (const rawFolder of rawFolders) {
    if (!folderIsAuthorized(rawFolder, auth)) {
      excludedFolderCount += 1;
      continue;
    }
    const folder = normalizeFolder(rawFolder, auth, stats);
    if (folderIds.has(folder.id)) fail('duplicate_folder_id', 'duplicate folder id');
    if (folderPaths.has(folder.path)) fail('duplicate_folder_path', 'duplicate folder path');
    folderIds.add(folder.id);
    folderPaths.add(folder.path);
    folders.push(folder);
  }
  folders.sort((a, b) => cmpStr(a.path, b.path) || cmpStr(a.id, b.id));

  const analysis = analyzeFolders(folders, stats);
  const { boundaries: repositoryBoundaries, nestedRepositories } = buildRepositoryBoundaries(folders);
  const folderRepository = new Map(folders.map((folder) => [folder.id, repositoryForPath(folder.path, repositoryBoundaries)]));

  for (const pkg of analysis.packages) {
    pkg.repositoryId = folderRepository.get(pkg.folderId) ?? null;
  }

  const packageManagers = resolvePackageManagers(
    analysis.packages,
    analysis.locks,
    analysis.managerDeclarations,
    folderRepository,
  );

  /* -------- language / framework / test-runner summaries -------- */
  const languageEntries = [...analysis.languages.entries()].map(([id, state]) => {
    let confidence = 'unknown';
    if (state.manifest.size > 0 && state.sourceFileCount > 0) confidence = 'high';
    else if (state.manifest.size > 0) confidence = 'medium';
    else if (state.sourceFileCount >= 2) confidence = 'medium';
    else if (state.sourceFileCount === 1) confidence = 'low';
    const evidence = sortedUnique([...state.manifest, ...state.source]).slice(0, 10);
    return { id, confidence, sourceFileCount: state.sourceFileCount, evidence };
  }).sort((a, b) => cmpStr(a.id, b.id));

  const frameworkEntries = [...analysis.frameworks.entries()].map(([id, evidenceSet]) => {
    const evidence = [...evidenceSet];
    const hasDependency = evidence.some((entry) => entry.includes('#dependency:'));
    const corroborated = evidence.some((entry) => entry.includes('#config') || entry.includes('#source'));
    let confidence = 'medium';
    if (hasDependency && corroborated) confidence = 'high';
    else if (!hasDependency && !corroborated) confidence = 'unknown';
    return { id, confidence, evidence: sortedUnique(evidence).slice(0, 12) };
  }).sort((a, b) => cmpStr(a.id, b.id));

  const testRunnerEntries = [...analysis.testRunners.entries()].map(([id, evidenceSet]) => {
    const evidence = [...evidenceSet];
    const hasDependency = evidence.some((entry) => entry.includes('#dependency:'));
    const hasConfig = evidence.some((entry) => entry.includes('#config') || entry.includes('#tool.pytest'));
    let confidence = 'medium';
    if (hasDependency && hasConfig) confidence = 'high';
    else if (!hasDependency && !hasConfig) confidence = 'unknown';
    return { id, confidence, evidence: sortedUnique(evidence).slice(0, 12) };
  }).sort((a, b) => cmpStr(a.id, b.id));

  const languageIds = languageEntries.map((entry) => entry.id);
  let primary = 'unknown';
  if (languageIds.length === 1) primary = languageIds[0];
  else if (languageIds.length > 1) {
    primary = languageIds.every((id) => id === 'typescript' || id === 'javascript') && languageIds.includes('typescript')
      ? 'typescript'
      : 'polyglot';
  }
  const stackConfidence = languageEntries.length === 0
    ? 'unknown'
    : maxConfidence(languageEntries.map((entry) => entry.confidence));
  const stack = {
    primary,
    confidence: stackConfidence,
    languages: languageEntries,
    frameworks: frameworkEntries,
    packageManagers,
    testRunners: testRunnerEntries,
  };

  /* -------- internal dependency graph -------- */
  const internalIndex = new Map([['npm', new Map()], ['python', new Map()]]);
  for (const pkg of analysis.packages) {
    if (pkg.name === null) continue;
    const normalized = normalizeDependencyName(pkg.name, pkg.ecosystem);
    const map = internalIndex.get(pkg.ecosystem);
    if (!map.has(normalized)) map.set(normalized, []);
    map.get(normalized).push(pkg);
  }

  const unresolvedInternalDependencies = [];
  const dependsOnEdges = new Map();
  let internalDependencyCount = 0;
  let declaredDependencyCount = 0;
  for (const pkg of analysis.packages) {
    for (const dependency of pkg.dependencies) {
      declaredDependencyCount += 1;
      const matches = (internalIndex.get(pkg.ecosystem).get(normalizeDependencyName(dependency.name, pkg.ecosystem)) ?? [])
        .filter((candidate) => candidate.id !== pkg.id);
      dependency.internal = false;
      dependency.targetPackageId = null;
      if (matches.length === 1) {
        const target = matches[0];
        dependency.internal = true;
        dependency.targetPackageId = target.id;
        internalDependencyCount += 1;
        const edgeId = `edge:depends_on:${pkg.id}->${target.id}`;
        const workspaceProtocol = typeof dependency.version === 'string' && dependency.version.startsWith('workspace:');
        const existing = dependsOnEdges.get(edgeId);
        if (existing) {
          if (!existing.scopes.includes(dependency.scope)) existing.scopes.push(dependency.scope);
          if (workspaceProtocol) {
            existing.confidence = 'high';
            existing.resolution = 'workspace_protocol';
          }
        } else {
          dependsOnEdges.set(edgeId, {
            id: edgeId,
            from: pkg.id,
            to: target.id,
            kind: 'depends_on',
            dependencyName: dependency.name,
            scopes: [dependency.scope],
            source: { path: dependency.declaredIn, field: 'declared_dependency' },
            confidence: workspaceProtocol ? 'high' : 'medium',
            resolution: workspaceProtocol ? 'workspace_protocol' : 'internal_name_match',
          });
        }
      } else if (matches.length > 1) {
        unresolvedInternalDependencies.push({
          fromPackageId: pkg.id,
          dependencyName: dependency.name,
          scope: dependency.scope,
          reason: 'ambiguous_internal_package_name',
          candidatePackageIds: matches.map((match) => match.id).sort(cmpStr),
        });
      }
    }
  }
  for (const edge of dependsOnEdges.values()) edge.scopes.sort((a, b) => (SCOPE_RANK[a] ?? 99) - (SCOPE_RANK[b] ?? 99));

  const graphNodes = [];
  for (const boundary of repositoryBoundaries) {
    graphNodes.push({
      id: boundary.id,
      kind: 'repository',
      label: boundary.path,
      path: boundary.path,
      folderId: boundary.folderId,
      nested: boundary.nested,
      parentRepositoryId: boundary.parentRepositoryId,
    });
  }
  for (const pkg of analysis.packages) {
    graphNodes.push({
      id: pkg.id,
      kind: 'package',
      label: pkg.name ?? pkg.path,
      name: pkg.name,
      path: pkg.path,
      folderId: pkg.folderId,
      repositoryId: pkg.repositoryId,
      ecosystem: pkg.ecosystem,
      manifestPath: pkg.manifestPath,
    });
  }
  graphNodes.sort((a, b) => cmpStr(a.id, b.id));

  const containsEdges = new Map();
  for (const boundary of repositoryBoundaries) {
    if (boundary.parentRepositoryId !== null) {
      const id = `edge:contains:${boundary.parentRepositoryId}->${boundary.id}`;
      containsEdges.set(id, {
        id,
        from: boundary.parentRepositoryId,
        to: boundary.id,
        kind: 'contains',
        source: { path: boundary.path, field: 'nested_repository_boundary' },
        confidence: 'high',
        resolution: 'nested_repository',
      });
    }
  }
  for (const pkg of analysis.packages) {
    if (pkg.repositoryId === null) continue;
    const id = `edge:contains:${pkg.repositoryId}->${pkg.id}`;
    containsEdges.set(id, {
      id,
      from: pkg.repositoryId,
      to: pkg.id,
      kind: 'contains',
      source: { path: pkg.manifestPath, field: 'repository_containment' },
      confidence: 'high',
      resolution: 'repository_contains_package',
    });
  }
  const graphEdges = [...[...containsEdges.values()], ...dependsOnEdges.values()].sort((a, b) => cmpStr(a.id, b.id));
  const dependencyGraph = {
    nodes: graphNodes,
    edges: graphEdges,
    summary: {
      nodeCount: graphNodes.length,
      edgeCount: graphEdges.length,
      repositoryNodeCount: repositoryBoundaries.length,
      packageNodeCount: analysis.packages.length,
      containsEdgeCount: containsEdges.size,
      dependsOnEdgeCount: dependsOnEdges.size,
    },
  };

  /* -------- sanitized packages output -------- */
  for (const pkg of analysis.packages) pkg.dependencies = sortDependencies(pkg.dependencies);
  const packages = analysis.packages.map((pkg) => {
    const out = {
      id: pkg.id,
      folderId: pkg.folderId,
      path: pkg.path,
      ecosystem: pkg.ecosystem,
      name: pkg.name,
      manifestPath: pkg.manifestPath,
      manifestPaths: [...pkg.manifestPaths],
      repositoryId: pkg.repositoryId,
      dependencies: pkg.dependencies.map((dependency) => ({
        name: dependency.name,
        version: dependency.version,
        scope: dependency.scope,
        declaredIn: dependency.declaredIn,
        internal: dependency.internal,
        targetPackageId: dependency.targetPackageId,
      })),
    };
    if (pkg.ecosystem === 'npm') {
      out.manager = {
        id: pkg.manager.id,
        source: pkg.manager.source,
        confidence: pkg.manager.confidence,
        conflict: pkg.manager.conflict,
        assumedForCommands: pkg.manager.assumedForCommands,
      };
      out.scripts = { test: [...pkg.scripts.test], build: [...pkg.scripts.build] };
    } else {
      out.pytestConfigured = pkg.pytestConfigured;
      out.pytestEvidence = [...pkg.pytestEvidence];
      out.buildSystem = pkg.buildSystem;
      out.buildSystemEvidence = pkg.buildSystemEvidence;
    }
    return out;
  });

  /* -------- commands (synthesized descriptors only) -------- */
  const testCommands = [];
  const buildCommands = [];
  const makeNpmCommand = (pkg, kind, scriptName) => {
    const manager = pkg.manager.id ?? 'npm';
    const assumed = pkg.manager.id === null;
    const confidence = assumed ? 'low' : pkg.manager.conflict ? 'medium' : 'high';
    const confidenceBasis = assumed
      ? 'package_manager_assumed_npm'
      : pkg.manager.conflict
        ? 'package_manager_conflict_declared_manager_used'
        : pkg.manager.source;
    const commandText = {
      npm: `npm run ${scriptName}`,
      pnpm: `pnpm run ${scriptName}`,
      yarn: `yarn run ${scriptName}`,
      bun: `bun run ${scriptName}`,
    }[manager];
    return {
      id: `command:${kind}:npm:${pkg.folderId}:${scriptName}`,
      kind,
      ecosystem: 'npm',
      packageId: pkg.id,
      folderId: pkg.folderId,
      cwd: pkg.path,
      runner: `${manager}_script`,
      scriptName,
      command: commandText,
      confidence,
      confidenceBasis,
      discoveredFrom: `${pkg.manifestPath}#scripts.${scriptName}`,
      executed: false,
      approved: false,
      requiresOwnerReview: true,
      confirmationStepId: 'approve_discovered_script_execution',
    };
  };
  for (const pkg of packages) {
    if (pkg.ecosystem === 'npm') {
      for (const scriptName of pkg.scripts.test) testCommands.push(makeNpmCommand(pkg, 'test', scriptName));
      for (const scriptName of pkg.scripts.build) buildCommands.push(makeNpmCommand(pkg, 'build', scriptName));
      continue;
    }
    const pytestDependency = pkg.dependencies.find((dependency) => normalizeDependencyName(dependency.name, 'python') === 'pytest');
    if (pkg.pytestConfigured || pytestDependency) {
      let confidence = 'medium';
      if (pkg.pytestConfigured && pytestDependency) confidence = 'high';
      const discoveredFrom = pkg.pytestConfigured && pkg.pytestEvidence.length > 0
        ? pkg.pytestEvidence[0]
        : `${pytestDependency.declaredIn}#dependency:pytest`;
      testCommands.push({
        id: `command:test:python:${pkg.folderId}:pytest`,
        kind: 'test',
        ecosystem: 'python',
        packageId: pkg.id,
        folderId: pkg.folderId,
        cwd: pkg.path,
        runner: 'pytest',
        scriptName: null,
        command: 'python -m pytest',
        confidence,
        confidenceBasis: pytestDependency ? 'manifest_dependency' : 'manifest_configuration',
        discoveredFrom,
        executed: false,
        approved: false,
        requiresOwnerReview: true,
        confirmationStepId: 'approve_discovered_script_execution',
      });
    }
    if (pkg.buildSystem) {
      const buildDependency = pkg.dependencies.find((dependency) => normalizeDependencyName(dependency.name, 'python') === 'build');
      buildCommands.push({
        id: `command:build:python:${pkg.folderId}:build`,
        kind: 'build',
        ecosystem: 'python',
        packageId: pkg.id,
        folderId: pkg.folderId,
        cwd: pkg.path,
        runner: 'python_build',
        scriptName: null,
        command: 'python -m build',
        confidence: buildDependency ? 'high' : 'medium',
        confidenceBasis: buildDependency ? 'manifest_dependency' : 'manifest_configuration',
        discoveredFrom: pkg.buildSystemEvidence ?? `${pkg.manifestPath}#build-system`,
        executed: false,
        approved: false,
        requiresOwnerReview: true,
        confirmationStepId: 'approve_discovered_script_execution',
      });
    }
  }
  testCommands.sort((a, b) => cmpStr(a.id, b.id));
  buildCommands.sort((a, b) => cmpStr(a.id, b.id));
  const allCommands = [...testCommands, ...buildCommands].sort((a, b) => cmpStr(a.id, b.id));
  const commands = { test: testCommands, build: buildCommands };

  /* -------- capabilities / missing capabilities / risks / unknowns -------- */
  const npmPackages = packages.filter((pkg) => pkg.ecosystem === 'npm');
  const hasBuildConfig = analysis.packages.some((pkg) => pkg.ecosystem === 'python' && pkg.buildSystem);
  const testsConfidence = testCommands.length > 0
    ? maxConfidence(testCommands.map((command) => command.confidence))
    : testRunnerEntries.length > 0
      ? maxConfidence(testRunnerEntries.map((entry) => entry.confidence))
      : analysis.testFiles.length > 0 ? 'low' : 'unknown';
  const buildConfidence = buildCommands.length > 0
    ? maxConfidence(buildCommands.map((command) => command.confidence))
    : hasBuildConfig ? 'medium' : 'unknown';
  const capabilities = {
    stack: { detected: languageEntries.length > 0, confidence: stackConfidence },
    tests: {
      detected: testCommands.length > 0 || analysis.testFiles.length > 0,
      commandDetected: testCommands.length > 0,
      testFilesDetected: analysis.testFiles.length > 0,
      testFilesCount: analysis.testFiles.length,
      testRunnerIds: testRunnerEntries.map((entry) => entry.id),
      confidence: testsConfidence,
      evidence: sortedUnique([
        ...testCommands.map((command) => command.discoveredFrom),
        ...testRunnerEntries.flatMap((entry) => entry.evidence),
        ...analysis.testFiles.slice(0, 6),
      ]).slice(0, 14),
    },
    build: {
      detected: buildCommands.length > 0,
      commandDetected: buildCommands.length > 0,
      buildConfigurationDetected: hasBuildConfig || npmPackages.some((pkg) => pkg.scripts.build.length > 0),
      confidence: buildConfidence,
      evidence: sortedUnique([
        ...buildCommands.map((command) => command.discoveredFrom),
        ...analysis.packages
          .filter((pkg) => pkg.ecosystem === 'python' && pkg.buildSystem && pkg.buildSystemEvidence)
          .map((pkg) => pkg.buildSystemEvidence),
      ]).slice(0, 10),
    },
    dependencyManifest: {
      detected: analysis.manifestPaths.length > 0,
      manifestPaths: [...analysis.manifestPaths],
      parsedManifestCount: analysis.parsedManifestPaths.length,
      malformedManifestCount: analysis.malformedManifests.length,
      contentUnavailableCount: analysis.unavailableManifests.length,
    },
    packageManager: {
      detected: packageManagers.detected.length > 0,
      selected: packageManagers.selected,
      conflict: packageManagers.conflict,
    },
  };

  const missingCapabilities = [];
  if (languageEntries.length === 0) {
    missingCapabilities.push({
      id: 'stack_detection',
      capability: 'stack',
      severity: 'high',
      message: 'No language or stack could be detected from the authorized folder descriptors.',
      confirmationStepId: 'confirm_stack_assumptions',
      suggestedRoleIds: ['owner', 'tech_lead'],
    });
  }
  if (testCommands.length === 0) {
    missingCapabilities.push({
      id: 'test_command',
      capability: 'tests',
      severity: 'medium',
      message: 'No runnable test command could be confirmed from a test/build manifest or test-runner configuration.',
      confirmationStepId: 'confirm_test_and_build_commands',
      suggestedRoleIds: ['tech_lead', 'qa_engineer'],
    });
  }
  if (buildCommands.length === 0) {
    missingCapabilities.push({
      id: 'build_command',
      capability: 'build',
      severity: 'low',
      message: 'No build command could be confirmed from the authorized manifests.',
      confirmationStepId: 'confirm_test_and_build_commands',
      suggestedRoleIds: ['tech_lead', 'build_release_engineer'],
    });
  }
  if (analysis.manifestPaths.length === 0) {
    missingCapabilities.push({
      id: 'dependency_manifest',
      capability: 'dependencies',
      severity: 'medium',
      message: 'No supported package manifest was discovered in the authorized folders.',
      confirmationStepId: 'confirm_dependency_graph',
      suggestedRoleIds: ['tech_lead'],
    });
  }
  if (npmPackages.length > 0 && packageManagers.detected.length === 0 && npmPackages.some((pkg) => pkg.manager.id === null)) {
    missingCapabilities.push({
      id: 'package_manager',
      capability: 'package_management',
      severity: 'medium',
      message: 'No lockfile or packageManager field confirmed a package manager; npm is only a low-confidence fallback for proposed commands.',
      confirmationStepId: 'confirm_stack_assumptions',
      suggestedRoleIds: ['tech_lead', 'build_release_engineer'],
    });
  }
  if (repositoryBoundaries.length === 0 && folders.length > 0) {
    missingCapabilities.push({
      id: 'repository_boundary',
      capability: 'repository_boundaries',
      severity: 'low',
      message: 'No repository boundary was declared in the authorized folder descriptors.',
      confirmationStepId: 'confirm_repository_boundaries',
      suggestedRoleIds: ['tech_lead'],
    });
  }
  missingCapabilities.sort((a, b) => cmpStr(a.id, b.id));

  const risks = [];
  if (folders.length === 0) {
    risks.push({
      id: 'no_authorized_folders',
      severity: 'high',
      message: 'No authorized folder descriptor was visible; nothing could be discovered.',
      evidence: [],
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_authorized_scope',
    });
  }
  if (languageEntries.length === 0) {
    risks.push({
      id: 'stack_unknown',
      severity: 'high',
      message: 'The stack is unknown; a user must confirm or supply the languages, frameworks and package manager.',
      evidence: [],
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_stack_assumptions',
    });
  } else if (stackConfidence === 'low') {
    risks.push({
      id: 'stack_low_confidence',
      severity: 'low',
      message: 'The detected stack relies on low-confidence evidence and must be confirmed by the user.',
      evidence: sortedUnique(languageEntries.flatMap((entry) => entry.evidence)).slice(0, 10),
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  if (nestedRepositories.length > 0) {
    risks.push({
      id: 'nested_repository_boundaries',
      severity: 'medium',
      message: 'Nested repository boundaries were detected; confirm each boundary before scanning, indexing or changing anything.',
      evidence: sortedUnique(nestedRepositories.map((repo) => `${repo.path}#nested_inside:${repo.parentPath}`)),
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_repository_boundaries',
    });
  }
  if (packageManagers.conflict) {
    risks.push({
      id: 'package_manager_conflict',
      severity: 'medium',
      message: 'More than one package manager was detected in the authorized scope; confirm the intended manager per package.',
      evidence: sortedUnique(packageManagers.detected.flatMap((entry) => entry.evidence)),
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  const unmanagedNpm = npmPackages.filter((pkg) => pkg.manager.id === null);
  if (unmanagedNpm.length > 0) {
    risks.push({
      id: 'package_manager_not_detected',
      severity: 'low',
      message: 'No lockfile or packageManager field confirmed a manager for one or more JavaScript packages; proposed commands assume npm at low confidence.',
      evidence: sortedUnique(unmanagedNpm.map((pkg) => `${pkg.manifestPath}#package_manager_unconfirmed`)),
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  if (allCommands.length > 0) {
    risks.push({
      id: 'script_execution_requires_owner_review',
      severity: 'high',
      message: 'Discovered test/build scripts were inferred from manifests only and were not executed. Explicit owner review and approval are required before running any of them.',
      evidence: allCommands.map((command) => command.id),
      requiresOwnerConfirmation: true,
      confirmationStepId: 'approve_discovered_script_execution',
    });
  }
  if (analysis.malformedManifests.length > 0) {
    risks.push({
      id: 'malformed_manifest',
      severity: 'medium',
      message: 'A manifest could not be parsed and was not used for dependency or command detection.',
      evidence: [...analysis.malformedManifests],
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  if (analysis.unavailableManifests.length > 0) {
    risks.push({
      id: 'manifest_content_unavailable',
      severity: 'low',
      message: 'A manifest descriptor had no usable content; dependency and command detection for it is incomplete.',
      evidence: [...analysis.unavailableManifests],
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  if (unresolvedInternalDependencies.length > 0) {
    risks.push({
      id: 'ambiguous_internal_dependencies',
      severity: 'medium',
      message: 'A dependency name matched more than one internal package; no internal edge was inferred. Confirm the intended target.',
      evidence: sortedUnique(unresolvedInternalDependencies.map((item) => `${item.fromPackageId}#${item.dependencyName}`)),
      requiresOwnerConfirmation: true,
      confirmationStepId: 'confirm_dependency_graph',
    });
  }
  risks.sort((a, b) => cmpStr(a.id, b.id));

  const lowConfidenceFindings = [];
  if (languageEntries.length === 0) {
    lowConfidenceFindings.push({
      id: 'stack',
      kind: 'stack',
      confidence: 'unknown',
      message: 'No stack or language could be detected from the authorized folder descriptors; ask the user to confirm the intended stack.',
      confirmationStepId: 'confirm_stack_assumptions',
    });
  } else if (stackConfidence === 'low') {
    lowConfidenceFindings.push({
      id: 'stack',
      kind: 'stack',
      confidence: 'low',
      message: 'The detected stack relies on low-confidence evidence; ask the user to confirm the intended stack.',
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  for (const entry of languageEntries) {
    if (entry.confidence !== 'low') continue;
    lowConfidenceFindings.push({
      id: `language:${entry.id}`,
      kind: 'language',
      confidence: 'low',
      message: `Language "${entry.id}" was inferred from limited source-file evidence without a manifest; confirm it.`,
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  for (const pkg of analysis.packages) {
    if (pkg.ecosystem === 'npm' && pkg.manager.id === null) {
      lowConfidenceFindings.push({
        id: `package_manager:${pkg.id}`,
        kind: 'package_manager',
        confidence: 'low',
        message: `No package manager was confirmed for package ${pkg.name ?? pkg.path}; proposed commands assume npm at low confidence.`,
        confirmationStepId: 'confirm_stack_assumptions',
      });
    }
  }
  for (const command of allCommands) {
    if (command.confidence !== 'low') continue;
    lowConfidenceFindings.push({
      id: `command:${command.id}`,
      kind: 'command',
      confidence: 'low',
      message: 'A discovered command uses a low-confidence package-manager assumption; confirm the manager and exact command before approval.',
      confirmationStepId: 'confirm_stack_assumptions',
    });
  }
  if (repositoryBoundaries.length === 0) {
    lowConfidenceFindings.push({
      id: 'repository_boundaries',
      kind: 'repository_boundary',
      confidence: 'unknown',
      message: 'No repository boundary was declared; ask the user to confirm the workspace and repository boundaries.',
      confirmationStepId: 'confirm_repository_boundaries',
    });
  }
  lowConfidenceFindings.sort((a, b) => cmpStr(a.id, b.id));

  const unknownTokens = [];
  if (languageEntries.length === 0) unknownTokens.push('stack_not_detected');
  if (frameworkEntries.length === 0) unknownTokens.push('framework_not_detected');
  if (testCommands.length === 0) unknownTokens.push('test_command_not_detected');
  if (buildCommands.length === 0) unknownTokens.push('build_command_not_detected');
  if (analysis.manifestPaths.length === 0) unknownTokens.push('dependency_manifest_not_detected');
  if (repositoryBoundaries.length === 0) unknownTokens.push('repository_boundary_not_declared');
  if (npmPackages.length > 0 && packageManagers.detected.length === 0) unknownTokens.push('package_manager_not_detected');
  if (unmanagedNpm.length > 0) unknownTokens.push('package_manager_assumed_npm');
  if (stackConfidence === 'low') unknownTokens.push('stack_confidence_low');
  if (analysis.testFiles.length > 0 && testCommands.length === 0) unknownTokens.push('test_files_without_confirmed_test_command');
  if (analysis.malformedManifests.length > 0) unknownTokens.push('manifest_parse_failure');
  if (analysis.unavailableManifests.length > 0) unknownTokens.push('manifest_content_unavailable');
  if (unresolvedInternalDependencies.length > 0) unknownTokens.push('ambiguous_internal_dependency_target');
  const unknowns = sortedUnique(unknownTokens);

  /* -------- confirmation steps -------- */
  const confirmations = [
    {
      order: 1,
      id: 'confirm_authorized_scope',
      title: 'Confirm the authorized scope',
      description: 'Confirm that these authorized folder descriptors are the complete intended scope. Excluded or restricted descriptors are not listed and remain undiscoverable.',
      required: true,
      ownerConfirmationRequired: true,
      status: 'pending',
    },
    {
      order: 2,
      id: 'confirm_stack_assumptions',
      title: 'Confirm stack assumptions',
      description: 'Review detected languages, frameworks, package managers and test runners. Resolve every unknown or low-confidence finding before accepting the discovery.',
      required: true,
      ownerConfirmationRequired: true,
      status: 'pending',
    },
    {
      order: 3,
      id: 'confirm_repository_boundaries',
      title: 'Confirm repository boundaries',
      description: 'Confirm the workspace, repository roots and any nested repository boundaries. Nested boundaries are reported only and are never crossed automatically.',
      required: true,
      ownerConfirmationRequired: true,
      status: 'pending',
    },
    {
      order: 4,
      id: 'confirm_dependency_graph',
      title: 'Confirm the dependency graph',
      description: 'Review the package dependency graph, declared dependencies and any unresolved internal dependency names before relying on them.',
      required: true,
      ownerConfirmationRequired: true,
      status: 'pending',
    },
    {
      order: 5,
      id: 'confirm_test_and_build_commands',
      title: 'Confirm test and build commands',
      description: 'Review every proposed test and build command and any missing capability. Discovery has not executed any command.',
      required: true,
      ownerConfirmationRequired: true,
      status: 'pending',
    },
    {
      order: 6,
      id: 'approve_discovered_script_execution',
      title: 'Approve any discovered script execution',
      description: 'Discovered test and build commands have not run. Explicit owner approval is required before any discovered script or command may be executed in a later, separate step.',
      required: allCommands.length > 0,
      ownerConfirmationRequired: true,
      status: 'pending',
    },
  ];
  const confirmation = {
    required: true,
    requiredBeforeAnyScriptExecution: true,
    currentStepId: confirmations[0].id,
    steps: confirmations,
  };

  /* -------- proposed team roles per task (never assigned) -------- */
  const frontendNeeded = frameworkEntries.some((entry) => FRONTEND_FRAMEWORKS.has(entry.id));
  const backendNeeded = languageIds.includes('python') || frameworkEntries.some((entry) => BACKEND_FRAMEWORKS.has(entry.id));
  const engineeringRoles = () => {
    const roles = [];
    if (frontendNeeded) roles.push('frontend_engineer');
    if (backendNeeded) roles.push('backend_engineer');
    return roles;
  };
  const roleCatalog = {
    owner: { id: 'owner', title: 'Workspace owner', responsibility: 'Confirms authorized scope, stack assumptions and any discovered script execution.' },
    tech_lead: { id: 'tech_lead', title: 'Technical lead', responsibility: 'Validates the onboarding proposal, boundaries, dependencies and command plan.' },
    frontend_engineer: { id: 'frontend_engineer', title: 'Frontend engineer', responsibility: 'Reviews frontend framework, build and test assumptions.' },
    backend_engineer: { id: 'backend_engineer', title: 'Backend engineer', responsibility: 'Reviews backend language, framework, runtime and dependency assumptions.' },
    qa_engineer: { id: 'qa_engineer', title: 'QA engineer', responsibility: 'Validates test runners, proposed test commands and missing test coverage signals.' },
    build_release_engineer: { id: 'build_release_engineer', title: 'Build and release engineer', responsibility: 'Validates package manager, lockfile, build commands and release inputs.' },
    security_reviewer: { id: 'security_reviewer', title: 'Security reviewer', responsibility: 'Reviews dependency risk and approves or rejects discovered script execution before it runs.' },
    repository_maintainer: { id: 'repository_maintainer', title: 'Repository maintainer', responsibility: 'Confirms repository and nested-repository boundaries and ownership.' },
  };
  const usedRoles = new Set();
  const teamTasks = [];
  const addTask = (id, title, rationale, roleIds, extra = {}) => {
    const uniqueRoles = [...new Set(roleIds)].filter((roleId) => ONBOARDING_TEAM_ROLE_IDS.includes(roleId));
    for (const roleId of uniqueRoles) usedRoles.add(roleId);
    teamTasks.push({
      id,
      order: teamTasks.length + 1,
      title,
      rationale,
      proposedRoleIds: uniqueRoles,
      status: 'proposed',
      requiresOwnerConfirmation: true,
      requiresExplicitOwnerApprovalBeforeExecution: false,
      ...extra,
    });
  };
  addTask(
    'confirm_authorized_scope',
    'Confirm the authorized scope',
    'Confirm these authorized folder descriptors are the complete intended scope; excluded descriptors stay undiscoverable.',
    ['owner', 'tech_lead'],
  );
  addTask(
    'confirm_stack_assumptions',
    'Confirm stack and unknown assumptions',
    'Review languages, frameworks, package managers, test runners and every unknown or low-confidence finding together with the confirmation steps.',
    ['owner', 'tech_lead', ...engineeringRoles()],
  );
  addTask(
    'confirm_repository_boundaries',
    'Confirm repository boundaries',
    'Confirm repository roots and nested repository boundaries before any later scan or change.',
    ['tech_lead', ...(repositoryBoundaries.length > 0 ? ['repository_maintainer'] : [])],
  );
  if (packages.length > 0) {
    addTask(
      'review_dependency_graph',
      'Review the dependency graph',
      'Validate internal dependency edges, declared external dependencies and unresolved internal names.',
      ['tech_lead', ...(declaredDependencyCount > 0 ? ['security_reviewer'] : []), ...engineeringRoles()],
    );
  }
  addTask(
    'confirm_test_plan',
    'Confirm the test plan',
    'Validate test runners, proposed test commands and missing test command signals; nothing has run.',
    ['tech_lead', 'qa_engineer', ...engineeringRoles()],
  );
  addTask(
    'confirm_build_plan',
    'Confirm the build plan',
    'Validate build configuration, proposed build commands, package manager and lockfile assumptions.',
    ['tech_lead', 'build_release_engineer', ...engineeringRoles()],
  );
  if (missingCapabilities.length > 0) {
    const missingIds = new Set(missingCapabilities.map((item) => item.id));
    const roles = ['owner', 'tech_lead'];
    if (missingIds.has('test_command')) roles.push('qa_engineer');
    if (missingIds.has('build_command') || missingIds.has('package_manager')) roles.push('build_release_engineer');
    addTask(
      'resolve_missing_capabilities',
      'Resolve missing capabilities',
      'Fill or explicitly defer each missing capability before declaring the workspace ready.',
      roles,
    );
  }
  if (allCommands.length > 0) {
    addTask(
      'approve_discovered_script_execution',
      'Approve discovered script execution',
      'Explicit owner and security review is required before any discovered test or build script may execute; nothing has run.',
      ['owner', 'security_reviewer', 'tech_lead'],
      { requiresExplicitOwnerApprovalBeforeExecution: true, confirmationStepId: 'approve_discovered_script_execution' },
    );
  }
  const proposedTeam = {
    status: 'proposed_not_assigned',
    requiresOwnerConfirmation: true,
    assignmentApplied: false,
    roles: ONBOARDING_TEAM_ROLE_IDS.filter((roleId) => usedRoles.has(roleId)).map((roleId) => ({ ...roleCatalog[roleId] })),
    tasks: teamTasks,
  };

  /* -------- assembled, deeply frozen result -------- */
  const workspaceRoots = analysis.workspaceRoots.map((root) => ({
    folderId: root.folderId,
    path: root.path,
    manifestPath: root.manifestPath,
    source: root.source,
    globs: [...root.globs],
  }));
  const workspaces = {
    declared: workspaceRoots.length > 0,
    isMonorepo: workspaceRoots.length > 0 || packages.length > 1,
    roots: workspaceRoots,
  };
  const isMonorepo = workspaces.isMonorepo;
  const summary = {
    folderCount: folders.length,
    repositoryCount: repositoryBoundaries.length,
    nestedRepositoryCount: nestedRepositories.length,
    packageCount: packages.length,
    isMonorepo,
    languageCount: languageEntries.length,
    frameworkCount: frameworkEntries.length,
    dependencyCount: declaredDependencyCount,
    internalDependencyCount,
    testCommandCount: testCommands.length,
    buildCommandCount: buildCommands.length,
    missingCapabilityCount: missingCapabilities.length,
    riskCount: risks.length,
    lowConfidenceCount: lowConfidenceFindings.length,
    stackConfidence,
  };
  const scope = {
    policy: 'authorized_folder_descriptors_only',
    // Only ids that passed the authorization gate are echoed; a folder id
    // denied by a restricted project is not surfaced as an authorized id.
    authorizedFolderIds: folders.map((folder) => folder.id).sort(cmpStr),
    authorizedProjectIds: [...auth.echoAuthorizedProjectIds],
    restrictedScopePrecedence: true,
    restrictedScopeIdsExposed: false,
    ownershipGrantsVisibility: false,
    visibleFolderCount: folders.length,
    opaqueExcludedFolderCount: excludedFolderCount,
    opaqueExcludedFileCount: stats.excludedFileCount,
  };
  const safety = {
    rawFileContentIncluded: false,
    absolutePathsAccepted: false,
    discoveredScriptBodiesIncluded: false,
    secretValuesIncluded: false,
    commandsSynthesizedNotCopied: true,
    omittedUnsafeFieldsCount: stats.omittedUnsafeFieldsCount,
    ignoredSymlinkCount: stats.ignoredSymlinkCount,
  };

  const unsigned = {
    schema: ONBOARDING_DISCOVERY_SCHEMA,
    version: ONBOARDING_DISCOVERY_VERSION,
    mode: 'guided_workspace_discovery',
    readOnly: true,
    automatic: false,
    executesScripts: false,
    scope,
    summary,
    stack,
    repositoryBoundaries,
    nestedRepositories,
    workspaces,
    packages,
    dependencyGraph,
    capabilities,
    commands,
    missingCapabilities,
    risks,
    unknowns,
    lowConfidenceFindings,
    confirmation,
    proposedTeam,
    ownerReview: { ...ONBOARDING_OWNER_REVIEW },
    effects: { ...ONBOARDING_DISCOVERY_EFFECTS },
    safety,
  };
  const digest = sha256(canonicalJson(unsigned));
  return deepFreeze({ ...unsigned, digest });
}

/** Recompute the canonical SHA-256 digest of a discovery DTO (the digest field is excluded). */
export function digestOnboardingDiscovery(result) {
  if (!isRecord(result) || result.schema !== ONBOARDING_DISCOVERY_SCHEMA) {
    fail('invalid_result', 'result must be an onboarding discovery DTO');
  }
  const { digest: _digest, ...rest } = result;
  return sha256(canonicalJson(rest));
}
