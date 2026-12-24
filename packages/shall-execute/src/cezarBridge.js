// Cezar scheduler bridge — capability probe only (read-only, offline).
//
// Evidence and decision record: docs/implementation/CEZAR_SCHEDULER_INTEGRATION.md
//
// Cezar's durable task hot-store (`<repo>/.ai/cezar/runs.json`, `RunStore`) and its
// in-process queue (`RunManager`) are owned by one running Cezar server per project.
// Its safe external surface is the project-scoped HTTP API, which is NOT wired here.
// So `probeCezar()` reports `available: false` in every state and explains why. It
// never launches the cockpit, opens a socket, spawns a process, or writes a file.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** The vendored Cezar identity this probe was written against (NOTICE, ADR-001). */
export const CEZAR_PIN = Object.freeze({
  packageName: '@open-mercato/cezar',
  version: '0.21.0',
  commit: 'c5385ca4e242e452e0c80e5a6f2e047d4c390f1d',
  upstream: 'https://github.com/open-mercato/cezar',
  license: 'MIT',
});

/**
 * Source markers the probe verifies inside the vendored tree. They are the API
 * surface the integration decision rests on, at the pinned commit above.
 */
export const CEZAR_SOURCE_SIGNALS = Object.freeze([
  Object.freeze({ key: 'runStore', file: 'packages/cezar/src/runs/store.ts', marker: 'export class RunStore' }),
  Object.freeze({ key: 'runManager', file: 'packages/cezar/src/workflows/run.ts', marker: 'export class RunManager' }),
  Object.freeze({
    key: 'createRunRoute',
    file: 'packages/cezar/src/server/server.ts',
    marker: ".post('/runs', jsonZodValidator(createRunInputSchema)",
  }),
  Object.freeze({ key: 'healthRoute', file: 'packages/cezar/src/server/server.ts', marker: ".get('/health'," }),
  Object.freeze({
    key: 'createRunInputSchema',
    file: 'packages/contract/src/runs.ts',
    marker: 'export const createRunInputSchema',
  }),
  Object.freeze({ key: 'quickTaskWorkflow', file: 'packages/cezar/src/workflows/types.ts', marker: "name: 'quick-task'" }),
  Object.freeze({
    key: 'automationScheduler',
    file: 'packages/cezar/src/automations/scheduler.ts',
    marker: 'export class WorkspaceAutomationScheduler',
  }),
]);

/** Upstream routes verified by reading the pinned server source (see the doc for lines). */
export const CEZAR_UPSTREAM_ROUTES = Object.freeze([
  Object.freeze({
    method: 'GET',
    path: '/api/v1/health',
    purpose: 'read-only discovery: version, capabilities, project ids (CORS-open)',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/p/:projectId/workflows',
    purpose: 'workflow catalog: built-in quick-task plus <root>/.ai/cezar/workflows',
  }),
  Object.freeze({
    method: 'POST',
    path: '/api/v1/p/:projectId/runs',
    purpose: 'create AND immediately enqueue a task; body { task, workflow } or { task, steps }',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/p/:projectId/runs/:id',
    purpose: 'read one task record (RunStatus and steps)',
  }),
  Object.freeze({
    method: 'POST',
    path: '/api/v1/p/:projectId/runs/:id/cancel',
    purpose: 'request cancellation of a queued or running task',
  }),
  Object.freeze({
    method: 'GET',
    path: '/api/v1/p/:projectId/runs',
    purpose: 'list the project task records',
  }),
]);

const STEP_INIT =
  'Initialize the pinned Cezar source in the worktree: git submodule update --init --depth 1 vendor/cezar ' +
  '(expect @open-mercato/cezar 0.21.0 at c5385ca4e242e452e0c80e5a6f2e047d4c390f1d).';
const STEP_ALIGN =
  'Re-check out vendor/cezar at the pin (0.21.0, c5385ca4e242e452e0c80e5a6f2e047d4c390f1d) and re-read the ' +
  'line references in docs/implementation/CEZAR_SCHEDULER_INTEGRATION.md before relying on the contract.';
const STEP_BUILD =
  'Prepare the Cezar server in vendor/cezar (npm ci && npm run build:server, or start a prepared cockpit process); ' +
  'the package bin is dist/index.js and a fresh submodule checkout has no node_modules or packages/cezar/dist.';
const STEP_MAPPING =
  'Add an explicit Vanthor project → Cezar project mapping: read the Cezar project registry (~/.cezar/config.json), ' +
  'match repositories.local_path to a registered root, persist the selected Cezar project id, and refuse to delegate ' +
  "when the mapping is missing (the unscoped /api/v1/runs route binds to Cezar's boot project).";
const STEP_ADAPTER =
  'Implement and wire a project-scoped handoff adapter against a live Cezar server: POST /api/v1/p/:projectId/runs ' +
  'with task plus workflow (or steps), then GET /runs/:id for state and POST /runs/:id/cancel. Persist the returned ' +
  'run id before anything else; createRun has no client-supplied id or idempotency key.';
const STEP_OWNERSHIP =
  'Decide the single claim owner before changing any worker: DurablePromptScheduler (lease + heartbeat over ' +
  'prompt_runs) still executes every prompt locally, so routing the same prompt to Cezar without cutting that ' +
  "worker over would run it twice. Never write Cezar's .ai/cezar/runs.json directly from Vanthor.";
const STEP_VERIFY =
  'Add offline mock-HTTP contract tests and a flag-gated live smoke against a running loopback Cezar (no provider ' +
  'spend); keep available=false until delegation, status mapping, crash/retry reconciliation, and rollback are proven.';

function readText(filePath) {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function readJson(filePath) {
  const text = readText(filePath);
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function isDirectory(dirPath) {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Best-effort read of the checked-out commit from `.git` metadata only (no git
 * spawn): a normal `.git/` directory or a submodule `.git` file pointing at one.
 * Returns null when metadata is unavailable (e.g. an exported source copy).
 */
function readCheckedOutCommit(vendorRoot) {
  try {
    const dotGit = join(vendorRoot, '.git');
    if (!existsSync(dotGit)) return null;
    let gitDir;
    if (isDirectory(dotGit)) {
      gitDir = dotGit;
    } else {
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? '');
      if (!match) return null;
      gitDir = resolve(dirname(dotGit), match[1]);
    }
    let head = (readText(join(gitDir, 'HEAD')) ?? '').trim();
    if (head.startsWith('ref: ')) {
      head = (readText(join(gitDir, head.slice(5).trim())) ?? '').trim();
    }
    return /^[0-9a-f]{40}$/i.test(head) ? head.toLowerCase() : null;
  } catch {
    return null;
  }
}

function requiredStepsFor(reasonCode) {
  const steps = [];
  if (reasonCode === 'vendor-missing') steps.push(STEP_INIT);
  if (['vendor-package-invalid', 'vendor-version-mismatch', 'vendor-commit-mismatch', 'source-incomplete'].includes(reasonCode)) {
    steps.push(STEP_ALIGN);
  }
  steps.push(STEP_BUILD, STEP_MAPPING, STEP_ADAPTER, STEP_OWNERSHIP, STEP_VERIFY);
  return steps;
}

/**
 * Read-only, offline capability probe for handing prompt work to the vendored
 * Cezar task engine.
 *
 * `available` answers one question: can a caller safely delegate a prompt run to
 * Cezar through this module right now? It is always false in this change — no
 * handoff is implemented or wired, and probeCezar never touches the network.
 * Use `vendor.present`, `vendor.versionMatchesPin`, `vendor.commitMatchesPin`
 * and `vendor.missingSignals` to report why.
 *
 * @param {{ repoRoot?: string, vendorDir?: string }} [options]
 *   repoRoot defaults to the Vanthor repository containing this module.
 *   vendorDir overrides `<repoRoot>/vendor/cezar`.
 */
export function probeCezar({ repoRoot = REPO_ROOT, vendorDir } = {}) {
  const vendorRoot = resolve(vendorDir ?? join(resolve(repoRoot), 'vendor', 'cezar'));
  const signals = Object.fromEntries(CEZAR_SOURCE_SIGNALS.map((signal) => [signal.key, false]));

  const vendor = {
    path: vendorRoot,
    present: false,
    name: null,
    version: null,
    versionMatchesPin: null,
    commit: null,
    commitMatchesPin: null,
    nodeModulesPresent: false,
    serverDistPresent: false,
    signals,
    missingSignals: CEZAR_SOURCE_SIGNALS.map((signal) => signal.key),
  };

  let reasonCode;
  let detail;

  if (!isDirectory(vendorRoot)) {
    reasonCode = 'vendor-missing';
    detail = `No Cezar source directory exists at ${vendorRoot}.`;
  } else {
    vendor.present = true;
    vendor.nodeModulesPresent = isDirectory(join(vendorRoot, 'node_modules'));
    vendor.serverDistPresent = existsSync(join(vendorRoot, 'packages', 'cezar', 'dist', 'index.js'));
    const pkg = readJson(join(vendorRoot, 'packages', 'cezar', 'package.json'));
    if (!pkg || typeof pkg.name !== 'string' || typeof pkg.version !== 'string') {
      reasonCode = 'vendor-package-invalid';
      detail = `Cezar source at ${vendorRoot} has no readable packages/cezar/package.json with a name and version.`;
    } else {
      vendor.name = pkg.name;
      vendor.version = pkg.version;
      vendor.versionMatchesPin = pkg.name === CEZAR_PIN.packageName && pkg.version === CEZAR_PIN.version;
      vendor.commit = readCheckedOutCommit(vendorRoot);
      vendor.commitMatchesPin = vendor.commit === null ? null : vendor.commit === CEZAR_PIN.commit;
    }

    for (const signal of CEZAR_SOURCE_SIGNALS) {
      const text = readText(join(vendorRoot, signal.file));
      signals[signal.key] = typeof text === 'string' && text.includes(signal.marker);
    }
    vendor.missingSignals = CEZAR_SOURCE_SIGNALS.filter((signal) => !signals[signal.key]).map((signal) => signal.key);

    if (!reasonCode) {
      if (vendor.name !== CEZAR_PIN.packageName) {
        reasonCode = 'vendor-package-invalid';
        detail = `Cezar source at ${vendorRoot} is ${vendor.name}@${vendor.version}, not ${CEZAR_PIN.packageName}.`;
      } else if (!vendor.versionMatchesPin) {
        reasonCode = 'vendor-version-mismatch';
        detail =
          `Cezar source at ${vendorRoot} reports ${vendor.name}@${vendor.version}; this probe was written ` +
          `against the pinned ${CEZAR_PIN.version} (${CEZAR_PIN.commit}).`;
      } else if (vendor.commitMatchesPin === false) {
        reasonCode = 'vendor-commit-mismatch';
        detail = `Cezar checkout at ${vendorRoot} is commit ${vendor.commit}, not the pinned ${CEZAR_PIN.commit}.`;
      } else if (vendor.missingSignals.length > 0) {
        reasonCode = 'source-incomplete';
        detail =
          `Cezar source at ${vendorRoot} is missing ${vendor.missingSignals.length} expected source ` +
          `marker(s): ${vendor.missingSignals.join(', ')}.`;
      } else {
        reasonCode = 'handoff-not-implemented';
        detail =
          `Cezar ${vendor.version} source is present${vendor.commit ? ` at ${vendor.commit}` : ''}, but no safe ` +
          'delegation handoff is implemented or enabled: DurablePromptScheduler still claims and executes prompt ' +
          'runs locally. The upstream project-scoped POST /api/v1/p/:projectId/runs exists, but project mapping, ' +
          'live-endpoint checks, create idempotency, and status/cancel reconciliation are not built or wired.';
      }
    }
  }

  return {
    available: false,
    integration: 'probe-only',
    reasonCode,
    reason: `${detail} This probe is read-only and offline: it never launches the cockpit, opens a socket, or dispatches work.`,
    requiredSteps: requiredStepsFor(reasonCode),
    vendor,
    delegation: {
      implemented: false,
      liveProbePerformed: false,
      transport: null,
      upstreamRoutes: CEZAR_UPSTREAM_ROUTES,
    },
  };
}
