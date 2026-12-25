// Device Provisioning Engine — pure planner, compatibility assessor, idempotent
// reconciler and rollback planner for onboarding a user-owned worker device.
//
// No I/O, no child processes, no network, no credentials. The orchestrator
// (scripts/local/vanthor-device-provision.mjs) gathers the device inventory,
// then executes this plan one step at a time. This module owns the decisions:
// capability requirements, compatibility, deterministic plan, idempotent
// reconciliation against observed state and the safe rollback plan.
//
// Remote writes always stay inside one caller-chosen root under $HOME
// (default ~/vanthor). No step requires sudo or changes a system location.

export const DEVICE_PROVISIONING_SCHEMA = 'shall.device-provisioning.v1';
export const DEVICE_PROVISIONING_PLAN_SCHEMA = 'shall.device-provisioning.plan.v1';
export const DEVICE_PROVISIONING_RECONCILE_SCHEMA = 'shall.device-provisioning.reconcile.v1';
export const DEVICE_PROVISIONING_ROLLBACK_SCHEMA = 'shall.device-provisioning.rollback.v1';
export const DEVICE_PROVISIONING_WORKLOAD_SCHEMA = 'shall.device-provisioning.workload.v1';

export const PROVISIONING_STEP_IDS = Object.freeze([
  'create-directories',
  'install-node-toolchain',
  'verify-node-toolchain',
  'sync-source',
  'run-workload',
]);

export class DeviceProvisioningError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DeviceProvisioningError';
    this.code = code;
  }
}

/** Generic, non-blocking defaults. Callers tighten these per device class. */
export const DEFAULT_DEVICE_REQUIREMENTS = Object.freeze({
  platform: null,
  arch: null,
  minLogicalCores: 4,
  minMemoryGb: 8,
  minAvailableStorageGb: 10,
  requireAcPower: false,
  requiredTools: ['git', 'python3'],
});

const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/;
const SAFE_RELATIVE_RE = /^[A-Za-z0-9._/@+-]+$/;
const SAFE_ROOT_RE = /^(?:~\/|\/)[A-Za-z0-9._/-]+$/;

const fail = (code, message) => { throw new DeviceProvisioningError(code, message); };

const firstText = (value) => (typeof value === 'string' ? value.trim() : '');

export function normalizeArch(value) {
  const v = firstText(value).toLowerCase();
  if (v === 'x86_64' || v === 'amd64' || v === 'x64' || v === 'x86-64') return 'x64';
  if (v === 'aarch64' || v === 'arm64' || v === 'arm64e') return 'arm64';
  return v;
}

export function normalizePlatform(value) {
  const v = firstText(value).toLowerCase();
  if (v === 'darwin' || v === 'macos' || v === 'mac') return 'darwin';
  if (v === 'linux') return 'linux';
  return v;
}

export function normalizeNodeVersion(value) {
  const m = /^v?(\d+\.\d+\.\d+)$/.exec(firstText(value));
  if (!m) fail('invalid-node-version', `Node version must look like v24.15.0 (got ${JSON.stringify(value)})`);
  return `v${m[1]}`;
}

export function assertSha256(value, name = 'sha256') {
  const v = firstText(value).toLowerCase();
  if (!SHA256_RE.test(v)) fail('invalid-sha256', `${name} must be 64 hexadecimal characters`);
  return v;
}

export function assertCommit(value) {
  const v = firstText(value).toLowerCase();
  if (!COMMIT_RE.test(v)) fail('invalid-commit', 'commit must be 7-40 hexadecimal characters');
  return v;
}

export function validateRemoteRoot(value) {
  if (typeof value !== 'string' || !SAFE_ROOT_RE.test(value) || value.includes('..')) {
    fail('unsafe-remote-root', 'remoteRoot must be an absolute path or a ~/ path without ".." and only safe path characters');
  }
  const root = value.replace(/\/+$/u, '');
  if (!root || root === '~' || root === '/' || root === '~/') fail('unsafe-remote-root', 'remoteRoot must name a directory below $HOME or /');
  return root;
}

/** Describe one official Node distribution tarball and the expected digest. */
export function createNodeRelease({
  version,
  platform = 'darwin',
  arch = 'x64',
  sha256,
  baseUrl = 'https://nodejs.org/dist',
} = {}) {
  const normalizedVersion = normalizeNodeVersion(version);
  const normalizedPlatform = normalizePlatform(platform);
  const normalizedArch = normalizeArch(arch);
  if (!['darwin', 'linux'].includes(normalizedPlatform)) {
    fail('unsupported-release-platform', 'Node release archives are supported for darwin and linux only');
  }
  let base;
  try { base = new URL(baseUrl); } catch { fail('invalid-release-url', 'release baseUrl must be a URL'); }
  if (base.protocol !== 'https:') fail('invalid-release-url', 'release baseUrl must use https');
  if (base.search || base.hash) fail('invalid-release-url', 'release baseUrl must not carry a query or fragment');
  const cleanBase = base.toString().replace(/\/+$/u, '');
  const archiveName = `node-${normalizedVersion}-${normalizedPlatform}-${normalizedArch}.tar.gz`;
  return Object.freeze({
    version: normalizedVersion,
    platform: normalizedPlatform,
    arch: normalizedArch,
    archiveName,
    url: `${cleanBase}/${normalizedVersion}/${archiveName}`,
    checksumsUrl: `${cleanBase}/${normalizedVersion}/SHASUMS256.txt`,
    sha256: assertSha256(sha256, 'release sha256'),
  });
}

/** Parse one archive digest from an official SHASUMS256.txt document. */
export function parseShasums256(text, archiveName) {
  const wanted = firstText(archiveName);
  if (!wanted) fail('invalid-checksum-file', 'archiveName is required');
  const found = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/u)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/u.exec(rawLine);
    if (m && m[2] === wanted) found.push(m[1].toLowerCase());
  }
  if (found.length === 0) fail('checksum-entry-missing', `No SHASUMS256 entry for ${wanted}`);
  if (new Set(found).size > 1) fail('checksum-entry-ambiguous', `Multiple different SHASUMS256 entries for ${wanted}`);
  return found[0];
}

/** Compare digests without throwing, so a bad download can be refused cleanly. */
export function compareSha256(expected, actual) {
  const e = assertSha256(expected, 'expected sha256');
  const a = assertSha256(actual, 'actual sha256');
  return { ok: e === a, expected: e, actual: a };
}

export function assertSha256Matches(expected, actual) {
  const result = compareSha256(expected, actual);
  if (!result.ok) fail('checksum-mismatch', `SHA-256 mismatch: expected ${result.expected}, got ${result.actual}`);
  return result;
}

/**
 * Pick an already-installed Node that exactly matches the release (version,
 * architecture and usable npm) so provisioning reuses it instead of copying a
 * duplicate into ~/vanthor. Candidates come from the device inventory
 * (login-shell PATH plus common install directories).
 */
export function selectCompatibleNode(inventory, release) {
  if (!inventory || !release) return null;
  const candidates = Array.isArray(inventory.nodeCandidates) ? inventory.nodeCandidates : [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const version = firstText(candidate.version);
    if (version !== release.version) continue;
    if (normalizeArch(candidate.arch) !== release.arch) continue;
    const npmVersion = firstText(candidate.npmVersion);
    if (!npmVersion) continue;
    if (typeof candidate.path !== 'string' || !candidate.path.startsWith('/')) continue;
    return {
      path: candidate.path,
      npmPath: typeof candidate.npmPath === 'string' && candidate.npmPath.startsWith('/') ? candidate.npmPath : null,
      version,
      arch: normalizeArch(candidate.arch),
      npmVersion,
    };
  }
  return null;
}

function describeTool(tools, name) {
  const value = tools?.[name];
  if (typeof value === 'string') return value.trim() ? { present: true, version: value.trim() } : { present: false, version: null };
  if (value && typeof value === 'object') {
    const present = Boolean(firstText(value.path) || firstText(value.version));
    return { present, version: firstText(value.version) || null };
  }
  return { present: Boolean(value), version: null };
}

/**
 * Assess whether a device satisfies the capability requirements.
 * Returns every check (including passing ones) so the evidence is auditable.
 */
export function assessCompatibility(inventory = {}, requirements = DEFAULT_DEVICE_REQUIREMENTS) {
  const req = { ...DEFAULT_DEVICE_REQUIREMENTS, ...(requirements ?? {}) };
  const checks = [];
  const warnings = [];
  const add = (id, ok, detail, blocking = true) => checks.push({ id, ok: Boolean(ok), blocking, detail });

  if (req.platform) {
    const want = normalizePlatform(req.platform);
    add('platform', normalizePlatform(inventory.platform) === want, `platform ${inventory.platform ?? 'unknown'} required ${want}`);
  }
  if (req.arch) {
    const wanted = (Array.isArray(req.arch) ? req.arch : [req.arch]).map(normalizeArch);
    add('arch', wanted.includes(normalizeArch(inventory.arch)), `arch ${inventory.arch ?? 'unknown'} required one of ${wanted.join(', ')}`);
  }
  if (req.minLogicalCores != null) {
    const cores = Number(inventory.cpu?.logicalCores ?? inventory.logicalCores);
    add('cpu-logical', Number.isFinite(cores) && cores >= req.minLogicalCores,
      `logical CPU cores ${Number.isFinite(cores) ? cores : 'unknown'} required >= ${req.minLogicalCores}`);
  }
  if (req.minMemoryGb != null) {
    let memoryGb = Number(inventory.memoryGb);
    if (!Number.isFinite(memoryGb) && Number.isFinite(Number(inventory.memoryBytes))) memoryGb = Number(inventory.memoryBytes) / 1024 ** 3;
    add('memory', Number.isFinite(memoryGb) && memoryGb >= req.minMemoryGb,
      `memory ${Number.isFinite(memoryGb) ? `${memoryGb} GB` : 'unknown'} required >= ${req.minMemoryGb} GB`);
  }
  if (req.minAvailableStorageGb != null) {
    const free = Number(inventory.storage?.availableGb);
    add('storage', Number.isFinite(free) && free >= req.minAvailableStorageGb,
      `available storage ${Number.isFinite(free) ? `${free} GB` : 'unknown'} required >= ${req.minAvailableStorageGb} GB`);
  }
  if (req.requireAcPower) {
    const source = firstText(inventory.power?.source).toLowerCase();
    add('power-ac', source === 'ac', `power source ${source || 'unknown'} required ac`);
  }
  if (inventory.power?.source === 'battery' && Number.isFinite(Number(inventory.power.percent)) && Number(inventory.power.percent) < 25) {
    warnings.push(`battery is low (${inventory.power.percent}%)`);
  }

  for (const tool of req.requiredTools ?? []) {
    const state = describeTool(inventory.tools, tool);
    add(`tool:${tool}`, state.present, `required tool ${tool} ${state.present ? `present${state.version ? ` (${state.version})` : ''}` : 'missing'}`);
  }

  const blockers = checks.filter((c) => c.blocking && !c.ok).map((c) => c.id);
  return { ok: blockers.length === 0, checks, blockers, warnings };
}

function assertSafeRelative(value, name) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.split('/').includes('..') || !SAFE_RELATIVE_RE.test(value)) {
    fail('unsafe-relative-path', `${name} must be a safe relative path (got ${JSON.stringify(value)})`);
  }
  return value;
}

function normalizeTestFiles(testFiles) {
  if (testFiles == null) return [];
  if (!Array.isArray(testFiles)) fail('invalid-test-files', 'testFiles must be an array of relative paths');
  return [...new Set(testFiles.map((file) => assertSafeRelative(file, 'test file')))];
}

function normalizeWorkspaceLinks(workspaceLinks) {
  if (workspaceLinks == null) return [];
  if (!Array.isArray(workspaceLinks)) fail('invalid-workspace-links', 'workspaceLinks must be an array');
  return workspaceLinks.map((link) => ({
    path: assertSafeRelative(link?.path, 'workspace link path'),
    target: assertSafeRelative(link?.target, 'workspace link target'),
  }));
}

/**
 * Build the deterministic provisioning plan. Throws (code incompatible-device)
 * when the capability assessment has any blocking failure.
 */
export function buildProvisioningPlan({
  inventory,
  requirements = DEFAULT_DEVICE_REQUIREMENTS,
  release,
  commit,
  testFiles = [],
  workspaceLinks = [],
  remoteRoot = '~/vanthor',
} = {}) {
  const compatibility = assessCompatibility(inventory ?? {}, requirements ?? {});
  if (!compatibility.ok) {
    const error = new DeviceProvisioningError('incompatible-device', `Device is not compatible: ${compatibility.blockers.join(', ')}`);
    error.compatibility = compatibility;
    throw error;
  }
  const rel = createNodeRelease(release ?? {});
  const sha = assertCommit(commit);
  const root = validateRemoteRoot(remoteRoot);
  const files = normalizeTestFiles(testFiles);
  const links = normalizeWorkspaceLinks(workspaceLinks);
  const existingNode = selectCompatibleNode(inventory, rel);

  const join = (...parts) => [root, ...parts].join('/');
  const paths = Object.freeze({
    root,
    toolchainsRoot: join('toolchains'),
    workRoot: join('work'),
    logsRoot: join('logs'),
    evidenceRoot: join('evidence'),
    tmpRoot: join('tmp'),
    toolchainDirName: `node-${rel.version}-${rel.platform}-${rel.arch}`,
    toolchainDir: join('toolchains', `node-${rel.version}-${rel.platform}-${rel.arch}`),
    currentLink: join('toolchains', 'current'),
    archivePath: join('tmp', rel.archiveName),
    sourceDir: join('work', `vanthor-${sha}`),
    sourceCommitFile: join('work', `vanthor-${sha}`, 'SOURCE_COMMIT'),
    sourceArchivePath: join('tmp', `vanthor-${sha}.tar.gz`),
    workloadTap: join('evidence', `workload-${sha}.tap`),
    workloadSummary: join('evidence', `workload-${sha}.json`),
  });
  const directories = Object.freeze([
    paths.root, paths.toolchainsRoot, paths.workRoot, paths.logsRoot, paths.evidenceRoot, paths.tmpRoot,
  ]);

  const step = (id, phase, title, mutatesRemote, idempotency, details) => ({
    id, phase, title, mutatesRemote, idempotency, details,
  });

  const steps = Object.freeze([
    step('create-directories', 'provision', 'Create the user-owned Vanthor directory structure', true, 'all-directories-exist', {
      directories,
    }),
    existingNode
      ? step('install-node-toolchain', 'toolchain', `Reuse existing compatible Node ${rel.version} (${rel.platform}-${rel.arch})`, false, 'matching-existing-node', {
        mode: 'reuse-existing',
        existingNodePath: existingNode.path,
        npmPath: existingNode.npmPath,
        download: false,
        installWithoutSudo: true,
      })
      : step('install-node-toolchain', 'toolchain', `Download, verify and install Node ${rel.version} (${rel.platform}-${rel.arch}) into the user prefix`, true, 'matching-node-toolchain-and-current-link', {
        mode: 'archive',
        url: rel.url,
        checksumsUrl: rel.checksumsUrl,
        sha256: rel.sha256,
        archivePath: paths.archivePath,
        toolchainDir: paths.toolchainDir,
        currentLink: paths.currentLink,
        installWithoutSudo: true,
      }),
    step('verify-node-toolchain', 'verify', existingNode ? 'Verify the reused Node version, architecture and npm' : 'Verify the installed Node version, architecture and npm', false, 'toolchain-verified', {
      nodeBin: existingNode ? existingNode.path : `${paths.currentLink}/bin/node`,
      expectedVersion: rel.version,
      expectedArch: rel.arch,
    }),
    step('sync-source', 'source', `Sync tracked source at ${sha} (no .git history)`, true, 'source-commit-marker-matches', {
      commit: sha,
      sourceDir: paths.sourceDir,
      sourceArchivePath: paths.sourceArchivePath,
      sourceCommitFile: paths.sourceCommitFile,
      trackedFilesOnly: true,
    }),
    step('run-workload', 'workload', `Run ${files.length} representative Vanthor test files with the installed Node`, false, 'passing-workload-evidence-for-commit', {
      commit: sha,
      testFiles: files,
      workspaceLinks: links,
      tapLog: paths.workloadTap,
      summary: paths.workloadSummary,
    }),
  ]);

  return {
    schema: DEVICE_PROVISIONING_PLAN_SCHEMA,
    device: {
      hostname: inventory.hostname ?? null,
      platform: normalizePlatform(inventory.platform),
      arch: normalizeArch(inventory.arch),
    },
    remoteRoot: root,
    directories,
    paths,
    release: rel,
    nodeSource: existingNode
      ? { mode: 'reuse-existing', path: existingNode.path, npmPath: existingNode.npmPath, version: rel.version, arch: rel.arch, npmVersion: existingNode.npmVersion }
      : { mode: 'archive', url: rel.url, checksumsUrl: rel.checksumsUrl, sha256: rel.sha256, archivePath: paths.archivePath, toolchainDir: paths.toolchainDir, currentLink: paths.currentLink },
    source: { commit: sha, workDir: paths.sourceDir, sourceCommitFile: paths.sourceCommitFile, archivePath: paths.sourceArchivePath },
    workload: { commit: sha, testFiles: files, workspaceLinks: links, tapLog: paths.workloadTap, summary: paths.workloadSummary },
    compatibility,
    preflight: Object.freeze({ requiresSudo: false, systemWideChanges: false, credentialMaterialIncluded: false, sshHostVerification: 'strict', agentForwarding: false }),
    steps,
  };
}

/**
 * Compare a plan with the state observed on the device and mark each step
 * "run" or "skip". `force` re-runs a step even when its state is satisfied.
 */
export function reconcileProvisioningPlan(plan, observed = {}, { force = [] } = {}) {
  if (!plan || plan.schema !== DEVICE_PROVISIONING_PLAN_SCHEMA) fail('invalid-plan', 'reconcile needs a provisioning plan');
  const forceSet = new Set(force);
  for (const id of forceSet) {
    if (!PROVISIONING_STEP_IDS.includes(id)) fail('unknown-step', `Cannot force unknown step ${id}`);
  }
  const rel = plan.release;
  const reuse = plan.nodeSource?.mode === 'reuse-existing';
  const nodeMatches = (node) =>
    Boolean(node) && normalizeNodeVersion(node.version) === rel.version
    && normalizeArch(node.arch) === rel.arch && node.npmVersion != null && String(node.npmVersion).trim() !== '';
  const linkMatches = observed.currentNodeLink === plan.paths.toolchainDirName;
  const nodeReady = reuse
    ? nodeMatches(observed.node) && observed.node?.path === plan.nodeSource.path
    : nodeMatches(observed.node) && linkMatches;

  const satisfied = {
    'create-directories': observed.directoriesComplete === true,
    'install-node-toolchain': nodeReady,
    'verify-node-toolchain': nodeReady,
    'sync-source': observed.sourceCommit === plan.source.commit,
    'run-workload': observed.workload?.commit === plan.workload.commit && observed.workload?.passed === true,
  };
  const reason = {
    'create-directories': observed.directoriesComplete === true ? 'all directories already exist' : 'missing directories',
    'install-node-toolchain': nodeReady
      ? (reuse
        ? `existing Node ${plan.nodeSource.path} (${rel.version}, ${rel.arch}) satisfies the release; no duplicate install needed`
        : `Node ${rel.version} (${rel.arch}) is installed and current points at it`)
      : 'matching Node toolchain and current link not observed',
    'verify-node-toolchain': nodeReady ? (reuse ? 'existing Node toolchain verified by inventory probe' : 'toolchain already verified by inventory probe') : 'toolchain not yet verified',
    'sync-source': observed.sourceCommit === plan.source.commit ? `SOURCE_COMMIT already ${plan.source.commit}` : 'source commit not present',
    'run-workload': observed.workload?.commit === plan.workload.commit && observed.workload?.passed === true
      ? 'passing workload evidence already recorded for this commit'
      : 'no passing workload evidence for this commit',
  };

  const steps = plan.steps.map((item) => {
    const forced = forceSet.has(item.id);
    const run = forced || !satisfied[item.id];
    return { ...item, action: run ? 'run' : 'skip', reason: forced ? 'forced by caller' : reason[item.id] };
  });
  const pending = steps.filter((s) => s.action === 'run').map((s) => s.id);
  const skipped = steps.filter((s) => s.action === 'skip').map((s) => s.id);
  return {
    schema: DEVICE_PROVISIONING_RECONCILE_SCHEMA,
    complete: pending.length === 0,
    pending,
    skipped,
    steps,
  };
}

/**
 * Pure rollback plan. Defaults to dryRun: true. `created` says which artifacts
 * this provisioning run actually created; rollback never removes files it did
 * not create, never touches logs/evidence, and never removes the root itself.
 */
export function planRollback({ plan, created = {}, dryRun = true } = {}) {
  if (!plan || plan.schema !== DEVICE_PROVISIONING_PLAN_SCHEMA) fail('invalid-plan', 'rollback needs a provisioning plan');
  const root = plan.remoteRoot;
  const protectedPaths = new Set([root, plan.paths.logsRoot, plan.paths.evidenceRoot]);
  const actions = [];

  const ensureInsideRoot = (target, what) => {
    const value = firstText(target);
    if (!value.startsWith(`${root}/`) || value.includes('..') || protectedPaths.has(value) || value === root) {
      fail('unsafe-rollback-path', `Refusing to roll back ${what} outside the owned root: ${JSON.stringify(target)}`);
    }
  };

  if (created.nodeToolchain) {
    if (plan.nodeSource?.mode === 'reuse-existing') {
      fail('reused-node-not-owned', 'rollback must never remove a reused existing Node; it is outside the artifacts this run created');
    }
    ensureInsideRoot(plan.paths.currentLink, 'current link');
    if (created.previousCurrentTarget) {
      if (created.previousCurrentTarget === plan.paths.toolchainDirName) {
        // Nothing to switch back to: the same toolchain was already current.
      } else {
        assertSafeRelative(created.previousCurrentTarget, 'previousCurrentTarget');
        actions.push({
          op: 'switch-symlink', path: plan.paths.currentLink, target: created.previousCurrentTarget,
          reason: 'restore the previous current toolchain link',
        });
      }
    } else {
      actions.push({
        op: 'remove-symlink-if-target', path: plan.paths.currentLink, expectedTarget: plan.paths.toolchainDirName,
        reason: 'remove current only when it still points at the toolchain created by this run',
      });
    }
    ensureInsideRoot(plan.paths.toolchainDir, 'toolchain directory');
    actions.push({ op: 'remove-directory', path: plan.paths.toolchainDir, reason: 'remove the toolchain directory created by this run', recursive: true });
  }
  if (created.sourceDirectory) {
    ensureInsideRoot(plan.paths.sourceDir, 'source directory');
    actions.push({
      op: 'remove-directory', path: plan.paths.sourceDir, recursive: true, requireCommitMarker: plan.source.commit,
      reason: 'remove the synced source directory only when SOURCE_COMMIT still matches this plan',
    });
  }
  if (created.archive) {
    ensureInsideRoot(plan.paths.archivePath, 'archive');
    actions.push({ op: 'remove-file', path: plan.paths.archivePath, reason: 'remove the downloaded Node archive' });
  }
  if (created.sourceArchive) {
    ensureInsideRoot(plan.paths.sourceArchivePath, 'source archive');
    actions.push({ op: 'remove-file', path: plan.paths.sourceArchivePath, reason: 'remove the transferred source archive' });
  }
  if (created.staging) {
    for (const path of created.staging) {
      ensureInsideRoot(path, 'staging directory');
      actions.push({ op: 'remove-directory', path, recursive: true, reason: 'remove an interrupted provisioning staging directory' });
    }
  }

  return {
    schema: DEVICE_PROVISIONING_ROLLBACK_SCHEMA,
    dryRun: dryRun !== false,
    remoteRoot: root,
    actions,
    preserved: [plan.paths.logsRoot, plan.paths.evidenceRoot],
    note: 'Rollback never removes the root, logs or evidence; it only reverses artifacts named in created.',
  };
}

/** Structural + safety validation used before executing a plan and in tests. */
export function validateProvisioningPlan(plan) {
  const issues = [];
  if (!plan || plan.schema !== DEVICE_PROVISIONING_PLAN_SCHEMA) return { ok: false, issues: ['plan schema is missing or unknown'] };
  if (!Array.isArray(plan.steps)) return { ok: false, issues: ['plan.steps must be an array'] };
  const ids = plan.steps.map((s) => s.id);
  if (ids.length !== PROVISIONING_STEP_IDS.length || ids.some((id, i) => id !== PROVISIONING_STEP_IDS[i])) {
    issues.push('plan steps must be exactly: ' + PROVISIONING_STEP_IDS.join(', '));
  }
  if (JSON.stringify(plan.steps).includes('sudo')) issues.push('plan must not contain sudo');
  const root = plan.remoteRoot;
  if (typeof root !== 'string' || !root) issues.push('remoteRoot is missing');
  else {
    for (const [name, value] of Object.entries(plan.paths ?? {})) {
      if (value === root) continue;
      const looksLikePath = typeof value === 'string' && (value.startsWith('/') || value.startsWith('~'));
      if (looksLikePath && !value.startsWith(`${root}/`)) issues.push(`path ${name} escapes remoteRoot`);
    }
    for (const dir of plan.directories ?? []) if (dir !== root && !dir.startsWith(`${root}/`)) issues.push('directory escapes remoteRoot');
  }
  const nodeSource = plan.nodeSource;
  if (!nodeSource || !['archive', 'reuse-existing'].includes(nodeSource.mode)) {
    issues.push('nodeSource.mode must be archive or reuse-existing');
  } else if (nodeSource.mode === 'reuse-existing' && (typeof nodeSource.path !== 'string' || !nodeSource.path.startsWith('/'))) {
    issues.push('reused nodeSource.path must be absolute');
  }
  for (const step of plan.steps) {
    if (typeof step.mutatesRemote !== 'boolean') issues.push(`step ${step.id} must declare mutatesRemote`);
    if (!step.idempotency) issues.push(`step ${step.id} must declare an idempotency rule`);
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Parse the summary block of Node's built-in TAP test reporter. Returns null
 * for a non-TAP or truncated stream (never a false pass).
 */
export function parseNodeTestSummary(tapText) {
  const text = String(tapText ?? '');
  if (!/^\s*(?:TAP version 13|# Subtest:)/mu.test(text)) return null;
  const values = {};
  for (const line of text.split(/\r?\n/u)) {
    const m = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)\s*$/u.exec(line.trim());
    if (m) values[m[1]] = Number(m[2]);
  }
  if (values.tests == null || values.pass == null || values.fail == null) return null;
  return {
    tests: values.tests,
    suites: values.suites ?? 0,
    pass: values.pass,
    fail: values.fail,
    cancelled: values.cancelled ?? 0,
    skipped: values.skipped ?? 0,
    todo: values.todo ?? 0,
    durationMs: values.duration_ms ?? null,
    passed: values.fail === 0 && values.cancelled === 0 && values.pass === values.tests && values.tests > 0,
  };
}
